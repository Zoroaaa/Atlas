/**
 * Worker 入口：注册中间件与全部业务路由、统一错误落库、按 cron 调度后台任务。
 *
 * 约束：单 Worker 同时托管 API 与前端静态资源，`/api` 以外的路径不在本文件处理；
 * 所有 Cron 分支按 cron 表达式区分，改动触发器时需与 wrangler 配置同步。
 */
 
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { secureHeaders } from 'hono/secure-headers';
import { Env } from '@/types';
import { authRoutes, githubOAuthRoutes, googleOAuthRoutes, oauthExchangeRoutes, userRoutes, sourceRoutes, playPlatformRoutes, communityRoutes, systemRoutes, searchRoutes, adminRoutes, configRoutes, javRoutes, libraryRoutes, dataStorageRoutes, r2AdminRoutes, recommendRoutes, rankingsRoutes, javdbSessionInternalRoutes, notificationRoutes, followRoutes, followsInternalRoutes, emailUnsubscribeRoutes, proxyRoutes } from '@/routes';
import { feedbackRoutes } from '@/routes/feedback';
import { announcementRoutes } from '@/routes/announcement';
import { CONFIG } from '@/constants';
import { generateErrorFingerprint } from '@/utils/fingerprint';
import { error } from '@/utils';
// 注册搜索 Provider
import { providerRegistry } from '@/services/search-provider';
import { animeProvider } from '@/providers/anime-provider';
import { movieProvider } from '@/providers/movie-provider';
import { javProvider } from '@/providers/jav-provider';
import { mangaProvider } from '@/providers/manga-provider';
import { novelProvider } from '@/providers/novel-provider';
import { enrichPendingJavRecords } from '@/services/ranking-enrichment';
import { runJavDetailJobBatch } from '@/services/jav-detail-job';
import { gcOrphanCoverAssets, runCoverBackfillBatch } from '@/services/cover-backfill';
import { runR2ScanTickSafe } from '@/services/r2-scan';
import { runR2AutoReclaim } from '@/services/r2-reclaim';
import { runWatchCheck } from '@/services/follow-service';
import { runEmailDigest } from '@/services/email-notification';
import { syncGenreDictionary } from '@/services/genre-dictionary';
import { runDataRetention } from '@/services/data-retention';
import { runPeriodicAnalyze } from '@/services/db-maintenance';
import { runContentSubscriptionCheck } from '@/services/content-subscription-service';
import { withCronLock } from '@/services/cron-lock';
import { deleteExpiredOAuthLoginCodes } from '@/repositories/oauth-login-repository';
import { runJavdbRankingCron } from '@/services/javdb-ranking-sync';
import { runJavdbUpcomingCron, dueJavdbUpcomingTick } from '@/services/javdb-upcoming-sync';
import { runJavdbSessionNotice } from '@/services/javdb-session-notice';
import { dispatchReleaseReminders } from '@/services/release-reminder';
import { handleProxyRequest } from '@/services/proxy';
import { dueSlot } from '@/utils/schedule';

/** 30 分钟一轮的任务：租约 25 分钟，超过即认为上一轮已异常终止 */
const HALF_HOUR_LOCK_TTL_MS = 25 * 60_000;
/** 1 小时一轮的任务：租约 50 分钟 */
const HOURLY_LOCK_TTL_MS = 50 * 60_000;

// 新增搜索类别只需实现 SearchProvider 并在此注册，不要在 routes/search.ts 里加分支
// ── 搜索 Provider 注册 ───────────────────────────────────
providerRegistry.register(animeProvider);
providerRegistry.register(movieProvider);
providerRegistry.register(javProvider);
providerRegistry.register(mangaProvider);
providerRegistry.register(novelProvider);

const app = new Hono<{ Bindings: Env }>();

app.use('*', cors({
  origin: (origin) => {
    if (!origin) return CONFIG.CORS.ALLOWED_ORIGINS[0];

    if (CONFIG.CORS.ALLOWED_ORIGINS.includes(origin)) {
      return origin;
    }

    // 额外放行线上官方域名与本地开发端口；其余来源返回 null（不下发 CORS 头）
    const allowedPatterns = [
      /^https:\/\/atlas\.wort\.uk$/,
      /^https:\/\/www\.atlas\.wort\.uk$/,
      /^http:\/\/localhost:\d+$/,
      /^http:\/\/127\.0\.0\.1:\d+$/,
    ];

    if (allowedPatterns.some(pattern => pattern.test(origin))) {
      return origin;
    }

    return null;
  },
  allowMethods: CONFIG.CORS.ALLOW_METHODS,
  allowHeaders: CONFIG.CORS.ALLOW_HEADERS,
  exposeHeaders: CONFIG.CORS.EXPOSE_HEADERS,
  credentials: true,
  maxAge: CONFIG.CORS.MAX_AGE,
}));

app.use('*', secureHeaders({
  xFrameOptions: 'DENY',
  xContentTypeOptions: 'nosniff',
  referrerPolicy: 'strict-origin-when-cross-origin',
  strictTransportSecurity: 'max-age=31536000; includeSubDomains',
  crossOriginEmbedderPolicy: false,
  crossOriginResourcePolicy: false,
}));

// 根路径 `/` 交给前端静态资源（SPA 首页），API 信息挂在 `/api`
app.get('/api', (c) => {
  return c.json({
    name: 'CodeSeek API',
    version: c.env.APP_VERSION || CONFIG.APP_VERSION,
    status: 'running',
  });
});

// ── 路由挂载 ─────────────────────────────────────────────
// 各业务子应用统一挂在 /api 下；systemRoutes 直接挂 /api 根，提供 /api/health 等入口
app.route('/api/auth', authRoutes);
app.route('/api/auth', githubOAuthRoutes);
app.route('/api/auth', googleOAuthRoutes);
app.route('/api/auth', oauthExchangeRoutes);
app.route('/api/user', userRoutes);
app.route('/api/search', searchRoutes);
app.route('/api/search-sources', sourceRoutes);
app.route('/api/play-platforms', playPlatformRoutes);
app.route('/api/community', communityRoutes);
app.route('/api/admin', adminRoutes);
app.route('/api/config', configRoutes);
app.route('/api/jav', javRoutes);
app.route('/api/library', libraryRoutes);
app.route('/api/recommend', recommendRoutes);
app.route('/api/notifications', notificationRoutes);
app.route('/api/follows', followRoutes);
app.route('/api/email', emailUnsubscribeRoutes);
app.route('/api/internal/rankings', rankingsRoutes);
app.route('/api/internal/follows', followsInternalRoutes);
app.route('/api/internal/javdb', javdbSessionInternalRoutes);
app.route('/api/admin/data-storage', dataStorageRoutes);
app.route('/api/admin/r2', r2AdminRoutes);
app.route('/api/feedback', feedbackRoutes);
app.route('/api/announcements', announcementRoutes);
app.route('/api/proxy', proxyRoutes);
app.route('/api', systemRoutes);

app.notFound((c) => {
  return c.json({ success: false, error: { code: 'NOT_FOUND', message: '接口不存在' } }, 404);
});

app.onError((err, c) => {
  console.error('Server error:', err);

  // 先于落库生成：即使 D1 写入失败，用户仍能拿到可反馈的编号
  const errorId = crypto.randomUUID();

  // 将错误写入 D1 system_errors 表（best-effort，失败不影响响应）
  // 设计要点：
  //   - 用 waitUntil 异步写入，不阻塞响应
  //   - 自身失败只 console，不抛出二次错误
  //   - 不采集请求 body（可能很大且含敏感信息）
  try {
    const message = (err instanceof Error ? err.message : String(err)).slice(0, 2000);
    const stack = err instanceof Error ? (err.stack || '').slice(0, 8000) : null;
    const url = c.req.path || null;
    const method = c.req.method;
    const ip = c.req.header('CF-Connecting-IP') || c.req.header('x-forwarded-for') || null;
    const userAgent = c.req.header('User-Agent') || null;

    // 与前端上报共用同一指纹实现，保证前后端错误聚合口径一致
    const errorType = err instanceof Error ? err.name : 'ServerError';
    const fingerprint = generateErrorFingerprint(errorType, message, stack, url);

    const now = Date.now();

    c.executionCtx.waitUntil(
      c.env.DB.prepare(`
        INSERT INTO system_errors
          (id, source, error_type, message, stack, url, ip_address, user_agent,
           request_method, request_path, status_code, fingerprint, created_at)
        VALUES (?, 'backend', ?, ?, ?, ?, ?, ?, ?, ?, 500, ?, ?)
      `).bind(
        errorId, errorType, message, stack, url, ip, userAgent,
        method, url, fingerprint, now,
      ).run().catch((e) => console.error('Record backend error to D1 failed:', e))
    );
  } catch (recordErr) {
    console.error('Error recording hook failed:', recordErr);
  }

  // errorId 供用户反馈时复制；retryable 让前端展示重试入口
  return c.json(error('SERVER_ERROR', '服务器内部错误', undefined, { errorId, retryable: true }), 500);
});

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const requestUrl = new URL(request.url);
    const { pathname } = requestUrl;
    // 代理页必须在 Hono 之前处理：目标站响应头不能被 CORS/安全头中间件覆盖
    if (pathname === '/proxy' || pathname.startsWith('/proxy/')) {
      // 生产环境强制走独立子域：同源代理会让被代理页面读到主站 localStorage 里的 token
      const isLocal = requestUrl.hostname === 'localhost' || requestUrl.hostname === '127.0.0.1';
      if (env.PROXY_HOST && !isLocal && requestUrl.hostname !== env.PROXY_HOST) {
        const redirectUrl = new URL(request.url);
        redirectUrl.hostname = env.PROXY_HOST;
        return Response.redirect(redirectUrl.toString(), 308);
      }
      return handleProxyRequest(request, env);
    }
    return app.fetch(request, env, ctx);
  },
  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    // 两条触发器：小时任务固定在 :05；每分钟触发器的任务都按「抖动后的分钟」是否到点决定，
    // 避免固定时刻请求外部站（JavBus / JavDB）形成明显特征。
    if (event.cron === '* * * * *') {
      // 每分钟：管理看板手动触发的 JAV 详情补全 + 封面回填「加速」通道 + R2 对象扫描，
      // 以及关注检测、邮件摘要、发售提醒与 JavDB 抓取（后四者按抖动后的分钟判定是否到点）。
      // 封面回填的分钟通道只在批量导入时手动打开（cover_backfill_enabled），
      // 日常由每小时 :05 的小时通道兜底：候选集查询要全表比对 cover 快照，
      // 数据收敛后每轮仍固定扫 1.5 万行，按分钟跑纯属空转。
      // R2 扫描是分片任务：受 r2_scan_pages_per_tick 与 next_scan_at 控制，
      // 一轮扫完后 24 小时内每个 tick 只读一次状态行就退出。
      // 所有任务串行执行，避免同一分钟同时对源站与 R2 发起多批请求。
      ctx.waitUntil(
        (async () => {
          try {
            const r = await runJavDetailJobBatch(env.DB);
            if (r.ran && r.processed > 0) console.log(`[jav-detail-job] processed=${r.processed}`);
          } catch (err) {
            console.error('[jav-detail-job] cron failed:', err);
          }

          try {
            const r = await runCoverBackfillBatch(env, 'minutely');
            if (r.ran && r.processed > 0) {
              console.log(
                `[cover-backfill] channel=minutely processed=${r.processed} stored=${r.stored} skipped=${r.skipped} missing=${r.missing} failed=${r.failed}`
              );
            }
          } catch (err) {
            console.error('[cover-backfill] cron failed:', err);
          }

          // R2 对象扫描：分片推进一轮，本 tick 只列 1-5 页（r2_scan_pages_per_tick）。
          // 放在最后：与回填共用 R2 配额，回填优先级更高。
          try {
            const r = await runR2ScanTickSafe(env);
            if (r.ran) {
              console.log(`[r2-scan] pages=${r.pages} objects=${r.objects} done=${r.done}`);
            }
          } catch (err) {
            console.error('[r2-scan] cron failed:', err);
          }

          // 关注检测 / 邮件摘要 / 发售提醒：每个 30 分钟窗口带 ±5 分钟确定性偏移。
          // 与原来的 */30 触发器相比只改了「哪一分钟执行」，任务内容与顺序不变；
          // 同一窗口只有一分钟命中，任务跑多久都不会让下一分钟重复触发。
          if (dueSlot(event.scheduledTime, 30, 'follow-batch', 5)) {
            try {
              const r = await withCronLock(env.DB, 'follow.check', HALF_HOUR_LOCK_TTL_MS, () =>
                runWatchCheck(env.DB, { tmdbApiKey: env.TMDB_API_KEY, env })
              );
              if (r && r.checked > 0) console.log(`[follow] checked=${r.checked} failed=${r.failed}`);
            } catch (err) {
              console.error('[follow] watch check failed:', err);
            }

            try {
              const r = await withCronLock(env.DB, 'email.digest', HALF_HOUR_LOCK_TTL_MS, () => runEmailDigest(env));
              if (r && r.users > 0) console.log(`[email] users=${r.users} sent=${r.sent} failed=${r.failed} skipped=${r.skipped}`);
            } catch (err) {
              console.error('[email] digest failed:', err);
            }

            // 即将发售提醒：T-7/T-3/T-1 生成 follow.new_work，复用 dedup 幂等；
            // 放在 upcoming dispatch 之前，确保本轮同步结果可被提醒复用。
            try {
              await withCronLock(env.DB, 'follow.release.reminder', HALF_HOUR_LOCK_TTL_MS, async () => {
                await dispatchReleaseReminders(env);
                return { done: true };
              });
            } catch (err) {
              console.error('[release-reminder] cron failed:', err);
            }
          }

          // JavDB 抓取按触发分钟判定是否到点，时刻带确定性抖动：
          // 榜单/TOP250 每天一次浮动 ±30 分钟，即将发售每个半小时窗口浮动 ±5 分钟。
          // 用 scheduledTime 计算，前面任务耗时跨分钟也不会漏掉本轮计划。
          try {
            await runJavdbRankingCron(env, event.scheduledTime);
          } catch (err) {
            console.error('[javdb-ranking] cron failed:', err);
          }
          try {
            if (dueJavdbUpcomingTick(event.scheduledTime)) await runJavdbUpcomingCron(env);
          } catch (err) {
            console.error('[follow-upcoming] cron failed:', err);
          }
        })()
      );
    }
    // 每小时第 5 分钟：清理过期会话与验证码、数据保留、榜单补全、词典同步；
    // 03:05 UTC 额外回收孤儿封面。各任务独立持锁，单个任务慢不会阻塞其余任务。
    if (event.cron === '5 * * * *') {
      // JavDB 登录 cookie 过期提醒：每小时检查一次，实际发送由 2 天窗口 + 8 小时去重控制
      ctx.waitUntil(
        withCronLock(env.DB, 'javdb.session.notice', HOURLY_LOCK_TTL_MS, () =>
          runJavdbSessionNotice(env)
        ).catch((err) => console.error('[javdb-notice] cron failed:', err))
      );
      // 封面回填「小时通道」：跟榜单补全等小时任务一起，在每小时 :05 跑一批，日常兜底。
      // 独立开关 cover_backfill_hourly_enabled；与分钟通道共用 cron 锁，
      // 批量导入期间分钟通道占着锁，这一轮会直接跳过。
      ctx.waitUntil(
        runCoverBackfillBatch(env, 'hourly')
          .then((r) => {
            if (r.ran && r.processed > 0) {
              console.log(
                `[cover-backfill] channel=hourly processed=${r.processed} stored=${r.stored} skipped=${r.skipped} missing=${r.missing} failed=${r.failed}`
              );
            }
          })
          .catch((err) => console.error('[cover-backfill] cron failed:', err))
      );
      ctx.waitUntil(
        env.DB.prepare('DELETE FROM user_sessions WHERE expires_at < ?').bind(Date.now()).run()
      );
      // 清理 7 天前的验证码记录（含 used/expired，避免永久堆积）
      ctx.waitUntil(
        env.DB.prepare('DELETE FROM email_verifications WHERE created_at < ?')
          .bind(Date.now() - 7 * 24 * 60 * 60 * 1000)
          .run()
      );
      // 源状态探测缓存只用于「最近 24h 历史」，保留 7 天足够，避免无界增长
      ctx.waitUntil(
        env.DB.prepare('DELETE FROM source_status_cache WHERE created_at < ?')
          .bind(Date.now() - 7 * 24 * 60 * 60 * 1000)
          .run()
      );
      // 过期未兑换的 OAuth 票据（正常 5 分钟过期，异常中断时靠这里兜底）
      ctx.waitUntil(deleteExpiredOAuthLoginCodes(env.DB, Date.now()));
      // 每 7 天刷新一次查询优化器统计：未到周期时只读一行 system_config 就返回，
      // 到期才逐表 ANALYZE（原因见 services/db-maintenance.ts）。
      // 必须把 Promise 交给 scheduled 返回值等待：ctx.waitUntil 的任务在调用结束后
      // 超过 30 秒会被取消，多个大表 ANALYZE 跑不完就永远写不回执行时间，从而每个整点重试。
      const analyzeTask = runPeriodicAnalyze(env.DB)
        .then((r) => {
          if (r.ran) {
            console.log(
              `[db-maintenance] analyze tables=${r.tables}${r.remaining ? ` remaining=${r.remaining}` : ''}${r.fallback ? ` fallback=${r.fallback}` : ''}`
            );
          }
        })
        .catch((err) => console.error('[db-maintenance] analyze failed:', err));
      ctx.waitUntil(
        withCronLock(env.DB, 'data.retention', HOURLY_LOCK_TTL_MS, () => runDataRetention(env.DB))
          .then((r) => {
            if (!r) return;
            const total = Object.values(r).reduce((sum, n) => sum + n, 0);
            if (total > 0) {
              console.log(
                `[retention] rate_limits=${r.rateLimits} post_views=${r.postViews} data_records=${r.dataRecords} ` +
                `system_errors=${r.systemErrors} analytics=${r.analyticsEvents} ` +
                `email_queue=${r.emailQueue} email_log=${r.emailLog} cron_locks=${r.cronLocks} ` +
                `release_marks=${r.followReleaseMarks}`
              );
            }
          })
          .catch((err) => console.error('[retention] cleanup failed:', err))
      );
      ctx.waitUntil(
        withCronLock(env.DB, 'ranking.enrich', HOURLY_LOCK_TTL_MS, () => enrichPendingJavRecords(env.DB))
          .catch((err) => console.error('[ranking-enrichment] cron failed:', err))
      );
      // 内容订阅：每条订阅 24 小时检查一次，命中后发站内通知（推送/邮件按偏好）
      ctx.waitUntil(
        withCronLock(env.DB, 'content.subscription', HOURLY_LOCK_TTL_MS, () =>
          runContentSubscriptionCheck(env.DB, env)
        )
          .then((r) => {
            if (r && r.notified > 0) {
              console.log(`[content-subscription] checked=${r.checked} notified=${r.notified}`);
            }
          })
          .catch((err) => console.error('[content-subscription] cron failed:', err))
      );
      // 推荐标签词典每周同步一次（未到期时只查 2 次 D1，无外部请求）
      ctx.waitUntil(
        withCronLock(env.DB, 'genre.dict', HOURLY_LOCK_TTL_MS, () => syncGenreDictionary(env.DB))
          .then((r) => { if (r && r.updated > 0) console.log(`[genre-dict] updated=${r.updated}`); })
          .catch((err) => console.error('[genre-dict] cron failed:', err))
      );
      // 孤儿封面回收：每天 03:05 UTC 跑一次，单次限量 100，避免拖慢小时任务
      if (new Date(event.scheduledTime).getUTCHours() === 3) {
        ctx.waitUntil(
          withCronLock(env.DB, 'cover.gc', HOURLY_LOCK_TTL_MS, () => gcOrphanCoverAssets(env, 100))
            .then((r) => {
              if (r && (r.assets > 0 || r.tombstones > 0)) {
                console.log(`[cover-gc] assets=${r.assets} tombstones=${r.tombstones}`);
              }
            })
            .catch((err) => console.error('[cover-gc] cron failed:', err))
        );
      }
      // 懒加载封面回收：每天 04:05 UTC 跑一次，与 03:05 的 GC 差一个整小时，
      // 避免两次 R2 批量删除挤在同一分钟。只删「无账本 + 无引用 + 超期」的对象。
      if (new Date(event.scheduledTime).getUTCHours() === 4) {
        ctx.waitUntil(
          withCronLock(env.DB, 'r2.reclaim', HOURLY_LOCK_TTL_MS, () => runR2AutoReclaim(env))
            .then((r) => {
              if (r && (r.deleted > 0 || r.purged > 0)) {
                console.log(`[r2-reclaim] deleted=${r.deleted} bytes=${r.bytesFreed} purged=${r.purged}`);
              }
            })
            .catch((err) => console.error('[r2-reclaim] cron failed:', err))
        );
      }
      // 唯一的返回值：让本轮 cron 在 15 分钟墙钟上限内等 ANALYZE 跑完
      return analyzeTask;
    }
  },
};
