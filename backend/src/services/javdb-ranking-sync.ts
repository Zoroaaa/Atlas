/**
 * JavDB 榜单抓取（Worker 内执行）：直接从 javdb.com 网页抓周/月榜与 TOP250，写入 D1。
 *
 * 为何放在 Worker：GitHub Actions 机房 IP 访问 javdb.com 会被 Cloudflare 拦截（403），
 * 而 Worker 出口实测可直连，因此抓取不再依赖外部运行器。
 *
 * 登录态边界：
 *   - 有码周/月榜匿名可抓，不需要 cookie；
 *   - 无码榜与 TOP250 需要登录 cookie，缺失时该通道记失败并给出原因；
 *   - 直连能力与登录态是两件事，能直连不代表能看无码榜。
 *
 * 每轮结果写入 javdb_sync_log，后台可查执行日志与通道明细。
 */
import type { Env, RankingImportPayload, RankingImportSection } from '@/types';
import { importRankingSnapshot } from './ranking-import';
import { purgeRankingCaches } from './ranking-cache';
import { loadJavdbSession } from './javdb-session';
import { fetchJavdbHtml, parseMovieItems, sleep } from './javdb-web';
import { deterministicJitter } from '@/utils/schedule';
import { insertJavdbSyncLog } from '@/repositories/javdb-sync-log-repository';

const PAGE_SIZE = 40;
const TOP250_MAX_PAGES = 7;
const TOP250_MAX_ITEMS = 250;
const REQUEST_INTERVAL_MS = 2_000;
const YEAR_START = 2008;

/** 手动触发用的通道粒度：有码/无码可按周、按月单独跑 */
export type RankingSection = 'censored' | 'uncensored';
export type RankingPeriod = 'weekly' | 'monthly';

interface ChannelResult {
  name: string;
  ok: boolean;
  items: number;
  durationMs: number;
  error?: string;
}

function summarize(items: ChannelResult[]): { status: 'success' | 'partial' | 'failed'; total: number } {
  const okCount = items.filter((item) => item.ok).length;
  const total = items.reduce((sum, item) => sum + item.items, 0);
  const status = okCount === items.length ? 'success' : okCount === 0 ? 'failed' : 'partial';
  return { status, total };
}

/** 有码榜返回空串（匿名抓取）；无码榜返回登录 cookie，未登录返回 null */
async function resolveCookie(env: Env, section: RankingSection): Promise<string | null> {
  if (section === 'censored') return '';
  const secret = env.RANKINGS_IMPORT_SECRET;
  if (!secret) return null;
  const session = await loadJavdbSession(env.DB, secret);
  return session ? session.cookie : null;
}

/** 抓取单个周/月榜并入库；返回写入条数 */
async function syncRankingChannel(
  env: Env,
  cookie: string,
  channel: { section: RankingImportSection; period: RankingPeriod }
): Promise<number> {
  const html = await fetchJavdbHtml(env, `/rankings/movies?p=${channel.period}&t=${channel.section}`, cookie);
  const items = parseMovieItems(html).map((movie, index) => ({
    code: movie.code,
    title: movie.title,
    cover: movie.cover || undefined,
    rank: index + 1,
    url: `https://javdb.com/v/${movie.id}`,
  }));
  if (items.length === 0) throw new Error('empty movie list');

  const payload: RankingImportPayload = {
    source: 'javdb',
    section: channel.section,
    period: channel.period,
    fetchedAt: Date.now(),
    items,
  };
  const result = await importRankingSnapshot(env.DB, payload);
  await purgeRankingCaches(env.SITE_URL || 'https://atlas.wort.uk', payload);
  return result.created + result.existing;
}

/** 东八区时间：与用户看到的自然日一致 */
function shanghaiNow(now = Date.now()) {
  const date = new Date(now + 8 * 3600_000);
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
  };
}

/** 今天该跑哪个 TOP250 通道：1–4 日跑总榜，5 日起跑年度榜 */
export function dueTop250Channel(now = Date.now()):
  | { list: 'all' | 'censored' | 'uncensored' | 'fc2' }
  | { list: 'year'; year: number }
  | null {
  const today = shanghaiNow(now);
  const monthly: Array<'all' | 'censored' | 'uncensored' | 'fc2'> = ['all', 'censored', 'uncensored', 'fc2'];
  if (today.day >= 1 && today.day <= monthly.length) {
    return { list: monthly[today.day - 1] };
  }
  const year = YEAR_START + (today.day - (monthly.length + 1));
  if (year >= YEAR_START && year <= today.year) return { list: 'year', year };
  return null;
}

/** 抓取 TOP250 通道（最多 7 页 × 40 条，去重后取前 250） */
async function syncTop250(env: Env, cookie: string): Promise<{ count: number; channel: string }> {
  const channel = dueTop250Channel();
  if (!channel) return { count: 0, channel: 'none' };

  // 网页 t 参数：0=有码、1=无码、3=FC2；年度用 yYYYY，all 不带
  const zone: Record<string, string> = { censored: '0', uncensored: '1', fc2: '3' };
  const t = channel.list === 'year' ? `y${channel.year}` : zone[channel.list];

  const items: RankingImportPayload['items'] = [];
  const seen = new Set<string>();
  for (let page = 1; page <= TOP250_MAX_PAGES && items.length < TOP250_MAX_ITEMS; page++) {
    if (page > 1) await sleep(REQUEST_INTERVAL_MS);
    const params = new URLSearchParams();
    if (t) params.set('t', t);
    if (page > 1) params.set('page', String(page));
    const query = params.toString();
    const html = await fetchJavdbHtml(env, `/rankings/top${query ? `?${query}` : ''}`, cookie);
    const movies = parseMovieItems(html);
    for (let i = 0; i < movies.length && items.length < TOP250_MAX_ITEMS; i++) {
      const movie = movies[i];
      if (seen.has(movie.code)) continue;
      seen.add(movie.code);
      items.push({
        code: movie.code,
        title: movie.title,
        cover: movie.cover || undefined,
        rank: (page - 1) * PAGE_SIZE + i + 1,
        url: `https://javdb.com/v/${movie.id}`,
      });
    }
    console.log(`[javdb-top250] page ${page} total=${items.length}`);
    if (movies.length < PAGE_SIZE) break;
  }
  if (items.length === 0) throw new Error('empty top250 list');

  const payload: RankingImportPayload = {
    source: 'javdb',
    period: channel.list === 'year' ? 'yearly' : 'top250',
    section: channel.list === 'year' ? 'all' : channel.list,
    ...(channel.list === 'year' ? { year: channel.year } : {}),
    fetchedAt: Date.now(),
    items,
  };
  const result = await importRankingSnapshot(env.DB, payload);
  await purgeRankingCaches(env.SITE_URL || 'https://atlas.wort.uk', payload);
  return {
    count: result.created + result.existing,
    channel: channel.list === 'year' ? `year-${channel.year}` : channel.list,
  };
}

/**
 * 跑一轮周榜或月榜，可指定只跑部分通道。
 * 有码通道匿名即可；无码通道缺 cookie 时记为失败，不影响有码结果。
 */
export async function runRankingJob(
  env: Env,
  period: RankingPeriod,
  sections: RankingSection[] = ['censored', 'uncensored']
): Promise<void> {
  const startedAt = Date.now();
  const channels: ChannelResult[] = [];

  for (const section of sections) {
    const channelStartedAt = Date.now();
    const cookie = await resolveCookie(env, section);
    if (cookie === null) {
      channels.push({
        name: `${section}/${period}`,
        ok: false,
        items: 0,
        durationMs: 0,
        error: '未登录 JavDB，请在后台保存 Cookie',
      });
      continue;
    }
    try {
      const count = await syncRankingChannel(env, cookie, { section, period });
      console.log(`[javdb-ranking] ${section}/${period} OK items=${count}`);
      channels.push({
        name: `${section}/${period}`,
        ok: true,
        items: count,
        durationMs: Date.now() - channelStartedAt,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[javdb-ranking] ${section}/${period} failed:`, error);
      channels.push({
        name: `${section}/${period}`,
        ok: false,
        items: 0,
        durationMs: Date.now() - channelStartedAt,
        error: message.slice(0, 300),
      });
    }
    await sleep(REQUEST_INTERVAL_MS);
  }

  const { status, total } = summarize(channels);
  await insertJavdbSyncLog(env.DB, {
    job: 'ranking',
    status,
    startedAt,
    finishedAt: Date.now(),
    items: total,
    message: `${period === 'weekly' ? '周榜' : '月榜'}：${channels.filter((c) => c.ok).length}/${channels.length} 个通道成功`,
    detail: { period, channels },
  }).catch((error) => console.error('[javdb-ranking] write log failed:', error));
}

/** 跑当天应跑的 TOP250 通道；TOP250 必须登录 */
export async function runTop250Job(env: Env): Promise<void> {
  const startedAt = Date.now();
  const secret = env.RANKINGS_IMPORT_SECRET;
  const session = secret ? await loadJavdbSession(env.DB, secret) : null;
  if (!session) {
    await insertJavdbSyncLog(env.DB, {
      job: 'top250',
      status: 'skipped',
      startedAt,
      finishedAt: Date.now(),
      items: 0,
      message: secret ? '未登录 JavDB，请在后台保存 Cookie' : 'RANKINGS_IMPORT_SECRET 未配置',
    }).catch((error) => console.error('[javdb-top250] write log failed:', error));
    return;
  }

  try {
    const { count, channel } = await syncTop250(env, session.cookie);
    if (channel === 'none') {
      await insertJavdbSyncLog(env.DB, {
        job: 'top250',
        status: 'skipped',
        startedAt,
        finishedAt: Date.now(),
        items: 0,
        message: '今天没有应跑的通道',
      });
      return;
    }
    console.log(`[javdb-top250] ${channel} OK items=${count}`);
    await insertJavdbSyncLog(env.DB, {
      job: 'top250',
      status: 'success',
      startedAt,
      finishedAt: Date.now(),
      items: count,
      message: `TOP250 ${channel} 导入 ${count} 条`,
      detail: { channel, items: count },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[javdb-top250] failed:', error);
    await insertJavdbSyncLog(env.DB, {
      job: 'top250',
      status: 'failed',
      startedAt,
      finishedAt: Date.now(),
      items: 0,
      message: message.slice(0, 500),
    }).catch((logError) => console.error('[javdb-top250] write log failed:', logError));
  }
}

/**
 * cron 入口（每分钟调用一次）：按东八区日计划判断是否到点。
 *   周榜 18:00、月榜 18:30、TOP250 19:30，各带 ±30 分钟确定性偏移。
 *
 * 为什么不用精确时刻：固定分钟请求外部站特征明显；偏移按「日期 + 任务」生成，
 * 同一分钟内多次检查结果一致，不需要额外持久化调度状态。
 */
export async function runJavdbRankingCron(env: Env, now = Date.now()): Promise<void> {
  const current = shanghaiNow(now);
  const minuteOfDay = current.hour * 60 + current.minute;
  const dateKey = `${current.year}-${current.month}-${current.day}`;
  const isDue = (job: string, baseMinute: number) =>
    minuteOfDay === (baseMinute + deterministicJitter(`${dateKey}:${job}`, 30) + 1440) % 1440;

  // 各自独立判断：偏移后偶发撞到同一分钟时两个任务都执行，不会漏掉其中一个
  if (isDue('ranking-weekly', 18 * 60)) await runRankingJob(env, 'weekly');
  if (isDue('ranking-monthly', 18 * 60 + 30)) await runRankingJob(env, 'monthly');
  if (isDue('top250', 19 * 60 + 30)) await runTop250Job(env);
}
