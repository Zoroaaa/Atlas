/**
 * 管理后台用户与角色仓储：角色、用户统计/列表/详情、角色与状态维护、活跃排名。
 */
import type { Role, User } from '@/types';
import type { Row, SqlValue } from './shared';

// ── 角色管理 ────────────────────────────────────────────────────────

/** 查询全部角色（按优先级倒序） */
export async function listRoles(db: D1Database): Promise<Role[]> {
  const rows = await db.prepare('SELECT * FROM roles ORDER BY priority DESC').all<Role>();
  return rows.results || [];
}

/** 按 id 查询角色 */
export async function findRoleById(db: D1Database, roleId: string): Promise<Role | null> {
  return db.prepare('SELECT * FROM roles WHERE id = ?').bind(roleId).first<Role>();
}

// ── 用户统计与列表 ──────────────────────────────────────────────────

/** 用户概览统计行 */
export interface UserStatsRow {
  total: number;
  active: number;
  inactive: number;
  verified: number;
  new_today: number;
  new_week: number;
  new_month: number;
}

/** 用户概览统计（总量 / 活跃 / 验证 / 新增） */
export async function getUserStats(
  db: D1Database,
  opts: { oneDayAgo: number; oneWeekAgo: number; oneMonthAgo: number }
): Promise<UserStatsRow | null> {
  return db
    .prepare(
      `SELECT 
        COUNT(*) as total,
        COALESCE(SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END), 0) as active,
        COALESCE(SUM(CASE WHEN is_active = 0 THEN 1 ELSE 0 END), 0) as inactive,
        COALESCE(SUM(CASE WHEN email_verified = 1 THEN 1 ELSE 0 END), 0) as verified,
        COALESCE(SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END), 0) as new_today,
        COALESCE(SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END), 0) as new_week,
        COALESCE(SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END), 0) as new_month
      FROM users`
    )
    .bind(opts.oneDayAgo, opts.oneWeekAgo, opts.oneMonthAgo)
    .first<UserStatsRow>();
}

/** 统计自某时刻起有会话活跃的去重用户数 */
export async function countActiveUsersSince(db: D1Database, since: number): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(DISTINCT user_id) as count FROM user_sessions WHERE last_activity > ?')
    .bind(since)
    .first<{ count: number }>();
  return row?.count || 0;
}

/** 角色用户分布（角色名 → 用户数） */
export async function listRoleUserDistribution(
  db: D1Database
): Promise<Array<{ display_name: string; count: number }>> {
  const rows = await db
    .prepare(
      `SELECT r.display_name, COUNT(u.id) as count
       FROM roles r
       LEFT JOIN users u ON r.id = u.role_id
       GROUP BY r.id
       ORDER BY count DESC`
    )
    .all<{ display_name: string; count: number }>();
  return rows.results || [];
}

/** 用户列表行（含角色名） */
export type AdminUserListRow = User & { role_name?: string; role_display_name?: string };

/** 用户列表过滤条件 */
function userListFilter(opts: { search?: string; status?: string; roleId?: string }): {
  clause: string;
  params: SqlValue[];
} {
  let clause = 'WHERE 1=1';
  const params: SqlValue[] = [];

  if (opts.search) {
    clause += ' AND (u.username LIKE ? OR u.email LIKE ?)';
    params.push(`%${opts.search}%`, `%${opts.search}%`);
  }
  if (opts.status === 'active') {
    clause += ' AND u.is_active = 1';
  } else if (opts.status === 'inactive') {
    clause += ' AND u.is_active = 0';
  }
  if (opts.roleId) {
    clause += ' AND u.role_id = ?';
    params.push(opts.roleId);
  }
  return { clause, params };
}

/**
 * 分页查询用户列表（含角色名，按创建时间倒序）。
 * COUNT 与列表同批执行：1 个 D1 往返，避免两次请求。
 */
export async function listUsers(
  db: D1Database,
  opts: { search?: string; status?: string; roleId?: string; limit: number; offset: number }
): Promise<{ total: number; rows: AdminUserListRow[] }> {
  const { clause, params } = userListFilter(opts);
  const [countResult, rowsResult] = (await db.batch([
    db.prepare(`SELECT COUNT(*) as total FROM users u ${clause}`).bind(...params),
    db.prepare(
      `SELECT u.id, u.username, u.email, u.is_active, u.email_verified, u.login_count, 
              u.created_at, u.last_login, u.role_id,
              r.name as role_name, r.display_name as role_display_name
       FROM users u
       LEFT JOIN roles r ON u.role_id = r.id
       ${clause}
       ORDER BY u.created_at DESC
       LIMIT ? OFFSET ?`
    ).bind(...params, opts.limit, opts.offset),
  ])) as unknown as [
    { results: Array<{ total: number }> },
    { results: AdminUserListRow[] },
  ];

  return { total: countResult.results?.[0]?.total || 0, rows: rowsResult.results || [] };
}

/** 用户详情行（含角色信息） */
export type AdminUserWithRole = User & {
  role_name?: string | null;
  role_display_name?: string | null;
};

/** 按 id 查询用户详情（含角色名） */
export async function findUserDetailById(db: D1Database, userId: string): Promise<AdminUserWithRole | null> {
  return db
    .prepare(
      `SELECT u.*, r.name as role_name, r.display_name as role_display_name
       FROM users u
       LEFT JOIN roles r ON u.role_id = r.id
       WHERE u.id = ?`
    )
    .bind(userId)
    .first<AdminUserWithRole>();
}

/** 查询用户最近会话（最多 10 条，按活跃时间倒序） */
export async function listUserRecentSessions(db: D1Database, userId: string): Promise<Row[]> {
  const rows = await db
    .prepare(
      'SELECT id, ip_address, user_agent, created_at, last_activity, expires_at FROM user_sessions WHERE user_id = ? ORDER BY last_activity DESC LIMIT 10'
    )
    .bind(userId)
    .all();
  return rows.results || [];
}

/** 统计用户收藏数 */
export async function countUserFavorites(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) as count FROM user_favorites WHERE user_id = ?')
    .bind(userId)
    .first<{ count: number }>();
  return row?.count || 0;
}

/** 统计用户搜索历史数 */
export async function countUserSearchHistory(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) as count FROM user_search_history WHERE user_id = ?')
    .bind(userId)
    .first<{ count: number }>();
  return row?.count || 0;
}

/** 查询用户近期关键行为（登录/搜索/收藏，最多 20 条） */
export async function listUserRecentActions(
  db: D1Database,
  userId: string
): Promise<Array<{ action: string; created_at: number }>> {
  const rows = await db
    .prepare(
      `SELECT action, created_at FROM user_actions 
       WHERE user_id = ? AND action IN ('login', 'login_failed', 'search', 'favorite')
       ORDER BY created_at DESC LIMIT 20`
    )
    .bind(userId)
    .all<{ action: string; created_at: number }>();
  return rows.results || [];
}

// ── 用户角色 / 状态 / 权限维护 ──────────────────────────────────────

/** 用户角色引用（用于角色变更） */
export type UserRoleRef = { id: string; username: string; role_id?: string };

/** 查询用户角色引用（id / username / role_id） */
export async function findUserRoleRef(db: D1Database, userId: string): Promise<UserRoleRef | null> {
  return db
    .prepare('SELECT id, username, role_id FROM users WHERE id = ?')
    .bind(userId)
    .first<UserRoleRef>();
}

/** 更新用户角色 */
export async function updateUserRole(
  db: D1Database,
  opts: { userId: string; roleId: string; now: number }
): Promise<void> {
  await db
    .prepare('UPDATE users SET role_id = ?, updated_at = ? WHERE id = ?')
    .bind(opts.roleId, opts.now, opts.userId)
    .run();
}

/** 删除某用户全部会话（强制重新登录） */
export async function deleteUserSessions(db: D1Database, userId: string): Promise<void> {
  await db.prepare('DELETE FROM user_sessions WHERE user_id = ?').bind(userId).run();
}

/** 更新用户启用状态 */
export async function updateUserStatus(
  db: D1Database,
  opts: { userId: string; isActive: boolean; now: number }
): Promise<void> {
  await db
    .prepare('UPDATE users SET is_active = ?, updated_at = ? WHERE id = ?')
    .bind(opts.isActive ? 1 : 0, opts.now, opts.userId)
    .run();
}

/** 查询用户的角色名与优先级（用于权限隔离判断） */
export async function findUserRolePriority(
  db: D1Database,
  userId: string
): Promise<{ role_name: string; priority: number } | null> {
  return db
    .prepare('SELECT r.name as role_name, r.priority FROM users u LEFT JOIN roles r ON u.role_id = r.id WHERE u.id = ?')
    .bind(userId)
    .first<{ role_name: string; priority: number }>();
}

/** 查询目标用户的角色与优先级信息 */
export async function findUserRoleAndPriority(
  db: D1Database,
  userId: string
): Promise<(User & { role_name: string; priority: number }) | null> {
  return db
    .prepare(
      'SELECT u.id, u.username, u.role_id, r.name as role_name, r.priority FROM users u LEFT JOIN roles r ON u.role_id = r.id WHERE u.id = ?'
    )
    .bind(userId)
    .first<User & { role_name: string; priority: number }>();
}

// ── 登录日志 / 活跃用户 / 活跃排名 ──────────────────────────────────

/** 活跃排名聚合行 */
export interface ActivityRankingRow {
  id: string;
  username: string;
  email: string;
  is_active: number;
  last_login: number | null;
  role_display_name: string | null;
  searches: number;
  favorites: number;
  follows: number;
  logins: number;
  last_active_at: number;
}

/**
 * 查询活跃排名原始聚合数据。
 *
 * 口径：搜索/收藏/关注取业务表（用户操作必然落表），登录取行为日志。
 * 不复用行为日志的「其他行为」，避免 admin_* 管理操作把管理员活跃分抬高。
 */
export async function queryActivityRanking(
  db: D1Database,
  opts: { startTime: number }
): Promise<ActivityRankingRow[]> {
  const rows = await db
    .prepare(
      `WITH search_counts AS (
        SELECT user_id, COUNT(*) AS searches, MAX(created_at) AS last_search_at
        FROM user_search_history
        WHERE created_at >= ? AND user_id IS NOT NULL
        GROUP BY user_id
      ),
      favorite_counts AS (
        SELECT user_id, COUNT(*) AS favorites, MAX(created_at) AS last_favorite_at
        FROM user_favorites
        WHERE created_at >= ?
        GROUP BY user_id
      ),
      follow_counts AS (
        SELECT user_id, COUNT(*) AS follows, MAX(created_at) AS last_follow_at
        FROM user_follows
        WHERE created_at >= ?
        GROUP BY user_id
      ),
      login_counts AS (
        SELECT user_id, COUNT(*) AS logins, MAX(created_at) AS last_login_at
        FROM user_actions
        WHERE action = 'login' AND created_at >= ? AND user_id IS NOT NULL
        GROUP BY user_id
      )
      SELECT u.id, u.username, u.email, u.is_active, u.last_login,
             r.display_name AS role_display_name,
             COALESCE(sc.searches, 0) AS searches,
             COALESCE(fc.favorites, 0) AS favorites,
             COALESCE(fl.follows, 0) AS follows,
             COALESCE(lc.logins, 0) AS logins,
             MAX(
               COALESCE(sc.last_search_at, 0),
               COALESCE(fc.last_favorite_at, 0),
               COALESCE(fl.last_follow_at, 0),
               COALESCE(lc.last_login_at, 0)
             ) AS last_active_at
      FROM users u
      LEFT JOIN roles r ON u.role_id = r.id
      LEFT JOIN search_counts sc ON sc.user_id = u.id
      LEFT JOIN favorite_counts fc ON fc.user_id = u.id
      LEFT JOIN follow_counts fl ON fl.user_id = u.id
      LEFT JOIN login_counts lc ON lc.user_id = u.id
      WHERE COALESCE(sc.searches, 0) + COALESCE(fc.favorites, 0)
          + COALESCE(fl.follows, 0) + COALESCE(lc.logins, 0) > 0`
    )
    .bind(opts.startTime, opts.startTime, opts.startTime, opts.startTime)
    .all<ActivityRankingRow>();
  return rows.results || [];
}

/** 统计窗口内提交的反馈数，仅用于排行概览展示，不参与综合计分 */
export async function countFeedbackSince(db: D1Database, since: number): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) AS total FROM user_feedback WHERE created_at >= ?')
    .bind(since)
    .first<{ total: number }>();
  return row?.total || 0;
}
