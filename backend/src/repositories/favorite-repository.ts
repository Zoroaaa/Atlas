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

/** 分页查询（控制台收藏页）：可选标题搜索与排序 */
export async function listFavoritesPaged(
  db: D1Database,
  userId: string,
  opts: { q: string; sortKey: 'title' | 'created_at'; sortDir: 'ASC' | 'DESC'; limit: number; offset: number }
): Promise<{ rows: UserFavorite[]; total: number }> {
  const where = opts.q ? "user_id = ? AND title LIKE ? ESCAPE '\\'" : 'user_id = ?';
  const whereArgs: unknown[] = opts.q
    ? [userId, `%${escapeLikePattern(opts.q)}%`]
    : [userId];
  // sortKey 由调用方从固定白名单传入，不拼接用户输入
  const orderColumn = opts.sortKey === 'title' ? 'title COLLATE NOCASE' : 'created_at';

  const [rowsResult, totalRow] = await Promise.all([
    db
      .prepare(
        `SELECT * FROM user_favorites WHERE ${where} ORDER BY ${orderColumn} ${opts.sortDir}, id ${opts.sortDir} LIMIT ? OFFSET ?`
      )
      .bind(...whereArgs, opts.limit, opts.offset)
      .all<UserFavorite>(),
    db
      .prepare(`SELECT COUNT(*) as count FROM user_favorites WHERE ${where}`)
      .bind(...whereArgs)
      .first<{ count: number }>(),
  ]);
  return { rows: rowsResult.results || [], total: totalRow?.count ?? 0 };
}

/** 全量收藏（仪表盘 / 导出使用，不做分页） */
export async function listAllFavorites(db: D1Database, userId: string): Promise<UserFavorite[]> {
  const rows = await db
    .prepare('SELECT * FROM user_favorites WHERE user_id = ? ORDER BY created_at DESC')
    .bind(userId)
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

/** 并发插入可能突破上限，插入后兜底裁剪到最近的 N 条 */
export async function trimFavoritesToLimit(
  db: D1Database,
  userId: string,
  max: number
): Promise<void> {
  await db
    .prepare(
      `DELETE FROM user_favorites WHERE user_id = ? AND id NOT IN (
         SELECT id FROM user_favorites WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?
       )`
    )
    .bind(userId, userId, max)
    .run();
}

/** 删除一条收藏，返回受影响行数 */
export async function deleteFavorite(
  db: D1Database,
  id: string,
  userId: string
): Promise<number> {
  const result = await db
    .prepare('DELETE FROM user_favorites WHERE id = ? AND user_id = ?')
    .bind(id, userId)
    .run();
  return result.meta?.changes ?? 0;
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
