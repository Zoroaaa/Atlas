/**
 * 用户收藏数据访问层：只负责 user_favorites 表的 SQL。
 *
 * 约束：所有读写必须带 user_id；插入后按上限兜底裁剪，防止并发突破条数上限。
 */
import type { UserFavorite } from '@/types';
import { escapeLikePattern } from '@/utils/sql';

/** 同步状态：数量 + 最近修改时间，前端据此判断本地缓存是否过期 */
export async function getFavoriteSyncState(
  db: D1Database,
  userId: string
): Promise<{ count: number; updated_at: number }> {
  const row = await db
    .prepare(
      'SELECT COUNT(*) AS count, COALESCE(MAX(updated_at), 0) AS updated_at FROM user_favorites WHERE user_id = ?'
    )
    .bind(userId)
    .first<{ count: number; updated_at: number }>();
  return row ?? { count: 0, updated_at: 0 };
}

/** 轻量索引：仅 id/url/code，供搜索结果判断“是否已收藏”，避免拉取全量详情 */
export async function listFavoriteIndex(
  db: D1Database,
  userId: string
): Promise<Array<{ id: string; url: string; code: string | null }>> {
  const rows = await db
    .prepare('SELECT id, url, code FROM user_favorites WHERE user_id = ? ORDER BY created_at DESC')
    .bind(userId)
    .all<{ id: string; url: string; code: string | null }>();
  return rows.results || [];
}

/** 分组筛选：all=全部，ungrouped=未分组，其余按分组 id 过滤 */
export type FavoriteGroupFilter = 'all' | 'ungrouped' | (string & {});

/**
 * 分页查询（控制台收藏页）：可选标题搜索、排序与分组筛选。
 *
 * group 归属在 user_favorite_group_items 中，用 LEFT JOIN 取 group_id，
 * 这样同一份 SELECT 同时覆盖「全部 / 未分组 / 指定分组」三种视图。
 */
export async function listFavoritesPaged(
  db: D1Database,
  userId: string,
  opts: {
    q: string;
    sortKey: 'title' | 'created_at';
    sortDir: 'ASC' | 'DESC';
    limit: number;
    offset: number;
    groupId?: FavoriteGroupFilter;
  }
): Promise<{ rows: UserFavorite[]; total: number }> {
  const join = 'LEFT JOIN user_favorite_group_items gi ON gi.favorite_id = f.id AND gi.user_id = ?';
  const conditions: string[] = ['f.user_id = ?'];
  // 参数顺序必须与 SQL 中占位符一致：JOIN 的 user_id → WHERE 的 user_id → 其它过滤
  const filterArgs: unknown[] = [userId, userId];

  if (opts.groupId === 'ungrouped') {
    conditions.push('gi.group_id IS NULL');
  } else if (opts.groupId && opts.groupId !== 'all') {
    conditions.push('gi.group_id = ?');
    filterArgs.push(opts.groupId);
  }

  if (opts.q) {
    conditions.push("f.title LIKE ? ESCAPE '\\'");
    filterArgs.push(`%${escapeLikePattern(opts.q)}%`);
  }

  const where = conditions.join(' AND ');
  // sortKey 由调用方从固定白名单传入，不拼接用户输入
  const orderColumn = opts.sortKey === 'title' ? 'f.title COLLATE NOCASE' : 'f.created_at';

  const [rowsResult, totalRow] = await Promise.all([
    db
      .prepare(
        `SELECT f.*, gi.group_id AS group_id FROM user_favorites f ${join}
         WHERE ${where} ORDER BY ${orderColumn} ${opts.sortDir}, f.id ${opts.sortDir} LIMIT ? OFFSET ?`
      )
      .bind(...filterArgs, opts.limit, opts.offset)
      .all<UserFavorite>(),
    db
      .prepare(`SELECT COUNT(*) as count FROM user_favorites f ${join} WHERE ${where}`)
      .bind(...filterArgs)
      .first<{ count: number }>(),
  ]);
  return { rows: rowsResult.results || [], total: totalRow?.count ?? 0 };
}

/** 全量收藏（仪表盘 / 导出使用，不做分页）；带 group_id 便于导出保留分组信息 */
export async function listAllFavorites(db: D1Database, userId: string): Promise<UserFavorite[]> {
  const rows = await db
    .prepare(
      `SELECT f.*, gi.group_id AS group_id FROM user_favorites f
       LEFT JOIN user_favorite_group_items gi ON gi.favorite_id = f.id AND gi.user_id = ?
       WHERE f.user_id = ? ORDER BY f.created_at DESC`
    )
    .bind(userId, userId)
    .all<UserFavorite>();
  return rows.results || [];
}

/** 按 url 查重：同一用户重复收藏同一链接时直接返回已有记录 */
export async function findFavoriteByUrl(
  db: D1Database,
  userId: string,
  url: string
): Promise<UserFavorite | null> {
  return db
    .prepare('SELECT * FROM user_favorites WHERE user_id = ? AND url = ?')
    .bind(userId, url)
    .first<UserFavorite>();
}

/** 当前收藏数量（用于上限校验） */
export async function countFavorites(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) as count FROM user_favorites WHERE user_id = ?')
    .bind(userId)
    .first<{ count: number }>();
  return row?.count ?? 0;
}

/** 写入一条收藏 */
export async function insertFavorite(
  db: D1Database,
  record: {
    id: string;
    userId: string;
    title: string;
    subtitle: string | null;
    url: string;
    icon: string | null;
    keyword: string | null;
    code: string | null;
    cover: string | null;
    actors: string | null;
    duration: string | null;
    tags: string | null;
    releaseDate: string | null;
    publisher: string | null;
    magnetLink: string | null;
    status: string;
    now: number;
  }
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO user_favorites (id, user_id, title, subtitle, url, icon, keyword, code, cover, actors, duration, tags, release_date, publisher, magnet_link, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      record.id,
      record.userId,
      record.title,
      record.subtitle,
      record.url,
      record.icon,
      record.keyword,
      record.code,
      record.cover,
      record.actors,
      record.duration,
      record.tags,
      record.releaseDate,
      record.publisher,
      record.magnetLink,
      record.status,
      record.now,
      record.now
    )
    .run();
}

/** 并发插入可能突破上限，插入后兜底裁剪到最近的 N 条（连带清理分组归属） */
export async function trimFavoritesToLimit(
  db: D1Database,
  userId: string,
  max: number
): Promise<void> {
  const overflow = `user_id = ? AND id NOT IN (
     SELECT id FROM user_favorites WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?
   )`;
  await db.batch([
    db
      .prepare(`DELETE FROM user_favorite_group_items WHERE favorite_id IN (SELECT id FROM user_favorites WHERE ${overflow})`)
      .bind(userId, userId, max),
    db.prepare(`DELETE FROM user_favorites WHERE ${overflow}`).bind(userId, userId, max),
  ]);
}

/** 删除一条收藏（连带清掉分组归属），返回收藏的受影响行数 */
export async function deleteFavorite(
  db: D1Database,
  id: string,
  userId: string
): Promise<number> {
  const results = await db.batch([
    db
      .prepare('DELETE FROM user_favorite_group_items WHERE favorite_id = ? AND user_id = ?')
      .bind(id, userId),
    db.prepare('DELETE FROM user_favorites WHERE id = ? AND user_id = ?').bind(id, userId),
  ]);
  return results[1]?.meta?.changes ?? 0;
}

/** 批量删除收藏（含分组归属）；WHERE 同时带 id 与 user_id，删不到他人记录 */
export async function batchDeleteFavorites(
  db: D1Database,
  userId: string,
  ids: string[]
): Promise<number> {
  if (ids.length === 0) return 0;
  const placeholders = ids.map(() => '?').join(',');
  const results = await db.batch([
    db
      .prepare(`DELETE FROM user_favorite_group_items WHERE user_id = ? AND favorite_id IN (${placeholders})`)
      .bind(userId, ...ids),
    db
      .prepare(`DELETE FROM user_favorites WHERE user_id = ? AND id IN (${placeholders})`)
      .bind(userId, ...ids),
  ]);
  return results[1]?.meta?.changes ?? 0;
}

/** 按 id 查询收藏（更新状态前校验归属） */
export async function findFavoriteById(
  db: D1Database,
  id: string,
  userId: string
): Promise<UserFavorite | null> {
  return db
    .prepare('SELECT * FROM user_favorites WHERE id = ? AND user_id = ?')
    .bind(id, userId)
    .first<UserFavorite>();
}

/** 更新收藏状态 */
export async function updateFavoriteStatus(
  db: D1Database,
  id: string,
  userId: string,
  status: string,
  now: number
): Promise<void> {
  await db
    .prepare('UPDATE user_favorites SET status = ?, updated_at = ? WHERE id = ? AND user_id = ?')
    .bind(status, now, id, userId)
    .run();
}
