/**
 * 历史终榜查询：只返回周榜/月榜的周期终榜（周日 / 月末快照）。
 *
 * 归档写入见 ranking-import；裁剪只作用于当前周期，已完成周期的终榜是完整名单。
 * 管理端的全量归档查询仍在 ranking-archive，本文件只服务前台「最近热播」历史入口。
 */
import { JAV_RANKING_ARCHIVE } from '@/constants';
import { rankingCycleOf } from './ranking-cycle';
import { getCachedJson, putCachedJson } from './recommendation-utils';

export type RankingHistoryListType = 'weekly' | 'monthly';
export type RankingHistorySection = 'censored' | 'uncensored';

export interface RankingHistoryCycle {
  snapshotKey: string;
  cycleKey: string;
  snapshotAt: number;
  itemCount: number;
}

export interface RankingHistoryEntry {
  code: string;
  title: string;
  cover?: string;
  rank: number;
  score?: string;
  url?: string;
}

export interface RankingHistorySnapshot {
  snapshotKey: string;
  cycleKey: string;
  snapshotAt: number;
  itemCount: number;
}

export interface RankingHistoryEntries {
  snapshot: RankingHistorySnapshot | null;
  items: RankingHistoryEntry[];
  total: number;
}

/** 终榜条目上限：周榜/月榜一页最多几十条，留足余量防止异常快照撑爆响应 */
const MAX_ENTRIES = 500;
const CACHE_VERSION = 'v1';

export function isRankingHistoryListType(value: unknown): value is RankingHistoryListType {
  return value === 'weekly' || value === 'monthly';
}

export function isRankingHistorySection(value: unknown): value is RankingHistorySection {
  return value === 'censored' || value === 'uncensored';
}

interface SnapshotRow {
  snapshot_key: string;
  snapshot_at: number;
  item_count: number;
}

/**
 * 从快照行里挑出周期终榜：只保留 isFinal 的那一期，同一周期取最新一条。
 * 抽成纯函数便于单测，避免依赖 D1 与 Cache API。
 */
export function selectFinalCycles(
  rows: SnapshotRow[],
  listType: RankingHistoryListType
): RankingHistoryCycle[] {
  const byCycle = new Map<string, RankingHistoryCycle>();
  for (const row of rows) {
    const snapshotAt = Number(row.snapshot_at) || 0;
    const cycle = rankingCycleOf(listType, snapshotAt);
    if (!cycle.cycleKey || !cycle.isFinal) continue;
    const existing = byCycle.get(cycle.cycleKey);
    // 同一周期理论上只有一个终榜日期；当天重跑只会覆盖同一个 snapshot_key
    if (existing && existing.snapshotAt >= snapshotAt) continue;
    byCycle.set(cycle.cycleKey, {
      snapshotKey: String(row.snapshot_key),
      cycleKey: cycle.cycleKey,
      snapshotAt,
      itemCount: Number(row.item_count) || 0,
    });
  }
  return Array.from(byCycle.values()).sort((a, b) => b.snapshotAt - a.snapshotAt);
}

/**
 * 列出某榜单通道的历史终榜，按快照时间倒序。
 * 同一周期只保留终榜当天那一期；日更快照里只有终榜是完整名单。
 */
export async function listRankingHistoryCycles(
  db: D1Database,
  listType: RankingHistoryListType,
  section: RankingHistorySection
): Promise<RankingHistoryCycle[]> {
  const cacheKey = `jav-ranking-history-${CACHE_VERSION}/${listType}/${section}`;
  const cached = await getCachedJson<RankingHistoryCycle[]>(cacheKey);
  if (cached) return cached;

  const rows = await db
    .prepare(
      `SELECT snapshot_key, snapshot_at, item_count
       FROM jav_ranking_snapshots
       WHERE list_type = ? AND section = ?
       ORDER BY snapshot_at DESC`
    )
    .bind(listType, section)
    .all<SnapshotRow>();

  const cycles = selectFinalCycles(rows.results || [], listType);
  if (cycles.length > 0) {
    await putCachedJson(cacheKey, cycles, JAV_RANKING_ARCHIVE.LIST_CACHE_TTL_SECONDS);
  }
  return cycles;
}

/** 读取某个终榜快照的完整条目；非终榜快照统一视为不存在。 */
export async function getRankingHistoryEntries(
  db: D1Database,
  snapshotKey: string
): Promise<RankingHistoryEntries> {
  const cacheKey = `jav-ranking-history-${CACHE_VERSION}/entries/${encodeURIComponent(snapshotKey)}`;
  const cached = await getCachedJson<RankingHistoryEntries>(cacheKey);
  if (cached) return cached;

  const snapshot = await db
    .prepare(
      `SELECT snapshot_key, list_type, section, snapshot_at, item_count
       FROM jav_ranking_snapshots
       WHERE snapshot_key = ?
       LIMIT 1`
    )
    .bind(snapshotKey)
    .first<{
      snapshot_key: string;
      list_type: string;
      section: string;
      snapshot_at: number;
      item_count: number;
    }>();

  if (!snapshot || (snapshot.list_type !== 'weekly' && snapshot.list_type !== 'monthly')) {
    return { snapshot: null, items: [], total: 0 };
  }

  const snapshotAt = Number(snapshot.snapshot_at) || 0;
  const cycle = rankingCycleOf(snapshot.list_type, snapshotAt);
  if (!cycle.cycleKey || !cycle.isFinal) {
    return { snapshot: null, items: [], total: 0 };
  }

  const rows = await db
    .prepare(
      `SELECT e.code,
              COALESCE(d.title, e.title, e.code) AS title,
              COALESCE(d.cover, e.cover) AS cover,
              e.rank, e.score, e.url
       FROM jav_ranking_entries e
       LEFT JOIN data_records d ON d.id = e.record_id
       WHERE e.snapshot_key = ?
       ORDER BY e.rank ASC
       LIMIT ?`
    )
    .bind(snapshotKey, MAX_ENTRIES)
    .all<{
      code: string;
      title: string;
      cover: string | null;
      rank: number;
      score: string | null;
      url: string | null;
    }>();

  const items: RankingHistoryEntry[] = (rows.results || []).map((row) => ({
    code: String(row.code),
    title: String(row.title || row.code),
    cover: row.cover ?? undefined,
    rank: Number(row.rank) || 0,
    score: row.score ?? undefined,
    url: row.url ?? undefined,
  }));

  const result: RankingHistoryEntries = {
    snapshot: {
      snapshotKey: String(snapshot.snapshot_key),
      cycleKey: cycle.cycleKey,
      snapshotAt,
      itemCount: Number(snapshot.item_count) || items.length,
    },
    items,
    total: items.length,
  };

  await putCachedJson(cacheKey, result, JAV_RANKING_ARCHIVE.ENTRY_CACHE_TTL_SECONDS);
  return result;
}
