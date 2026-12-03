/**
 * JAV 全部标签索引：按本地库标签出现次数聚合，供发现页「全部标签」使用。
 *
 * 全表聚合每次约 34 万行读取，结果缓存 24 小时；分页只切内存数组，不再触发 SQL。
 * 只保留 jav_genres 词典里存在的标签，保证点击后能复用现有 JavBus 标签作品链路。
 */
import { JAV_TAG_STATS } from '@/constants';
import { getAllGenres, type GenreRow } from '@/repositories/genre-repository';
import { getCachedJson, putCachedJson } from './recommendation-utils';

export interface JavTagStat {
  key: string;
  name: string;
  section: GenreRow['section'];
  works: number;
  isTechnical: boolean;
}

export interface JavTagListResult {
  items: JavTagStat[];
  total: number;
  page: number;
  pageSize: number;
}

const STATS_CACHE_KEY = 'jav-tag-stats-v1';

/** 全库标签聚合；词典缺行时宁可少展示，也不返回点了会报错的标签 */
export async function getJavTagStats(db: D1Database): Promise<JavTagStat[]> {
  const cached = await getCachedJson<JavTagStat[]>(STATS_CACHE_KEY);
  if (cached) return cached;

  const [rows, dictionary] = await Promise.all([
    db
      .prepare(
        `SELECT lower(trim(j.value)) AS tag_key,
                MAX(trim(j.value)) AS tag_name,
                COUNT(DISTINCT r.id) AS works
         FROM data_records r, json_each(r.tags) j
         WHERE r.record_type = 'jav'
           AND r.status = 'active'
           AND r.tags IS NOT NULL
           AND r.tags NOT IN ('', '[]')
           AND json_valid(r.tags) = 1
         GROUP BY lower(trim(j.value))`
      )
      .all<{ tag_key: string; tag_name: string; works: number }>(),
    getAllGenres(db),
  ]);

  const genreByKey = new Map(dictionary.map((genre) => [genre.name_key, genre]));
  const stats: JavTagStat[] = [];
  for (const row of rows.results || []) {
    const key = String(row.tag_key || '').trim();
    const genre = genreByKey.get(key);
    if (!key || !genre) continue;
    stats.push({
      key,
      name: genre.name,
      section: genre.section,
      works: Number(row.works) || 0,
      isTechnical: genre.is_technical === 1,
    });
  }

  stats.sort((a, b) => b.works - a.works || a.name.localeCompare(b.name));
  if (stats.length > 0) {
    await putCachedJson(STATS_CACHE_KEY, stats, JAV_TAG_STATS.CACHE_TTL_SECONDS);
  }
  return stats;
}

/** 全部标签分页；pageSize 由路由按常量收敛。 */
export async function listJavTags(
  db: D1Database,
  page: number,
  pageSize: number
): Promise<JavTagListResult> {
  const stats = await getJavTagStats(db);
  const start = (page - 1) * pageSize;
  return {
    items: stats.slice(start, start + pageSize),
    total: stats.length,
    page,
    pageSize,
  };
}
