/**
 * 管理后台会话仓储：会话统计、列表、详情与删除。
 */
import type { Row, SqlValue } from './shared';

// ── 会话管理 ────────────────────────────────────────────────────────

/** 会话总数 */
export async function countAllSessions(db: D1Database): Promise<number> {
  const row = await db.prepare('SELECT COUNT(*) as total FROM user_sessions').first<{ total: number }>();
  return row?.total || 0;
}

/** 活跃会话统计（未过期会话数与去重用户数） */
export async function getActiveSessionStats(
  db: D1Database,
  now: number
): Promise<{ active: number; unique_users: number } | null> {
  return db
    .prepare(
      `SELECT 
        COUNT(*) as active,
        COUNT(DISTINCT user_id) as unique_users
      FROM user_sessions
      WHERE expires_at > ?`
    )
    .bind(now)
    .first<{ active: number; unique_users: number }>();
}

/** 统计最近活跃且未过期的会话数 */
export async function countRecentlyActiveSessions(
  db: D1Database,
  opts: { oneHourAgo: number; now: number }
): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) as count FROM user_sessions WHERE last_activity > ? AND expires_at > ?')
    .bind(opts.oneHourAgo, opts.now)
    .first<{ count: number }>();
  return row?.count || 0;
}

/** 统计自某时刻起创建的会话数 */
export async function countSessionsSince(db: D1Database, since: number): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) as count FROM user_sessions WHERE created_at > ?')
    .bind(since)
    .first<{ count: number }>();
  return row?.count || 0;
}

/** 活跃会话设备类型分布 */
export async function listDeviceDistribution(
  db: D1Database,
  now: number
): Promise<Array<{ device_type: string; count: number }>> {
  const rows = await db
    .prepare(
      `SELECT 
        CASE 
          WHEN user_agent LIKE '%Mobile%' THEN 'Mobile'
          WHEN user_agent LIKE '%Tablet%' THEN 'Tablet'
          ELSE 'Desktop'
        END as device_type,
        COUNT(*) as count
      FROM user_sessions
      WHERE expires_at > ?
      GROUP BY device_type
      ORDER BY count DESC`
    )
    .bind(now)
    .all<{ device_type: string; count: number }>();
  return rows.results || [];
}

/** 会话列表过滤条件 */
function sessionListFilter(opts: { userId?: string; status?: string; now: number }): {
  clause: string;
  params: SqlValue[];
} {
  let clause = 'WHERE 1=1';
  const params: SqlValue[] = [];

  if (opts.userId) {
    clause += ' AND s.user_id = ?';
    params.push(opts.userId);
  }
  if (opts.status === 'active') {
    clause += ' AND s.expires_at > ?';
    params.push(opts.now);
  } else if (opts.status === 'expired') {
    clause += ' AND s.expires_at <= ?';
    params.push(opts.now);
  }
  return { clause, params };
}

/** 统计会话总数（按用户 / 状态过滤） */
export async function countSessions(
  db: D1Database,
  opts: { userId?: string; status?: string; now: number }
): Promise<number> {
  const { clause, params } = sessionListFilter(opts);
  const row = await db
    .prepare(`SELECT COUNT(*) as total FROM user_sessions s ${clause}`)
    .bind(...params)
    .first<{ total: number }>();
  return row?.total || 0;
}

/** 分页查询会话列表（含用户名 / 邮箱，按活跃时间倒序） */
export async function listSessions(
  db: D1Database,
  opts: { userId?: string; status?: string; now: number; limit: number; offset: number }
): Promise<Row[]> {
  const { clause, params } = sessionListFilter(opts);
  const rows = await db
    .prepare(
      `SELECT s.*, u.username, u.email
      FROM user_sessions s
      LEFT JOIN users u ON s.user_id = u.id
      ${clause}
      ORDER BY s.last_activity DESC
      LIMIT ? OFFSET ?`
    )
    .bind(...params, opts.limit, opts.offset)
    .all();
  return rows.results || [];
}

/** 按 id 查询会话（含用户与角色信息） */
export async function findSessionWithUserAndRole(db: D1Database, sessionId: string): Promise<Row | null> {
  return db
    .prepare(
      `SELECT s.*, u.username, r.name as role_name, r.priority
      FROM user_sessions s
      LEFT JOIN users u ON s.user_id = u.id
      LEFT JOIN roles r ON u.role_id = r.id
      WHERE s.id = ?`
    )
    .bind(sessionId)
    .first();
}

/** 按 id 删除会话 */
export async function deleteSessionById(db: D1Database, sessionId: string): Promise<void> {
  await db.prepare('DELETE FROM user_sessions WHERE id = ?').bind(sessionId).run();
}
