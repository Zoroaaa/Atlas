/**
 * 管理后台 JavDB 会话接口：查看登录状态、生成一次性上传码、清除会话。
 *
 * 约束：整个 router 由 adminRoutes 的 authMiddleware + adminMiddleware 兜底。
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { Env } from '@/types';
import { success, error } from '@/utils';
import {
  clearJavdbSession,
  createJavdbUploadToken,
  loadJavdbSession,
  saveJavdbSession,
} from '@/services/javdb-session';
import { withCronLock } from '@/services/cron-lock';
import { runRankingJob, runTop250Job } from '@/services/javdb-ranking-sync';
import { runJavdbUpcomingCron } from '@/services/javdb-upcoming-sync';
import { checkJavdbLogin } from '@/services/javdb-web';
import {
  getJavdbSyncLog,
  listJavdbSyncLogs,
} from '@/repositories/javdb-sync-log-repository';

export const adminJavdbSessionRoutes = new Hono<{ Bindings: Env }>();

/** 只返回状态，不回传 cookie 明文 */
adminJavdbSessionRoutes.get('/', async (c) => {
  const secret = c.env.RANKINGS_IMPORT_SECRET;
  if (!secret) {
    return c.json(success({ configured: false, disabled: true, updatedAt: null, expiresAt: null }));
  }
  const session = await loadJavdbSession(c.env.DB, secret);
  return c.json(
    success({
      configured: Boolean(session),
      disabled: false,
      updatedAt: session?.updatedAt ?? null,
      expiresAt: session?.expiresAt ?? null,
    })
  );
});

/** 生成一次性上传码；本地助手凭它在 10 分钟内完成上传 */
adminJavdbSessionRoutes.post('/token', async (c) => {
  if (!c.env.RANKINGS_IMPORT_SECRET) {
    return c.json(error('SESSION_DISABLED', 'JavDB 会话同步未配置密钥'), 503);
  }
  const token = await createJavdbUploadToken(c.env.DB);
  return c.json(success(token));
});

/** 清除当前会话，让定时任务明确失败而不是继续用过期 cookie */
adminJavdbSessionRoutes.delete('/', async (c) => {
  await clearJavdbSession(c.env.DB);
  return c.json(success({ cleared: true }));
});

/**
 * 连通性探测：用当前会话从 Worker 直连 javdb.com。
 *
 * 存在的意义：GitHub Actions 机房 IP 会被 Cloudflare 拦（403），
 * 需要确认 Worker 出口是否同样被拦，才能决定抓取放在哪里执行。
 */
adminJavdbSessionRoutes.post('/probe', async (c) => {
  const secret = c.env.RANKINGS_IMPORT_SECRET;
  if (!secret) {
    return c.json(error('SESSION_DISABLED', 'JavDB 会话同步未配置密钥'), 503);
  }
  const session = await loadJavdbSession(c.env.DB, secret);
  if (!session) {
    return c.json(error('SESSION_NOT_CONFIGURED', 'JavDB 尚未登录'), 404);
  }

  const target = `${(c.env.JAVDB_WEB_BASE || 'https://javdb.com').replace(/\/$/, '')}/rankings/top`;
  const startedAt = Date.now();
  try {
    const response = await fetch(target, {
      headers: {
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        accept: 'text/html,application/xhtml+xml',
        'accept-language': 'zh-CN,zh;q=0.9',
        cookie: `over18=1; ${session.cookie}`,
      },
      signal: AbortSignal.timeout(20_000),
    });
    const html = await response.text();
    // 榜单页每个条目是 <div class="item">，用它判断是否拿到真实列表
    const itemCount = (html.match(/<div class="item">/g) || []).length;
    return c.json(
      success({
        status: response.status,
        bytes: html.length,
        itemCount,
        durationMs: Date.now() - startedAt,
        blocked: response.status === 403 || response.status === 429,
      })
    );
  } catch (err) {
    return c.json(
      success({
        status: 0,
        bytes: 0,
        itemCount: 0,
        durationMs: Date.now() - startedAt,
        blocked: false,
        error: err instanceof Error ? err.message : String(err),
      })
    );
  }
});

/** 执行日志列表：按时间倒序分页，不带 detail 以控制响应体积 */
adminJavdbSessionRoutes.get('/logs', async (c) => {
  const page = Math.max(1, parseInt(c.req.query('page') || '1', 10) || 1);
  const pageSize = Math.min(50, Math.max(5, parseInt(c.req.query('pageSize') || '20', 10) || 20));
  const job = c.req.query('job') || undefined;
  const status = c.req.query('status') || undefined;

  try {
    const { items, total } = await listJavdbSyncLogs(c.env.DB, { page, pageSize, job, status });
    return c.json(
      success({
        items,
        total,
        page,
        pageSize,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
      })
    );
  } catch (err) {
    console.error('[javdb-sync-log] list failed:', err);
    return c.json(error('SERVER_ERROR', '获取执行日志失败'), 500);
  }
});

/** 单条日志详情：含通道明细 */
adminJavdbSessionRoutes.get('/logs/:id', async (c) => {
  const id = parseInt(c.req.param('id'), 10);
  if (!Number.isInteger(id) || id <= 0) return c.json(error('INVALID_ID', '日志 ID 不合法'), 400);

  const row = await getJavdbSyncLog(c.env.DB, id);
  if (!row) return c.json(error('NOT_FOUND', '日志不存在'), 404);

  // detail 是 JSON 字符串，解析失败时原样返回，避免前端拿不到内容
  let detail: unknown = row.detail;
  if (row.detail) {
    try {
      detail = JSON.parse(row.detail);
    } catch {
      detail = row.detail;
    }
  }
  return c.json(success({ ...row, detail }));
});

const manualSyncSchema = z.object({
  job: z.enum([
    'censored-week',
    'censored-month',
    'uncensored-week',
    'uncensored-month',
    'top250',
    'upcoming',
  ]),
});

/** 手动任务 → 实际执行函数；有码与无码分开，有码与即将发售不需要登录 */
const MANUAL_JOBS: Record<
  z.infer<typeof manualSyncSchema>['job'],
  (env: Env) => Promise<void>
> = {
  'censored-week': (env) => runRankingJob(env, 'weekly', ['censored']),
  'censored-month': (env) => runRankingJob(env, 'monthly', ['censored']),
  'uncensored-week': (env) => runRankingJob(env, 'weekly', ['uncensored']),
  'uncensored-month': (env) => runRankingJob(env, 'monthly', ['uncensored']),
  top250: (env) => runTop250Job(env),
  upcoming: (env) => runJavdbUpcomingCron(env),
};

/**
 * 手动触发一轮抓取：同步等待任务结束再返回，保证结果一定写入执行日志。
 * 用 cron 锁去重，避免连点造成并发抓取。
 */
adminJavdbSessionRoutes.post('/sync', async (c) => {
  const parsed = manualSyncSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(error('INVALID_BODY', '触发参数不合法'), 400);

  const job = parsed.data.job;
  const task = () => MANUAL_JOBS[job](c.env);

  try {
    const result = await withCronLock(c.env.DB, `javdb.manual.${job}`, 10 * 60 * 1000, task);
    if (result === null) return c.json(error('BUSY', '上一轮仍在执行，请稍后再试'), 409);
    return c.json(success({ job }));
  } catch (err) {
    console.error(`[javdb-manual] ${job} failed:`, err);
    return c.json(error('SERVER_ERROR', '执行失败，请查看执行日志'), 500);
  }
});

const saveCookieSchema = z.object({
  cookie: z.string().min(8).max(8192),
  expiresAt: z.number().int().positive().nullable().optional(),
});

/** 浏览器 Cookie 头是 name=value 结构；只粘贴了值（URL 编码的会话串）时补上 cookie 名 */
function normalizeCookieHeader(input: string): string {
  const raw = input.replace(/^\s*cookie:\s*/i, '').trim();
  if (/(^|;\s*)[A-Za-z0-9_-]+=/.test(raw)) return raw;
  return `_jdb_session=${raw}`;
}

/** 用 JavDB 重发的会话值替换粘贴串中的 _jdb_session，保留其余 cookie */
function mergeRefreshedSession(cookieHeader: string, refreshed: string): string {
  const pairs = cookieHeader.split(';').map((item) => item.trim()).filter(Boolean);
  const index = pairs.findIndex((item) => item.startsWith('_jdb_session='));
  if (index >= 0) pairs[index] = refreshed;
  else pairs.push(refreshed);
  return pairs.join('; ');
}

/** 保存登录 cookie：从浏览器复制整段 Cookie 请求头即可，无需本机跑脚本 */
adminJavdbSessionRoutes.post('/cookie', async (c) => {
  const secret = c.env.RANKINGS_IMPORT_SECRET;
  if (!secret) {
    return c.json(error('SESSION_DISABLED', 'JavDB 会话同步未配置密钥'), 503);
  }
  const parsed = saveCookieSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(error('INVALID_BODY', 'Cookie 内容不合法'), 400);

  // 兼容整段请求头与只粘值两种方式：只粘值时服务端会收到一条无名 cookie，等同未登录
  const cookie = normalizeCookieHeader(parsed.data.cookie);
  const login = await checkJavdbLogin(c.env, cookie);
  if (login.state === 'not-logged-in') {
    return c.json(
      error('INVALID_COOKIE', 'Cookie 未处于登录状态：请确认已在 javdb.com 登录后复制完整 Cookie'),
      400
    );
  }
  if (login.state !== 'ok') {
    return c.json(error('PROBE_FAILED', '暂时无法连接 javdb.com 验证 Cookie，请稍后重试'), 502);
  }

  // 登录态下 JavDB 会重发带新鲜有效期的会话，优先用这份值与过期时间入库；
  // 粘贴的 Cookie 请求头本身不含过期时间，这是唯一能自动拿到准确日期的来源
  const storedCookie = login.refreshedCookie
    ? mergeRefreshedSession(cookie, login.refreshedCookie)
    : cookie;
  await saveJavdbSession(c.env.DB, secret, {
    cookie: storedCookie,
    expiresAt: login.expiresAt ?? parsed.data.expiresAt ?? null,
  });
  return c.json(success({ updatedAt: Date.now(), expiresAt: login.expiresAt ?? parsed.data.expiresAt ?? null }));
});
