/**
 * JavDB TOP250 抓取 + 导入（网页，需登录 cookie）
 *
 * 通道：
 *   - 总榜：全部 / 有码 / 无码 / FC2，每月各跑一次（1–4 日错开）
 *   - 年度榜：2008–当前年份，每月各跑一次（5 日起按日期错开；2027 年起 24 日顺延 2027）
 *   - 欧美榜暂不考虑：ZONES 里保留注释，恢复时取消注释即可
 *
 * 默认由 GitHub Actions 每天 19:30 UTC 触发，脚本自行判断「今天该跑哪个通道」；
 * 也可以在 workflow_dispatch 指定 TOP250_LIST / TOP250_YEAR 手动补跑。
 *
 * 网页结构：/rankings/top 每页 40 条、共 7 页；t 参数 0=有码、1=无码、3=FC2、yYYYY=年度。
 *
 * 分批与限速：
 *   - 每页请求间隔 10–15 秒随机；
 *   - 每 BATCH_SIZE 页（默认 4 页）为一批，批间额外等待 BATCH_DELAY_MS（默认 20 秒）；
 *   - 多个通道串行执行，通道间等待 15 秒。
 *
 * 环境变量：
 *   JAVDB_COOKIE               JavDB 网页登录 cookie（必需）
 *   ATLAS_RANKING_IMPORT_URL   完整导入地址（与周/月榜共用）
 *   RANKINGS_IMPORT_SECRET
 *   可选 TOP250_LIST=all|censored|uncensored|fc2|year
 *   可选 TOP250_YEAR=2008..当前年份
 *   可选 TOP250_PAGES=1..7（本地调试限制页数）
 */
import { fetchHtml, hasAuthCookie, parseMovieItems } from '../lib/javdb-web.mjs';

const PAGE_SIZE = 40;
const MAX_PAGES = 7;
const MAX_ITEMS = 250;
const PAGE_DELAY_MIN_MS = 10_000;
const PAGE_DELAY_MAX_MS = 15_000;
const BATCH_SIZE = 4;
const BATCH_DELAY_MS = 20_000;
const CHANNEL_DELAY_MS = 15_000;

const YEAR_START = 2008;
// 网页 t 参数：0=有码，1=无码，3=FC2；欧美（2）暂不考虑
const ZONES = { censored: '0', uncensored: '1' /* , western: '2' */, fc2: '3' };

const IMPORT_URL = process.env.ATLAS_RANKING_IMPORT_URL || '';
const IMPORT_SECRET = process.env.RANKINGS_IMPORT_SECRET || '';
const PAGES = Math.min(
  MAX_PAGES,
  Math.max(1, parseInt(process.env.TOP250_PAGES || String(MAX_PAGES), 10) || MAX_PAGES)
);

let lastRequestAt = 0;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 全局限速：所有请求共享同一间隔，每页 10–15 秒随机 */
async function pace() {
  const interval = PAGE_DELAY_MIN_MS + Math.random() * (PAGE_DELAY_MAX_MS - PAGE_DELAY_MIN_MS);
  const wait = lastRequestAt + interval - Date.now();
  if (wait > 0) await sleep(wait);
  lastRequestAt = Date.now();
}

/** 东八区日期（与用户看到的自然日一致） */
function shanghaiDate(offsetDays = 0) {
  const date = new Date(Date.now() + 8 * 3600_000 + offsetDays * 86_400_000);
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

/**
 * 今天该跑哪个通道。
 * 每月 1–4 日：全部 / 有码 / 无码 / FC2（一天一个，错开跑；欧美榜暂不考虑）。
 * 每月 5 日起：年度榜 2008–当前年份（一天一个）；2027 年起 24 日自动顺延 2027。
 */
function dueChannels() {
  const today = shanghaiDate();
  const overrideList = (process.env.TOP250_LIST || '').trim();
  const overrideYear = (process.env.TOP250_YEAR || '').trim();

  if (overrideList) {
    if (overrideList === 'year') {
      const year = parseInt(overrideYear, 10);
      if (!Number.isInteger(year) || year < YEAR_START || year > today.year) {
        throw new Error(`TOP250_YEAR must be ${YEAR_START}-${today.year}`);
      }
      return [{ list: 'year', year }];
    }
    if (!(overrideList in ZONES) && overrideList !== 'all') {
      throw new Error(`TOP250_LIST must be all|censored|uncensored|fc2|year`);
    }
    return [{ list: overrideList }];
  }

  const { day } = today;
  const monthly = ['all', 'censored', 'uncensored' /* 'western'（暂不考虑） */, 'fc2'];
  if (day >= 1 && day <= monthly.length) {
    return [{ list: monthly[day - 1] }];
  }

  // 5 日 → 2008，…，23 日 → 2026，24 日 → 2027；上限跟随当前年份，未来年份不抓
  const yearIndex = day - (monthly.length + 1);
  const year = YEAR_START + yearIndex;
  if (yearIndex >= 0 && year <= today.year) {
    return [{ list: 'year', year }];
  }

  return [];
}

function channelLabel(channel) {
  return channel.list === 'year' ? `年度 ${channel.year}` : channel.list;
}

/** 网页榜单路径；t 为空表示全部 */
function rankingPath(channel, page) {
  const params = new URLSearchParams();
  if (channel.list === 'year') {
    params.set('t', `y${channel.year}`);
  } else if (channel.list !== 'all') {
    params.set('t', ZONES[channel.list]);
  }
  if (page > 1) params.set('page', String(page));
  const query = params.toString();
  return `/rankings/top${query ? `?${query}` : ''}`;
}

function toItem(movie, rank) {
  const code = String(movie.code || '').trim();
  if (!code) return null;
  return {
    code,
    title: String(movie.title || code).trim().slice(0, 300),
    cover: String(movie.cover || '').trim() || undefined,
    rank,
    url: movie.url || (movie.id ? `https://javdb.com/v/${movie.id}` : undefined),
  };
}

async function fetchChannel(channel) {
  const items = [];
  const seen = new Set();
  let pagesFetched = 0;
  let page = 1;

  while (page <= PAGES && items.length < MAX_ITEMS) {
    await pace();
    const html = await fetchHtml(rankingPath(channel, page));
    const movies = parseMovieItems(html);
    pagesFetched += 1;

    for (let i = 0; i < movies.length && items.length < MAX_ITEMS; i++) {
      const item = toItem(movies[i], (page - 1) * PAGE_SIZE + i + 1);
      if (!item || seen.has(item.code)) continue;
      seen.add(item.code);
      items.push(item);
    }

    console.log(
      `${channelLabel(channel)} page ${page}/${PAGES}: ${movies.length} movies, total ${items.length}`
    );

    if (movies.length < PAGE_SIZE) break;
    if (page % BATCH_SIZE === 0 && page < PAGES) {
      console.log(`  batch finished, waiting ${BATCH_DELAY_MS / 1000}s...`);
      await sleep(BATCH_DELAY_MS);
    }
    page += 1;
  }

  if (pagesFetched === 0) throw new Error('no page fetched');
  if (process.env.TOP250_DEBUG === '1' && items[0]) {
    console.log('sample item:', JSON.stringify(items[0]));
  }
  return items;
}

async function importChannel(channel, items) {
  const payload = {
    source: 'javdb',
    period: channel.list === 'year' ? 'yearly' : 'top250',
    section: channel.list === 'year' ? 'all' : channel.list,
    ...(channel.list === 'year' ? { year: channel.year } : {}),
    fetchedAt: Date.now(),
    items,
  };

  const response = await fetch(IMPORT_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      'x-rankings-secret': IMPORT_SECRET,
      'user-agent': 'Atlas-Top250-Sync/1.0',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30_000),
  });

  const text = await response.text();
  if (!response.ok) {
    throw new Error(`import failed: HTTP ${response.status} ${text.slice(0, 300)}`);
  }
  return text;
}

async function main() {
  if (!hasAuthCookie()) {
    console.error('Missing JAVDB_COOKIE (TOP250 页面需要登录)');
    process.exit(1);
  }
  if (!IMPORT_URL || !IMPORT_SECRET) {
    console.error('Missing ATLAS_RANKING_IMPORT_URL or RANKINGS_IMPORT_SECRET');
    process.exit(1);
  }

  const channels = dueChannels();
  if (channels.length === 0) {
    console.log('No TOP250 channel due today.');
    return;
  }

  console.log(`TOP250 channels due: ${channels.map(channelLabel).join(', ')}`);

  let failed = 0;
  for (let i = 0; i < channels.length; i++) {
    const channel = channels[i];
    try {
      const items = await fetchChannel(channel);
      if (items.length === 0) throw new Error('empty result');
      const result = await importChannel(channel, items);
      console.log(`${channelLabel(channel)} imported: ${result.slice(0, 300)}`);
    } catch (err) {
      failed += 1;
      console.error(`${channelLabel(channel)} failed: ${err.message}`);
    }

    if (i + 1 < channels.length) {
      console.log(`Waiting ${CHANNEL_DELAY_MS / 1000}s before next channel...`);
      await sleep(CHANNEL_DELAY_MS);
    }
  }

  if (failed > 0) {
    console.error(`${failed} TOP250 channel(s) failed`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('TOP250 sync failed:', err);
  process.exit(1);
});
