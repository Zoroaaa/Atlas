/**
 * 关注女优：JavBus 女优主页抓取 + 新作检测
 *
 * 检测方式：对比"已知番号集合"，不依赖日期（JavBus 收录有延迟，日期不可靠）。
 * 首次抓取只建立基线，不通知，避免一关注就收到一堆旧作。
 */
import { FOLLOW } from '@/constants';
import type { Env } from '@/types';
import { getHtml, parseActressList, parseGrid, type JavItem } from '@/services/jav-utils';
import { actressNameKey } from '@/services/actress-name-map';
import { actressSearchCandidates } from '@/services/actress-search';
import { upsertWorksToLibrary } from '@/services/library-writer';
import {
  writeFollowNotifications,
  type FollowNotificationRecipient,
} from '@/services/follow-notification';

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
  /** 女优页路径：/star/{key} 或 /uncensored/star/{key} */
  path?: string;
}

/** 按名字在 JavBus 查女优 key；未匹配返回 null，资料源异常时抛出 */
export async function resolveStar(name: string, timeoutMs = 15000): Promise<ResolvedStar | null> {
  const candidates = actressSearchCandidates(name);
  if (candidates.length === 0) return null;

  const targetKeys = new Set(candidates.map(actressNameKey));
  let uniqueFallback: ResolvedStar | null = null;
  let sourceError: Error | null = null;

  // 原名优先、归一化名兜底：opencc 会把「藤森里穂」误转成「藤森裏穂」，
  // 只按归一化名搜会导致整个演员查不到，头像也补不上
  for (const candidate of candidates) {
    try {
      const html = await getHtml(
        `${JAVBUS_BASE}/searchstar/${encodeURIComponent(candidate)}`,
        timeoutMs
      );
      if (!html) throw new Error('女优资料源无响应');
      if (html.length < 500 || !/id="waterfall"/.test(html)) {
        throw new Error('女优资料源返回异常内容');
      }

      const list = parseActressList(html, 10);
      // 精确匹配（忽略空白/大小写）；唯一结果只作为所有候选都失败后的兜底，
      // 宁可提示未找到，也不能悄悄关注成另一个人
      const hit = list.find((entry) => targetKeys.has(actressNameKey(entry.name)));
      if (hit) return { key: hit.key, name: hit.name, avatar: hit.cover, path: hit.path };
      if (!uniqueFallback && list.length === 1) {
        uniqueFallback = {
          key: list[0].key,
          name: list[0].name,
          avatar: list[0].cover,
          path: list[0].path,
        };
      }
    } catch (err) {
      sourceError = err instanceof Error ? err : new Error(String(err));
    }
  }

  if (uniqueFallback) return uniqueFallback;
  if (sourceError) throw sourceError;
  return null;
}

/** 解析 star 页顶部展示名；用于识别同 key 在不同分区指向不同女优 */
function parseStarPageName(html: string): string | undefined {
  const pb = html.match(/class="pb10"[^>]*>([^<]+)</i);
  if (pb?.[1]?.trim()) return pb[1].trim();
  const title = html.match(/class="avatar-box[^"]*"[\s\S]{0,800}?<img[^>]+title="([^"]+)"/i);
  return title?.[1]?.trim();
}

export interface StarWorksFetch {
  /** 实际命中的女优页路径，用于来源归属 */
  path: string;
  works: JavItem[];
}

/**
 * 抓取女优主页第一页作品（新→旧）。
 *
 * 无码女优的 star slug 可能与有码分区另一个女优相同（如 13td），
 * 因此按名字校验页面是否匹配；不匹配时切到 /uncensored/star/{key}。
 * 资料源异常时抛出，真正没有作品返回空数组。
 */
export async function fetchStarWorks(key: string, name?: string): Promise<StarWorksFetch> {
  const paths = [
    `/star/${encodeURIComponent(key)}`,
    `/uncensored/star/${encodeURIComponent(key)}`,
  ];
  let lastError: Error | null = null;

  for (const path of paths) {
    try {
      const html = await getHtml(`${JAVBUS_BASE}${path}`, 15000);
      if (!html) throw new Error('JavBus 无响应');
      if (html.length < 500 || !/id="waterfall"/.test(html)) {
        throw new Error('JavBus 返回异常内容');
      }

      const pageName = parseStarPageName(html);
      if (name && pageName && actressNameKey(pageName) !== actressNameKey(name)) {
        continue;
      }
      return { path, works: parseGrid(html, 'javbus-star') };
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  if (lastError) throw lastError;
  return { path: paths[0], works: [] };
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
  /** 定时任务传入 true：先收集本轮新作，全部抓完后按用户合并成一条通知 */
  deferNotify?: boolean;
}

export interface FollowUpdateEntry {
  key: string;
  name: string;
  entityType: FollowEntityType;
  works: JavItem[];
}

export interface SyncResult {
  ok: boolean;
  baseline: boolean;
  newCount: number;
  /** 本轮发现的新作；deferNotify 时由调用方统一合并通知 */
  update?: FollowUpdateEntry;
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
  let starPath: string | undefined;
  try {
    if (entityType === 'actress') {
      const star = await fetchStarWorks(key, watch.name);
      works = star.works;
      starPath = star.path;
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
        ? starPath ?? `/star/${encodeURIComponent(key)}`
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

  const update: FollowUpdateEntry = {
    key: watch.key,
    name: watch.name,
    entityType,
    works: fresh,
  };

  // 定时任务先把本轮所有对象的新作收齐，再按用户合并；手动触发仍即时通知
  if (options.deferNotify) {
    return { ok: true, baseline: false, newCount: fresh.length, update };
  }

  try {
    await notifyFollowers(db, update, options.env);
  } catch (err) {
    // 通知失败不影响检测结果：作品已入库，本次新作下一轮不会重复推送，
    // 但也不能让通知写失败把整轮标记为抓取失败
    console.error(`[follow] notify followers failed for ${key}:`, err);
  }
  return { ok: true, baseline: false, newCount: fresh.length, update };
}

interface FollowerRow {
  user_id: string;
  watch_key: string;
  name: string;
  in_app_enabled: number;
  email_enabled: number;
  email_verified: number;
  push_enabled: number;
}

/**
 * 把本轮发现的新作按用户聚合：同一用户关注多个对象时只生成一条通知。
 *
 * 偏好语义与设置页一致：站内未设置 = 开启；邮件未设置 = 关闭且邮箱必须已验证；
 * 推送未设置 = 关闭。user_follows.notify_in_app=0 表示静音该关注对象。
 */
async function buildNewWorkRecipients(
  db: D1Database,
  updates: FollowUpdateEntry[]
): Promise<FollowNotificationRecipient[]> {
  const keys = updates.map((update) => update.key);
  if (keys.length === 0) return [];

  const placeholders = keys.map(() => '?').join(',');
  const rows = await db
    .prepare(
      `SELECT f.user_id, f.watch_key, w.name,
              COALESCE(p.in_app, 1) AS in_app_enabled,
              COALESCE(p.email, 0) AS email_enabled,
              COALESCE(u.email_verified, 0) AS email_verified,
              COALESCE(pp.enabled, 0) AS push_enabled
       FROM user_follows f
       JOIN actress_watch w ON w.key = f.watch_key
       JOIN users u ON u.id = f.user_id
       LEFT JOIN notification_preferences p
         ON p.user_id = f.user_id AND p.type = 'follow.new_work'
       LEFT JOIN notification_push_preferences pp
         ON pp.user_id = f.user_id AND pp.type = 'follow.new_work'
       WHERE f.watch_key IN (${placeholders}) AND f.notify_in_app = 1`
    )
    .bind(...keys)
    .all<FollowerRow>();

  const byWatch = new Map(updates.map((update) => [update.key, update]));
  const byUser = new Map<string, FollowNotificationRecipient>();

  for (const row of rows.results || []) {
    const update = byWatch.get(row.watch_key);
    if (!update) continue;

    let recipient = byUser.get(row.user_id);
    if (!recipient) {
      recipient = {
        userId: row.user_id,
        inAppEnabled: row.in_app_enabled === 1,
        emailEnabled: row.email_enabled === 1,
        emailVerified: row.email_verified === 1,
        pushEnabled: row.push_enabled === 1,
        groups: [],
      };
      byUser.set(row.user_id, recipient);
    }
    if (row.in_app_enabled === 1) recipient.inAppEnabled = true;
    if (row.email_enabled === 1) recipient.emailEnabled = true;
    if (row.email_verified === 1) recipient.emailVerified = true;
    if (row.push_enabled === 1) recipient.pushEnabled = true;
    recipient.groups.push({ key: update.key, name: update.name, works: update.works });
  }

  return [...byUser.values()].filter(
    (recipient) => recipient.inAppEnabled || recipient.emailEnabled || recipient.pushEnabled
  );
}

/** 把本轮所有对象的新作按用户合并后写入；返回涉及的接收者数量 */
export async function notifyMergedNewWorks(
  db: D1Database,
  env: Env | undefined,
  updates: FollowUpdateEntry[],
  now = Date.now()
): Promise<number> {
  const groups = updates.filter((update) => update.works.length > 0);
  if (groups.length === 0) return 0;
  const recipients = await buildNewWorkRecipients(db, groups);
  if (recipients.length === 0) return 0;
  return writeFollowNotifications(db, env, recipients, 'new', now);
}

/** 单对象即时通知：与定时任务共用同一套合并格式 */
async function notifyFollowers(db: D1Database, update: FollowUpdateEntry, env?: Env): Promise<void> {
  await notifyMergedNewWorks(db, env, [update]);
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
  const updates: FollowUpdateEntry[] = [];

  // 5 个一批并发抓取，批间等待 10 秒：一轮 20 个拆成 4 批，避免瞬时打满 JavBus
  for (let i = 0; i < keys.length; i += FOLLOW.WATCH_GROUP_SIZE) {
    const group = keys.slice(i, i + FOLLOW.WATCH_GROUP_SIZE);
    const results = await Promise.allSettled(
      group.map((key) => syncWatch(db, key, { ...options, deferNotify: true }))
    );
    for (const r of results) {
      if (r.status === 'rejected') {
        failed++;
      } else {
        if (!r.value.ok) failed++;
        if (r.value.update) updates.push(r.value.update);
      }
    }
    if (i + FOLLOW.WATCH_GROUP_SIZE < keys.length) {
      await new Promise((resolve) => setTimeout(resolve, FOLLOW.WATCH_GROUP_DELAY_MS));
    }
  }

  // 所有对象抓完后统一合并：每个用户本轮最多一条新作通知
  if (updates.length > 0) {
    try {
      await notifyMergedNewWorks(db, options.env, updates);
    } catch (err) {
      console.error('[follow] merged notify failed:', err);
    }
  }

  return { checked: keys.length, failed };
}
