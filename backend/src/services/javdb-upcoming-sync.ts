/**
 * 关注动态「即将发售」同步（Worker 内执行）。
 *
 * 为何放在 Worker：GitHub Actions 机房 IP 访问 javdb.com 会被 Cloudflare 拦截，
 * 该任务此前在 Actions 里长时间卡在 403 退避，改由 Worker 直连。
 *
 * 流程：取本轮待刷新关注对象 → 搜索页解析实体 → 实体页取未发售作品 → 写回快照。
 * 约束：单轮最多 20 个对象，串行请求并保持间隔；单个对象失败不影响其它对象。
 */
import type { Env } from '@/types';
import { FOLLOW } from '@/constants';
import { schemas } from '@/validation';
import { listUpcomingTargets, importUpcomingSnapshot, type UpcomingTarget } from './follow-upcoming';
import { insertJavdbSyncLog } from '@/repositories/javdb-sync-log-repository';
import {
  entityPath,
  fetchJavdbHtml,
  parseEntitySearch,
  parseMovieItems,
  searchPath,
  sleep,
} from './javdb-web';
import { dueSlot } from '@/utils/schedule';
import { loadJavdbSession } from './javdb-session';

const REQUEST_INTERVAL_MS = 2_000;
const MAX_TARGETS = 20;

const TYPE_MAP: Record<string, string> = {
  actress: 'actor',
  director: 'director',
  studio: 'maker',
  series: 'series',
};

function normalizeName(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s·・.\-_/（）()【】[\]]+/g, '');
}

/** 去括号注释、去「系列/シリーズ」后缀等常见差异，供搜索和比对使用 */
function nameVariants(value: string): string[] {
  const text = String(value || '').normalize('NFKC').trim();
  if (!text) return [];
  const variants = new Set<string>();
  const add = (raw: string) => {
    const normalized = normalizeName(raw);
    if (normalized) variants.add(normalized);
  };
  const noBrackets = text.replace(/[（(【[][^）)】\]]*[）)】\]]/g, ' ').trim();
  const noSuffix = (raw: string) => raw.replace(/(系列|シリーズ|series)$/i, '').trim();
  add(text);
  add(noBrackets);
  add(noSuffix(text));
  add(noSuffix(noBrackets));
  for (const part of text.split(/[/,、;；|]+/)) add(part);
  return [...variants];
}

function bigrams(value: string): Set<string> {
  const set = new Set<string>();
  for (let i = 0; i < value.length - 1; i++) set.add(value.slice(i, i + 2));
  return set;
}

/** 名称相似度：完全一致 1；包含关系给高分；其余用二元组 Dice 系数 */
function nameSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length >= 2 && b.length >= 2 && (a.includes(b) || b.includes(a))) {
    return 0.5 + 0.45 * (Math.min(a.length, b.length) / Math.max(a.length, b.length));
  }
  const ga = bigrams(a);
  const gb = bigrams(b);
  if (!ga.size || !gb.size) return 0;
  let shared = 0;
  for (const gram of ga) if (gb.has(gram)) shared++;
  return (2 * shared) / (ga.size + gb.size);
}

/** 搜索结果候选的主名称与别名集合（网页搜索的 title 已包含别名） */
function itemNameSets(item: { name: string; aliases: string[] }) {
  const primary = new Set<string>();
  const aliases = new Set<string>();
  for (const variant of nameVariants(item.name)) primary.add(variant);
  for (const raw of item.aliases || []) {
    for (const variant of nameVariants(raw)) aliases.add(variant);
  }
  return { primary, aliases };
}

/** 精确优先，其次近似且明显领先；避免「同名演员 vs 被合并条目」选错 */
function pickEntity(
  items: Array<{ id: string; name: string; aliases: string[] }>,
  targetName: string
): { item: { id: string; name: string }; method: string } | null {
  const valid = items.filter((item) => item?.id);
  if (valid.length === 0) return null;
  const wanted = nameVariants(targetName);
  const scored = valid
    .map((item) => {
      const { primary, aliases } = itemNameSets(item);
      let score = 0;
      let kind = '';
      for (const want of wanted) {
        for (const candidate of primary) {
          const value = nameSimilarity(want, candidate);
          if (value > score) {
            score = value;
            kind = 'primary';
          }
        }
        for (const candidate of aliases) {
          // 别名命中略低于同名主条目
          const value = nameSimilarity(want, candidate) * 0.97;
          if (value > score) {
            score = value;
            kind = 'alias';
          }
        }
      }
      return { item, score, kind };
    })
    .sort((a, b) => b.score - a.score);

  const top = scored[0];
  const runnerUp = scored[1];
  if (top.score >= 0.999) return { item: top.item, method: 'exact' };
  if (top.kind === 'alias' && top.score >= 0.96) return { item: top.item, method: 'alias' };
  if (top.score >= 0.7 && (!runnerUp || top.score - runnerUp.score >= 0.08)) {
    return { item: top.item, method: top.kind === 'alias' ? 'alias' : 'fuzzy' };
  }
  return null;
}

/**
 * 搜索词候选：原始名 → 去括号名 → 截断名。
 * JavDB 对超长系列名经常搜不到，截断到 18/12 字可命中，再用完整名比对结果。
 */
function queryVariants(value: string): Array<{ keyword: string; truncated: boolean }> {
  const text = String(value || '').normalize('NFKC').trim();
  if (!text) return [];
  const stripped = text.replace(/[（(【[][^）)】\]]*[）)】\]]/g, ' ').trim();
  const chars = [...(stripped || text)];
  const variants = [{ keyword: text, truncated: false }];
  if (stripped && stripped !== text) variants.push({ keyword: stripped, truncated: false });
  for (const size of [18, 12]) {
    if (chars.length > size) {
      variants.push({ keyword: chars.slice(0, size).join(''), truncated: true });
    }
  }
  const seen = new Set<string>();
  return variants.filter((item) => {
    if (!item.keyword || seen.has(item.keyword)) return false;
    seen.add(item.keyword);
    return true;
  });
}

/** 东八区日期字符串，用于过滤「今天及以后」的发售日 */
function shanghaiDate(): string {
  return new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
}

/** 串行限速：所有网页请求共享同一间隔 */
function createPacer() {
  let lastRequestAt = 0;
  return async () => {
    const wait = lastRequestAt + REQUEST_INTERVAL_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequestAt = Date.now();
  };
}

type Pacer = () => Promise<void>;

async function searchEntities(kind: string, keyword: string, env: Env, cookie: string, pace: Pacer) {
  await pace();
  const html = await fetchJavdbHtml(env, searchPath(keyword, kind), cookie);
  return parseEntitySearch(html, kind);
}

/** 解析关注对象在 JavDB 的实体 ID */
async function resolveEntity(
  target: UpcomingTarget,
  env: Env,
  cookie: string,
  pace: Pacer
): Promise<{ id: string; name: string; method: string }> {
  const kind = TYPE_MAP[target.entityType];
  if (!kind) throw new Error(`UNSUPPORTED_TYPE: ${target.entityType}`);

  if (target.javdbEntityId) {
    return { id: String(target.javdbEntityId), name: target.name, method: 'cached' };
  }

  let query = '';
  for (const candidate of queryVariants(target.name)) {
    query = candidate.keyword;
    const items = await searchEntities(kind, query, env, cookie, pace);
    if (items.length === 0) continue;
    const picked = pickEntity(items, target.name);
    if (picked) {
      return {
        id: picked.item.id,
        name: picked.item.name,
        method: candidate.truncated ? `${picked.method}-truncated` : picked.method,
      };
    }
  }

  // 系列名在实体搜索里偶尔搜不到，退回全类型搜索再取 series 维度
  if (kind === 'series') {
    await pace();
    const html = await fetchJavdbHtml(env, searchPath(query || target.name), cookie);
    const picked = pickEntity(parseEntitySearch(html, 'series'), target.name);
    if (picked) return { id: picked.item.id, name: picked.item.name, method: picked.method };
  }

  const reason = [...String(target.name || '').trim()].length < 2 ? '; reason=NAME_TOO_SHORT' : '';
  throw new Error(`ENTITY_NOT_FOUND (q=${query}${reason})`);
}

/** 取实体页上发售日为今天及以后的作品；实体页按发售日倒序，第一页即可覆盖 */
async function fetchUpcoming(
  target: UpcomingTarget,
  entityId: string,
  env: Env,
  cookie: string,
  pace: Pacer
) {
  const kind = TYPE_MAP[target.entityType];
  if (!kind) return [];
  await pace();
  const html = await fetchJavdbHtml(env, entityPath(kind, entityId), cookie);
  const today = shanghaiDate();
  return parseMovieItems(html)
    .map((movie) => ({
      code: movie.code,
      title: movie.title || movie.code,
      cover: movie.cover || undefined,
      releaseDate: movie.releaseDate,
    }))
    .filter(
      (movie) =>
        movie.code && /^\d{4}-\d{2}-\d{2}$/.test(movie.releaseDate) && movie.releaseDate >= today
    );
}

/**
 * cron 入口（每分钟调用）：每个 30 分钟窗口按「日期 + 窗口号」做 ±5 分钟确定性偏移。
 *
 * 同一分钟内重复检查结果一致，无需持久化调度状态；偏移后不会出现固定 :00/:30 的请求特征。
 */
export function dueJavdbUpcomingTick(now = Date.now()): boolean {
  return dueSlot(now, 30, 'upcoming', 5);
}

/**
 * 执行一轮关注对象「即将发售」同步：定时与后台手动触发共用。
 * 即将发售页面匿名可抓，登录 cookie 有则带上、无则匿名请求；结果写入 javdb_sync_log。
 */
export async function runJavdbUpcomingCron(env: Env): Promise<void> {
  const startedAt = Date.now();
  const secret = env.RANKINGS_IMPORT_SECRET;
  const session = secret ? await loadJavdbSession(env.DB, secret) : null;
  // 匿名即可抓取；带 cookie 只是让站点按登录态返回更完整的结果
  const cookie = session?.cookie ?? '';

  const limit = Math.min(MAX_TARGETS, FOLLOW.UPCOMING_BATCH_DEFAULT);
  const targets = await listUpcomingTargets(env.DB, limit);
  if (targets.length === 0) return;

  const pace = createPacer();
  const results = [];

  for (const target of targets) {
    try {
      let entity: { id: string; name: string; method: string };
      let works: Awaited<ReturnType<typeof fetchUpcoming>>;
      try {
        entity = await resolveEntity(target, env, cookie, pace);
        works = await fetchUpcoming(target, entity.id, env, cookie, pace);
      } catch (error) {
        // 缓存的实体 ID 可能已失效：清掉缓存重新解析一次
        if (!target.javdbEntityId) throw error;
        entity = await resolveEntity({ ...target, javdbEntityId: undefined }, env, cookie, pace);
        works = await fetchUpcoming(target, entity.id, env, cookie, pace);
      }
      results.push({
        watchKey: target.watchKey,
        entityType: target.entityType,
        ok: true,
        javdbEntityId: entity.id,
        works,
      });
      console.log(
        `[follow-upcoming] ${target.watchKey} matched=${entity.name} (${entity.method}) works=${works.length}`
      );
    } catch (error) {
      const message = String(error instanceof Error ? error.message : error).slice(0, 300);
      results.push({ watchKey: target.watchKey, entityType: target.entityType, ok: false, error: message });
      console.warn(`[follow-upcoming] ${target.watchKey} failed: ${message}`);
    }
  }

  if (results.length === 0) return;
  // 走同一份 zod schema，避免脏数据（未知 entityType）写进快照
  const parsed = schemas.follows.importUpcoming.safeParse({ fetchedAt: Date.now(), targets: results });
  if (!parsed.success) {
    console.error('[follow-upcoming] payload invalid:', parsed.error.issues.slice(0, 3));
    await insertJavdbSyncLog(env.DB, {
      job: 'upcoming',
      status: 'failed',
      startedAt,
      finishedAt: Date.now(),
      items: 0,
      message: '同步结果校验失败',
    }).catch((error) => console.error('[follow-upcoming] write log failed:', error));
    return;
  }
  await importUpcomingSnapshot(env.DB, parsed.data);

  const failed = results.filter((item) => !item.ok);
  const workCount = results.reduce(
    (sum, item) => sum + (Array.isArray((item as { works?: unknown[] }).works) ? (item as { works: unknown[] }).works.length : 0),
    0
  );
  await insertJavdbSyncLog(env.DB, {
    job: 'upcoming',
    status: failed.length === 0 ? 'success' : failed.length === results.length ? 'failed' : 'partial',
    startedAt,
    finishedAt: Date.now(),
    items: workCount,
    message: `关注对象 ${results.length} 个，即将发售 ${workCount} 条，失败 ${failed.length} 个`,
    detail: {
      targets: results.map((item) => ({
        watchKey: item.watchKey,
        ok: item.ok,
        javdbEntityId: (item as { javdbEntityId?: string }).javdbEntityId,
        works: Array.isArray((item as { works?: unknown[] }).works)
          ? (item as { works: unknown[] }).works.length
          : 0,
        error: (item as { error?: string }).error,
      })),
    },
  }).catch((error) => console.error('[follow-upcoming] write log failed:', error));
}
