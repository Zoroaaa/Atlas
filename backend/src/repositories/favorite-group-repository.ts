/**
 * 收藏分组仓储：只负责 user_favorite_groups 与 user_favorite_group_items 的 SQL。
 *
 * 约束：所有语句必须带 user_id；归属写入前由路由校验分组与收藏都属于当前用户，
 * 仓储本身仍用 user_id 过滤，避免越权写入他人数据。
 */
import type { FavoriteGroup } from '@/types';

export type FavoriteGroupWithCount = FavoriteGroup & { favorite_count: number };

/** 分组列表（带当前用户的收藏数），按用户自定义顺序返回 */
export async function listFavoriteGroups(
  db: D1Database,
  userId: string
): Promise<FavoriteGroupWithCount[]> {
  const rows = await db
    .prepare(
      `SELECT g.id, g.user_id, g.name, g.sort_order, g.created_at, g.updated_at,
              COUNT(i.favorite_id) AS favorite_count
       FROM user_favorite_groups g
       LEFT JOIN user_favorite_group_items i
         ON i.group_id = g.id AND i.user_id = g.user_id
       WHERE g.user_id = ?
       GROUP BY g.id
       ORDER BY g.sort_order ASC, g.created_at ASC`
    )
    .bind(userId)
    .all<FavoriteGroupWithCount>();
  return rows.results || [];
}

/** 按 id + user_id 查分组：既用于重命名/删除，也用于移动收藏前的归属校验 */
export async function findFavoriteGroupById(
  db: D1Database,
  userId: string,
  groupId: string
): Promise<FavoriteGroup | null> {
  return db
    .prepare('SELECT * FROM user_favorite_groups WHERE id = ? AND user_id = ?')
    .bind(groupId, userId)
    .first<FavoriteGroup>();
}

/** 按名称查重（忽略大小写）；重命名时传 excludeId 排除自身 */
export async function findFavoriteGroupByName(
  db: D1Database,
  userId: string,
  name: string,
  excludeId?: string
): Promise<{ id: string } | null> {
  const sql = excludeId
    ? 'SELECT id FROM user_favorite_groups WHERE user_id = ? AND name = ? COLLATE NOCASE AND id != ?'
    : 'SELECT id FROM user_favorite_groups WHERE user_id = ? AND name = ? COLLATE NOCASE';
  const statement = db.prepare(sql);
  return (excludeId
    ? statement.bind(userId, name, excludeId)
    : statement.bind(userId, name)
  ).first<{ id: string }>();
}

/** 当前用户的分组数量（用于上限校验） */
export async function countFavoriteGroups(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) AS count FROM user_favorite_groups WHERE user_id = ?')
    .bind(userId)
    .first<{ count: number }>();
  return row?.count ?? 0;
}

/** 已归入分组的收藏数；与收藏总数相减即「未分组」数量 */
export async function countGroupedFavorites(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) AS count FROM user_favorite_group_items WHERE user_id = ?')
    .bind(userId)
    .first<{ count: number }>();
  return row?.count ?? 0;
}

/** 新建分组；sort_order 取当前最大值 +1，调用方无需关心排序值 */
export async function createFavoriteGroup(
  db: D1Database,
  rec: { id: string; userId: string; name: string; now: number }
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO user_favorite_groups (id, user_id, name, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, COALESCE((SELECT MAX(sort_order) FROM user_favorite_groups WHERE user_id = ?), -1) + 1, ?, ?)`
    )
    .bind(rec.id, rec.userId, rec.name, rec.userId, rec.now, rec.now)
    .run();
}

/** 重命名分组，返回受影响行数（0 表示不存在或不属于当前用户） */
export async function renameFavoriteGroup(
  db: D1Database,
  userId: string,
  groupId: string,
  name: string,
  now: number
): Promise<number> {
  const result = await db
    .prepare('UPDATE user_favorite_groups SET name = ?, updated_at = ? WHERE id = ? AND user_id = ?')
    .bind(name, now, groupId, userId)
    .run();
  return result.meta?.changes ?? 0;
}

/** 按传入顺序重写 sort_order；ids 只包含当前用户可见的分组，越权 id 不会命中 */
export async function reorderFavoriteGroups(
  db: D1Database,
  userId: string,
  ids: string[],
  now: number
): Promise<void> {
  if (ids.length === 0) return;
  await db.batch(
    ids.map((id, index) =>
      db
        .prepare('UPDATE user_favorite_groups SET sort_order = ?, updated_at = ? WHERE id = ? AND user_id = ?')
        .bind(index, now, id, userId)
    )
  );
}

/**
 * 删除分组：先清归属行再删分组。
 * 收藏本身保留（回到未分组），不依赖 D1 是否开启外键级联。
 */
export async function deleteFavoriteGroup(
  db: D1Database,
  userId: string,
  groupId: string
): Promise<number> {
  const results = await db.batch([
    db
      .prepare('DELETE FROM user_favorite_group_items WHERE group_id = ? AND user_id = ?')
      .bind(groupId, userId),
    db
      .prepare('DELETE FROM user_favorite_groups WHERE id = ? AND user_id = ?')
      .bind(groupId, userId),
  ]);
  return results[1]?.meta?.changes ?? 0;
}

/** 单条收藏归组；groupId 为 null 表示移回未分组 */
export async function assignFavoriteGroup(
  db: D1Database,
  userId: string,
  favoriteId: string,
  groupId: string | null,
  now: number
): Promise<void> {
  if (groupId === null) {
    await db
      .prepare('DELETE FROM user_favorite_group_items WHERE favorite_id = ? AND user_id = ?')
      .bind(favoriteId, userId)
      .run();
    return;
  }

  // ON CONFLICT 复用同一件收藏的主键，避免先删后插出现中间态
  await db
    .prepare(
      `INSERT INTO user_favorite_group_items (favorite_id, group_id, user_id, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(favorite_id) DO UPDATE SET group_id = excluded.group_id, user_id = excluded.user_id`
    )
    .bind(favoriteId, groupId, userId, now)
    .run();
}

/**
 * 批量归组：只处理当前用户名下的收藏（INSERT ... SELECT 带 user_id 过滤）。
 * groupId 为 null 时清空这些收藏的归属。
 */
export async function batchAssignFavorites(
  db: D1Database,
  userId: string,
  favoriteIds: string[],
  groupId: string | null,
  now: number
): Promise<void> {
  if (favoriteIds.length === 0) return;
  const placeholders = favoriteIds.map(() => '?').join(',');

  if (groupId === null) {
    await db
      .prepare(
        `DELETE FROM user_favorite_group_items WHERE user_id = ? AND favorite_id IN (${placeholders})`
      )
      .bind(userId, ...favoriteIds)
      .run();
    return;
  }

  await db.batch([
    db
      .prepare(
        `DELETE FROM user_favorite_group_items WHERE user_id = ? AND favorite_id IN (${placeholders})`
      )
      .bind(userId, ...favoriteIds),
    db
      .prepare(
        `INSERT INTO user_favorite_group_items (favorite_id, group_id, user_id, created_at)
         SELECT id, ?, ?, ? FROM user_favorites WHERE user_id = ? AND id IN (${placeholders})
         ON CONFLICT(favorite_id) DO UPDATE SET group_id = excluded.group_id, user_id = excluded.user_id`
      )
      .bind(groupId, userId, now, userId, ...favoriteIds),
  ]);
}
