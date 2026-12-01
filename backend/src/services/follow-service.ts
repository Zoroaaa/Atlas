/**
 * 关注女优：JavBus 女优主页抓取 + 新作检测
 *
 * 检测方式：对比"已知番号集合"，不依赖日期（JavBus 收录有延迟，日期不可靠）。
 * 首次抓取只建立基线，不通知，避免一关注就收到一堆旧作。
 */
import { FOLLOW } from '@/constants';
import type { Env } from '@/types';
import { getHtml, parseActressList, parseGrid, type JavItem } from '@/services/jav-utils';
import { normalizeActressKeyword } from '@/services/actress-name-map';
import { upsertWorksToLibrary } from '@/services/library-writer';
import { sendPushToFollowUsers } from '@/services/push-service';

const JAVBUS_BASE = 'https://www.javbus.com';

/** 关注对象类型：女优、JavBus 实体，以及动漫番剧（Bangumi）与剧集（TMDB TV） */
export type FollowEntityType = 'actress' | 'director' | 'studio' | 'label' | 'series' | 'tag' | 'anime' | 'tv';

export const FOLLOW_ENTITY_TYPES: FollowEntityType[] = [
  'actress', 'director', 'studio', 'label', 'series', 'tag', 'anime', 'tv',
];

/**
 * 关注对象的统一 key：
 * - 女优：JavBus star slug（不含冒号）
 * - 实体：`<类型>:<JavBus 路径去掉开头斜杠>`，如 director:o7、tag:genre/2a
 *
 * 这样女优与实体共用 actress_watch / actress_works / user_follows，
 * 通知、动态聚合、取消关注、已关注态都走同一套读写路径。
 */
export function entityTypeFromKey(key: string): FollowEntityType | undefined {
  const index = key.indexOf(':');
  if (index <= 0) return 'actress';
  const type = key.slice(0, index) as FollowEntityType;
  return FOLLOW_ENTITY_TYPES.includes(type) && type !== 'actress' ? type : undefined;
}

/** 实体 key → JavBus 实体列表页路径 */
export function entityPathFromKey(key: string): string | undefined {
  const index = key.indexOf(':');
  return index > 0 ? `/${key.slice(index + 1)}` : undefined;
}

export interface ResolvedStar {
  key: string;
  name: string;
  avatar?: string;
}

/** 按名字在 JavBus 查女优 key；未匹配返回 null，资料源异常时抛出 */
export async function resolveStar(name: string, timeoutMs = 15000): Promise<ResolvedStar | null> {
  const normalized = normalizeActressKeyword(name);
  const html = await getHtml(`${JAVBUS_BASE}/searchstar/${encodeURIComponent(normalized)}`, timeoutMs);
  if (!html) throw new Error('女优资料源无响应');
  if (html.length < 500 || !/id="waterfall"/.test(html)) throw new Error('女优资料源返回异常内容');

  const list = parseActressList(html, 10);
  if (list.length === 0) return null;
  // 只接受名字精确匹配（或唯一结果），宁可提示未找到，也不能悄悄关注成另一个人
  const hit = list.find((e) => e.name === name || e.name === normalized) ?? (list.length === 1 ? list[0] : undefined);
  if (!hit) return null;
  return { key: hit.key, name: hit.name, avatar: hit.cover };
}

/** 抓取女优主页第一页作品（新→旧）。资料源异常时抛出，真正没有作品返回 [] */
export async function fetchStarWorks(key: string): Promise<JavItem[]> {
  const html = await getHtml(`${JAVBUS_BASE}/star/${encodeURIComponent(key)}`, 15000);
  if (!html) throw new Error('JavBus 无响应');
  if (html.length < 500 || !/id="waterfall"/.test(html)) throw new Error('JavBus 返回异常内容');
  return parseGrid(html, 'javbus-star');
}

/** 抓取导演/制作商/发行商/系列/标签列表页第一页作品 */
export async function fetchEntityWorks(path: string): Promise<JavItem[]> {
  const html = await getHtml(`${JAVBUS_BASE}${path}`, 15000);
  if (!html) throw new Error('JavBus 无响应');
  if (html.length < 500 || !/id="waterfall"/.test(html)) throw new Error('JavBus 返回异常内容');
  return parseGrid(html, 'javbus-entity');
}

interface BgmEpisodeResponse {
  data?: Array<{
    id: number;
    sort: number;
    ep?: number;
    name?: string;
    name_cn?: string;
    airdate?: string;
  }>;
}

/** 获取 Bangumi 番剧已播/定档正片剧集列表（用于追番新作检测） */
export async function fetchAnimeEpisodes(subjectId: string, cover?: string): Promise<JavItem[]> {
  const url = `https://api.bgm.tv/v0/subjects/${encodeURIComponent(subjectId)}/episodes?type=0&limit=100`;
  const resp = await fetch(url, {
    headers: {
      'User-Agent': 'Atlas/1.0 (https://github.com/Zoroaaa/Atlas)',
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(12000),
  });
  if (!resp.ok) throw new Error(`Bangumi API HTTP ${resp.status}`);
  const json = (await resp.json()) as BgmEpisodeResponse;
  const today = new Date().toISOString().slice(0, 10);

  return (json.data || [])
    .filter((ep) => !ep.airdate || ep.airdate <= today)
    .map((ep) => {
      const epNum = ep.ep ?? ep.sort;
      const epTitle = (ep.name_cn || ep.name || '').trim();
      const label = epTitle ? `第 ${epNum} 话 ${epTitle}` : `第 ${epNum} 话`;
      return {
        code: `bgm:${subjectId}:ep:${epNum}`,
        title: label,
        cover,
        date: ep.airdate || undefined,
        source: 'bangumi',
      };
    });
}

interface TmdbTvDetailResponse {
  poster_path?: string | null;
  last_episode_to_air?: {
    season_number?: number;
    episode_number?: number;
    name?: string;
    air_date?: string;
    still_path?: string | null;
  } | null;
}

interface TmdbSeasonResponse {
  episodes?: Array<{
    season_number: number;
    episode_number: number;
    name?: string;
    air_date?: string;
    still_path?: string | null;
  }>;
}

/** 获取 TMDB 剧集最新一季已播剧集列表（用于追剧更新检测） */
export async function fetchTmdbTvEpisodes(
  tvId: string,
  tmdbApiKey: string | undefined,
  fallbackCover?: string
): Promise<JavItem[]> {
  if (!tmdbApiKey) throw new Error('TMDB_API_KEY 未配置');

  const detailUrl = `https://api.themoviedb.org/3/tv/${encodeURIComponent(tvId)}?api_key=${encodeURIComponent(tmdbApiKey)}&language=zh-CN`;
  const detailResp = await fetch(detailUrl, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(12000),
  });
  if (!detailResp.ok) throw new Error(`TMDB API HTTP ${detailResp.status}`);
  const detail = (await detailResp.json()) as TmdbTvDetailResponse;
  const poster = detail.poster_path ? `https://image.tmdb.org/t/p/w342${detail.poster_path}` : fallbackCover;
  const latestSeason = detail.last_episode_to_air?.season_number;

  if (typeof latestSeason !== 'number') {
    return [];
  }

  const seasonUrl = `https://api.themoviedb.org/3/tv/${encodeURIComponent(tvId)}/season/${latestSeason}?api_key=${encodeURIComponent(tmdbApiKey)}&language=zh-CN`;
  const seasonResp = await fetch(seasonUrl, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(12000),
  });
  if (!seasonResp.ok) throw new Error(`TMDB Season API HTTP ${seasonResp.status}`);
  const seasonData = (await seasonResp.json()) as TmdbSeasonResponse;
  const today = new Date().toISOString().slice(0, 10);

  return (seasonData.episodes || [])
    .filter((ep) => !ep.air_date || ep.air_date <= today)
    .map((ep) => {
      const s = String(ep.season_number).padStart(2, '0');
      const e = String(ep.episode_number).padStart(2, '0');
      const epName = (ep.name || '').trim();
      return {
        code: `tmdb:tv:${tvId}:S${s}E${e}`,
        title: epName ? `S${s}E${e} ${epName}` : `S${s}E${e}`,
        cover: ep.still_path ? `https://image.tmdb.org/t/p/w300${ep.still_path}` : poster,
        date: ep.air_date || undefined,
        source: 'tmdb',
      };
    });
}

interface WatchRow {
  key: string;
  name: string;
  avatar: string | null;
  baseline_done: number;
}

export interface SyncWatchOptions {
  tmdbApiKey?: string;
  /** 传入后才会尝试 Web Push；未配置 VAPID 时服务内部自动跳过 */
  env?: Env;
}

export interface SyncResult {
  ok: boolean;
  baseline: boolean;
  newCount: number;
}

/** 抓取一位关注对象并落库；发现新作时通知所有开启了站内提醒的关注者 */
export async function syncWatch(db: D1Database, key: string, options: SyncWatchOptions = {}): Promise<SyncResult> {
  const watch = await db
    .prepare('SELECT key, name, avatar, baseline_done FROM actress_watch WHERE key = ?')
    .bind(key)
    .first<WatchRow>();
  if (!watch) return { ok: false, baseline: false, newCount: 0 };

  const now = Date.now();
  const entityType = entityTypeFromKey(key);
  if (!entityType) return { ok: false, baseline: false, newCount: 0 };
  const isJavType = entityType !== 'anime' && entityType !== 'tv';
  let works: JavItem[];
  try {
    if (entityType === 'actress') {
      works = await fetchStarWorks(key);
    } else if (entityType === 'anime') {
      const subjectId = key.slice('anime:'.length);
      works = await fetchAnimeEpisodes(subjectId, watch.avatar ?? undefined);
    } else if (entityType === 'tv') {
      const tvId = key.slice('tv:'.length);
      works = await fetchTmdbTvEpisodes(tvId, options.tmdbApiKey, watch.avatar ?? undefined);
    } else {
      works = await fetchEntityWorks(entityPathFromKey(key)!);
    }
  } catch (err) {
    console.error(`[follow] fetch star ${key} failed:`, err);
    await db
      .prepare('UPDATE actress_watch SET last_checked_at = ?, fail_count = fail_count + 1 WHERE key = ?')
      .bind(now, key)
      .run();
    return { ok: false, baseline: false, newCount: 0 };
  }

  const known = await db
    .prepare('SELECT code FROM actress_works WHERE watch_key = ?')
    .bind(key)
    .all<{ code: string }>();
  const knownCodes = new Set((known.results || []).map((r) => r.code));

  const seen = new Set<string>();
  const fresh = works.filter((w) => {
    if (!w.code || knownCodes.has(w.code) || seen.has(w.code)) return false;
    seen.add(w.code);
    return true;
  });

  if (fresh.length > 0) {
    await db.batch(
      fresh.map((w) =>
        db
          .prepare(
            `INSERT OR IGNORE INTO actress_works (watch_key, code, title, cover, release_date, first_detected_at)
             VALUES (?, ?, ?, ?, ?, ?)`
          )
          .bind(key, w.code, w.title || w.code, w.cover ?? null, w.date ?? null, now)
      )
    );
  }

  await db
    .prepare(
      'UPDATE actress_watch SET last_checked_at = ?, last_ok_at = ?, fail_count = 0, baseline_done = 1 WHERE key = ?'
    )
    .bind(now, now, key)
    .run();

  // 仅 JAV 关注对象把拉到的作品写进本地库（动漫/剧集单集不写入 JAV 作品库）
  if (isJavType) {
    try {
      const sourcePath = entityType === 'actress'
        ? `/star/${encodeURIComponent(key)}`
        : entityPathFromKey(key);
      await upsertWorksToLibrary(db, works, {
        sourceName: 'JavBus',
        sourceType: 'info',
        sourceData: {
          via: 'follow',
          entityType,
          entity: watch.name,
          entityKey: key,
          entityPath: sourcePath,
        },
        // 用关注对象页做归属：已入库作品也能建立「女优/导演/厂商/系列」关系
        attributionUrl: sourcePath ? `https://www.javbus.com${sourcePath}` : undefined,
        actorNames: entityType === 'actress' ? [watch.name] : undefined,
        now,
      });
    } catch (err) {
      console.error(`[follow] save works to library failed for ${key}:`, err);
    }
  }

  const baseline = watch.baseline_done === 0;
  if (baseline || fresh.length === 0) {
    return { ok: true, baseline, newCount: baseline ? 0 : fresh.length };
  }

  try {
    await notifyFollowers(db, watch, fresh, options.env);
  } catch (err) {
    // 通知失败不影响检测结果：作品已入库，本次新作下一轮不会重复推送，
    // 但也不能让通知写失败把整轮标记为抓取失败
    console.error(`[follow] notify followers failed for ${key}:`, err);
  }
  return { ok: true, baseline: false, newCount: fresh.length };
}

/**
 * 推送新作通知：站内按关注者批量写入，邮件按偏好入队。
 *
 * 用 INSERT ... SELECT 一次写完全部关注者，而不是逐人 emitNotification：
 * 单次 cron 的 D1 查询数因此与关注者数量无关（热门女优几百关注者也不会撑爆
 * 单次 invocation 的查询预算）。偏好语义与 emitNotification 保持一致：
 * 站内未设置 = 开启，邮件未设置 = 关闭且邮箱必须已验证。
 * id 只需唯一，交给 SQL 侧随机 hex，省掉逐行生成。
 */
async function notifyFollowers(db: D1Database, watch: WatchRow, fresh: JavItem[], env?: Env): Promise<void> {
  const codes = fresh.map((w) => w.code);
  const preview = fresh.slice(0, 5).map((w) => `${w.code} ${w.title || ''}`.trim());
  const body = preview.join('\n') + (fresh.length > preview.length ? `\n…共 ${fresh.length} 部` : '');
  const payload = JSON.stringify({
    key: watch.key,
    entityType: entityTypeFromKey(watch.key) ?? 'actress',
    name: watch.name,
    count: fresh.length,
    works: fresh.slice(0, 10).map((w) => ({ code: w.code, title: w.title, cover: w.cover, date: w.date })),
  });
  const title = `${watch.name} 有 ${fresh.length} 部新作`;
  const dedupKey = `follow_new:${watch.key}:${fresh.length}:${codes[0]}`;
  const now = Date.now();

  // 站内：notify_in_app 是"这位女优的提醒开关"（关闭 = 静音），用户级偏好再过滤一次
  await db
    .prepare(
      `INSERT OR IGNORE INTO notifications (id, user_id, type, title, body, payload, dedup_key, created_at)
       SELECT lower(hex(randomblob(16))), f.user_id, 'follow.new_work', ?, ?, ?, ?, ?
       FROM user_follows f
       LEFT JOIN notification_preferences p
         ON p.user_id = f.user_id AND p.type = 'follow.new_work'
       WHERE f.watch_key = ? AND f.notify_in_app = 1
         AND (p.in_app IS NULL OR p.in_app = 1)`
    )
    .bind(title, body, payload, dedupKey, now, watch.key)
    .run();

  // 邮件：默认关闭，只有显式开启且邮箱已验证的才入队，由邮件摘要合并发送。
  // 渠道开关只认用户级 notification_preferences（与设置页一致）；
  // user_follows.notify_email 无任何写入方，不能作为入队条件，否则邮件永远不会发出。
  await db
    .prepare(
      `INSERT OR IGNORE INTO email_queue (id, user_id, type, title, body, payload, dedup_key, status, created_at)
       SELECT lower(hex(randomblob(16))), f.user_id, 'follow.new_work', ?, ?, ?, ?, 'pending', ?
       FROM user_follows f
       JOIN users u ON u.id = f.user_id
       LEFT JOIN notification_preferences p
         ON p.user_id = f.user_id AND p.type = 'follow.new_work'
       WHERE f.watch_key = ?
         AND p.email = 1 AND u.email IS NOT NULL AND u.email_verified = 1`
    )
    .bind(title, body, payload, dedupKey, now, watch.key)
    .run();

  // 推送：最多 20 条、5 并发；只发给开启了该类型推送且未静音该关注对象的订阅
  if (env) {
    await sendPushToFollowUsers(db, env, watch.key, 'follow.new_work', {
      title,
      body,
      url: `/dashboard/follow-feed?entity=${encodeURIComponent(watch.key)}`,
      tag: dedupKey,
    }).catch((err) => console.error('[follow] push notify failed:', err));
  }
}

/** 定时任务：检查最久没检查的一批（有关注者的）关注对象，失败按指数退避 */
export async function runWatchCheck(
  db: D1Database,
  options: SyncWatchOptions = {}
): Promise<{ checked: number; failed: number }> {
  const due = await db
    .prepare(
      `SELECT w.key FROM actress_watch w
       WHERE EXISTS (SELECT 1 FROM user_follows f WHERE f.watch_key = w.key)
         AND w.last_checked_at <= ? - (? * (1 << MIN(w.fail_count, ?)))
       ORDER BY w.last_checked_at ASC
       LIMIT ?`
    )
    .bind(Date.now(), FOLLOW.WATCH_MIN_INTERVAL_MS, FOLLOW.WATCH_MAX_BACKOFF_EXP, FOLLOW.WATCH_BATCH)
    .all<{ key: string }>();

  const keys = (due.results || []).map((r) => r.key);
  let failed = 0;

  // 5 个一批并发抓取，批间等待 10 秒：一轮 20 个拆成 4 批，避免瞬时打满 JavBus
  for (let i = 0; i < keys.length; i += FOLLOW.WATCH_GROUP_SIZE) {
    const group = keys.slice(i, i + FOLLOW.WATCH_GROUP_SIZE);
    const results = await Promise.allSettled(group.map((key) => syncWatch(db, key, options)));
    for (const r of results) {
      if (r.status === 'rejected' || !r.value.ok) failed++;
    }
    if (i + FOLLOW.WATCH_GROUP_SIZE < keys.length) {
      await new Promise((resolve) => setTimeout(resolve, FOLLOW.WATCH_GROUP_DELAY_MS));
    }
  }

  return { checked: keys.length, failed };
}
