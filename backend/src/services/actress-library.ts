/**
 * 全部女优索引与展开落库。
 *
 * 列表来自本地库 actors 聚合（约 6.6 万行读取，按天缓存），头像从关注表与
 * actress 记录补；展开详情回源 JavBus，作品按 library-writer 的既有判断落库：
 * 库里已有不覆盖，只补来源归属，缺详情的进入补全队列。
 */
import { JAV_ACTRESS_LIBRARY } from '@/constants';
import { getCachedJson, putCachedJson, valueKey } from './recommendation-utils';
import { normalizeActressKeyword } from './actress-name-map';
import { upsertWorksToLibrary } from './library-writer';
import { persistDataRecord } from './data-storage';
import type { ActressDetailData } from './actress-search';

export interface ActressLibraryItem {
  name: string;
  works: number;
  cover?: string;
}

export interface ActressLibraryResult {
  items: ActressLibraryItem[];
  total: number;
  page: number;
  pageSize: number;
}

const STATS_CACHE_KEY = 'jav-actress-stats-v1';
const COVERS_CACHE_KEY = 'jav-actress-covers-v1';

/** 聚合本地库 JAV 作品的演员名与作品数 */
async function getActressStats(db: D1Database): Promise<ActressLibraryItem[]> {
  const cached = await getCachedJson<ActressLibraryItem[]>(STATS_CACHE_KEY);
  if (cached) return cached;

  const rows = await db
    .prepare(
      `SELECT lower(trim(j.value)) AS name_key,
              MAX(trim(j.value)) AS name,
              COUNT(DISTINCT r.id) AS works
       FROM data_records r, json_each(r.actors) j
       WHERE r.record_type = 'jav'
         AND r.status = 'active'
         AND r.actors IS NOT NULL
         AND r.actors NOT IN ('', '[]')
         AND json_valid(r.actors) = 1
       GROUP BY lower(trim(j.value))`
    )
    .all<{ name_key: string; name: string; works: number }>();

  const stats: ActressLibraryItem[] = [];
  for (const row of rows.results || []) {
    const name = String(row.name || '').trim();
    // 过长/空的名字通常是解析残渣，不进索引
    if (!name || name.length > 30) continue;
    stats.push({ name, works: Number(row.works) || 0 });
  }

  stats.sort((a, b) => b.works - a.works || a.name.localeCompare(b.name));
  if (stats.length > 0) {
    await putCachedJson(STATS_CACHE_KEY, stats, JAV_ACTRESS_LIBRARY.STATS_CACHE_TTL_SECONDS);
  }
  return stats;
}

/** 站内已有头像：关注表优先于 actress 记录，避免旧封面覆盖新头像 */
export async function getActressCovers(db: D1Database): Promise<Record<string, string>> {
  const cached = await getCachedJson<Record<string, string>>(COVERS_CACHE_KEY);
  if (cached) return cached;

  const [watch, records] = await Promise.all([
    db
      .prepare(`SELECT name, avatar AS cover FROM actress_watch WHERE avatar IS NOT NULL AND avatar <> ''`)
      .all<{ name: string; cover: string }>(),
    db
      .prepare(
        `SELECT title AS name, cover FROM data_records
         WHERE record_type = 'actress' AND cover IS NOT NULL AND cover <> ''`
      )
      .all<{ name: string; cover: string }>(),
  ]);

  const covers: Record<string, string> = {};
  for (const row of [...(watch.results ?? []), ...(records.results ?? [])]) {
    const key = valueKey(row.name || '');
    if (!key || covers[key]) continue;
    covers[key] = row.cover;
  }
  await putCachedJson(COVERS_CACHE_KEY, covers, JAV_ACTRESS_LIBRARY.COVER_CACHE_TTL_SECONDS);
  return covers;
}

/** 按展示名查找头像：先用原名查，再用 JavBus 归一化名兜底 */
export function lookupActressCover(covers: Record<string, string>, name: string): string | undefined {
  const direct = covers[valueKey(name)];
  if (direct) return direct;
  const normalized = normalizeActressKeyword(name);
  return normalized === name ? undefined : covers[valueKey(normalized)];
}

/** 全部女优分页列表，按作品数倒序 */
export async function listActressLibrary(
  db: D1Database,
  page: number,
  pageSize: number
): Promise<ActressLibraryResult> {
  const [stats, covers] = await Promise.all([getActressStats(db), getActressCovers(db)]);
  const start = (page - 1) * pageSize;
  const items = stats.slice(start, start + pageSize).map((item) => {
    const cover = lookupActressCover(covers, item.name);
    return cover ? { ...item, cover } : item;
  });
  return { items, total: stats.length, page, pageSize };
}

/** 展开详情落库：作品只补新记录与来源归属，资料写 actress 记录（首写优先） */
export async function persistActressDetail(
  db: D1Database,
  data: ActressDetailData,
  keyword: string
): Promise<void> {
  if (data.works.length > 0) {
    await upsertWorksToLibrary(db, data.works, {
      sourceName: 'JavBus',
      sourceType: 'actress',
      actorNames: data.profile ? [data.profile.name] : [keyword],
      sourceData: {
        via: 'actress',
        actressId: data.profile?.id,
        actressName: data.profile?.name ?? keyword,
        page: data.page,
      },
      attributionUrl: data.profile?.detailUrl,
    });
  }
  if (data.profile) {
    await persistDataRecord(db, { resultType: 'jav', actresses: [data.profile] });
  }
}
