/**
 * 在线播放平台仓储：play_platforms 表的所有 SQL 读写。
 *
 * 约束：owner_id IS NULL 为系统平台，owner_id = userId 为用户私有平台；
 * 所有查询必须显式带上 category，为后续其它搜索类别复用同一张表预留。
 */
import type { PlayPlatform } from '@codeseek/shared';

export interface PlayPlatformRow {
  id: string;
  category: string;
  name: string;
  url_template: string;
  trailing_slash: number;
  display_order: number;
  is_active: number;
  owner_id: string | null;
  created_at: number;
  updated_at: number;
}

/** 行 → 前端 DTO：isSystem 由 owner_id 派生，避免前端自行推断写权限 */
export function toPlayPlatformDto(row: PlayPlatformRow): PlayPlatform {
  return {
    id: row.id,
    category: row.category,
    name: row.name,
    urlTemplate: row.url_template,
    trailingSlash: row.trailing_slash === 1,
    displayOrder: row.display_order,
    isSystem: row.owner_id === null,
    ownerId: row.owner_id,
  };
}

// ── 查询 ─────────────────────────────────────────────

/** 当前用户可见的平台：系统平台 + 本人私有平台，按展示顺序排序 */
export async function listVisiblePlayPlatforms(
  db: D1Database,
  userId: string,
  category: string
): Promise<{ system: PlayPlatform[]; mine: PlayPlatform[] }> {
  const [systemRows, mineRows] = await Promise.all([
    db
      .prepare(
        `SELECT * FROM play_platforms
         WHERE category = ? AND owner_id IS NULL AND is_active = 1
         ORDER BY display_order ASC, name ASC`
      )
      .bind(category)
      .all<PlayPlatformRow>(),
    db
      .prepare(
        `SELECT * FROM play_platforms
         WHERE category = ? AND owner_id = ? AND is_active = 1
         ORDER BY display_order ASC, name ASC`
      )
      .bind(category, userId)
      .all<PlayPlatformRow>(),
  ]);

  return {
    system: (systemRows.results || []).map(toPlayPlatformDto),
    mine: (mineRows.results || []).map(toPlayPlatformDto),
  };
}

/** 管理后台读取系统平台列表 */
export async function listSystemPlayPlatforms(
  db: D1Database,
  category: string
): Promise<PlayPlatform[]> {
  const rows = await db
    .prepare(
      `SELECT * FROM play_platforms
       WHERE category = ? AND owner_id IS NULL AND is_active = 1
       ORDER BY display_order ASC, name ASC`
    )
    .bind(category)
    .all<PlayPlatformRow>();
  return (rows.results || []).map(toPlayPlatformDto);
}

/** 按 id 读取平台（包含已停用记录，供写操作校验归属） */
export async function findPlayPlatformById(
  db: D1Database,
  id: string
): Promise<PlayPlatformRow | null> {
  return db.prepare('SELECT * FROM play_platforms WHERE id = ?').bind(id).first<PlayPlatformRow>();
}

/** 同一归属下的平台重名检查 */
export async function findDuplicatePlayPlatform(
  db: D1Database,
  ownerId: string | null,
  category: string,
  name: string,
  excludeId?: string
): Promise<{ id: string } | null> {
  const ownerClause = ownerId === null ? 'owner_id IS NULL' : 'owner_id = ?';
  const params: (string | number)[] = ownerId === null
    ? [category, name]
    : [ownerId, category, name];
  let excludeClause = '';
  if (excludeId) {
    excludeClause = ' AND id != ?';
    params.push(excludeId);
  }
  return db
    .prepare(
      `SELECT id FROM play_platforms
       WHERE ${ownerClause} AND category = ? AND LOWER(name) = LOWER(?) AND is_active = 1${excludeClause}`
    )
    .bind(...params)
    .first<{ id: string }>();
}

/** 统计用户私有平台数量 */
export async function countUserPlayPlatforms(
  db: D1Database,
  userId: string,
  category: string
): Promise<number> {
  const row = await db
    .prepare(
      'SELECT COUNT(*) AS count FROM play_platforms WHERE owner_id = ? AND category = ? AND is_active = 1'
    )
    .bind(userId, category)
    .first<{ count: number }>();
  return row?.count || 0;
}

// ── 写入 ─────────────────────────────────────────────

/** 新建平台；ownerId 为 null 时写系统平台 */
export async function insertPlayPlatform(
  db: D1Database,
  input: {
    id: string;
    category: string;
    name: string;
    urlTemplate: string;
    trailingSlash: boolean;
    displayOrder: number;
    ownerId: string | null;
    now: number;
  }
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO play_platforms (
         id, category, name, url_template, trailing_slash, display_order,
         is_active, owner_id, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
    )
    .bind(
      input.id,
      input.category,
      input.name,
      input.urlTemplate,
      input.trailingSlash ? 1 : 0,
      input.displayOrder,
      input.ownerId,
      input.now,
      input.now
    )
    .run();
}

/** 更新平台字段 */
export async function updatePlayPlatform(
  db: D1Database,
  id: string,
  updates: {
    name?: string;
    urlTemplate?: string;
    trailingSlash?: boolean;
    displayOrder?: number;
  },
  now: number
): Promise<void> {
  const sets: string[] = [];
  const params: (string | number)[] = [];
  if (updates.name !== undefined) {
    sets.push('name = ?');
    params.push(updates.name);
  }
  if (updates.urlTemplate !== undefined) {
    sets.push('url_template = ?');
    params.push(updates.urlTemplate);
  }
  if (updates.trailingSlash !== undefined) {
    sets.push('trailing_slash = ?');
    params.push(updates.trailingSlash ? 1 : 0);
  }
  if (updates.displayOrder !== undefined) {
    sets.push('display_order = ?');
    params.push(updates.displayOrder);
  }
  if (sets.length === 0) return;
  sets.push('updated_at = ?');
  params.push(now, id);
  await db
    .prepare(`UPDATE play_platforms SET ${sets.join(', ')} WHERE id = ?`)
    .bind(...params)
    .run();
}

/** 软删除平台，保留行以便排查历史配置 */
export async function softDeletePlayPlatform(
  db: D1Database,
  id: string,
  now: number
): Promise<void> {
  await db
    .prepare('UPDATE play_platforms SET is_active = 0, updated_at = ? WHERE id = ?')
    .bind(now, id)
    .run();
}
