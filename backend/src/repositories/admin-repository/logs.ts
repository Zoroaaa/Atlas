/**
 * 管理后台行为日志仓储：行为统计、登录统计与日志列表。
 */
import type { UserAction } from '@/types';
import type { SqlValue } from './shared';

// ── 行为日志统计与列表 ──────────────────────────────────────────────

/** 行为日志总数 */
export async function countUserActions(db: D1Database): Promise<number> {
  const row = await db.prepare('SELECT COUNT(*) as total FROM user_actions').first<{ total: number }>();
  return row?.total || 0;
}

/** 统计自某时刻起的行为日志数 */
export async function countUserActionsSince(db: D1Database, since: number): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) as count FROM user_actions WHERE created_at > ?')
    .bind(since)
    .first<{ count: number }>();
  return row?.count || 0;
}

/** 统计自某时刻起行为日志涉及的去重用户数 */
export async function countDistinctUsersSince(db: D1Database, since: number): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(DISTINCT user_id) as count FROM user_actions WHERE created_at > ? AND user_id IS NOT NULL')
    .bind(since)
    .first<{ count: number }>();
  return row?.count || 0;
}

/** 行为类型分布（自某时刻起，按次数倒序 Top 10） */
export async function listActionsByType(
  db: D1Database,
  since: number
): Promise<Array<{ action: string; count: number }>> {
  const rows = await db
    .prepare(
      `SELECT action, COUNT(*) as count
      FROM user_actions
      WHERE created_at > ?
      GROUP BY action
      ORDER BY count DESC
      LIMIT 10`
    )
    .bind(since)
    .all<{ action: string; count: number }>();
  return rows.results || [];
}

/** 登录行为统计（成功 / 失败，自某时刻起） */
export async function getLoginActionStats(
  db: D1Database,
  since: number
): Promise<{ success: number; failed: number } | null> {
  return db
    .prepare(
      `SELECT 
        SUM(CASE WHEN action = 'login' THEN 1 ELSE 0 END) as success,
        SUM(CASE WHEN action = 'login_failed' THEN 1 ELSE 0 END) as failed
      FROM user_actions
      WHERE action IN ('login', 'login_failed') AND created_at > ?`
    )
    .bind(since)
    .first<{ success: number; failed: number }>();
}

/** 行为日志行（含用户名） */
export type ActionLogRow = UserAction & { username: string | null };

/** 行为日志过滤条件 */
function actionLogFilter(opts: { userId?: string; username?: string; action?: string }): {
  clause: string;
  params: SqlValue[];
} {
  const conditions: string[] = [];
  const params: SqlValue[] = [];

  if (opts.userId) {
    conditions.push('a.user_id = ?');
    params.push(opts.userId);
  }
  if (opts.username) {
    conditions.push('u.username LIKE ?');
    params.push(`%${opts.username}%`);
  }
  if (opts.action) {
    // 支持逗号分隔多值；值只作为绑定参数，不参与 SQL 拼接
    const actions = opts.action.split(',').map(a => a.trim()).filter(Boolean);
    if (actions.length > 0) {
      conditions.push(`a.action IN (${actions.map(() => '?').join(', ')})`);
      params.push(...actions);
    }
  }
  const clause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  return { clause, params };
}

/** 统计行为日志总数（按用户 / 用户名 / 动作过滤） */
export async function countActionLogs(
  db: D1Database,
  opts: { userId?: string; username?: string; action?: string }
): Promise<number> {
  const { clause, params } = actionLogFilter(opts);
  const row = await db
    .prepare(`SELECT COUNT(*) as total FROM user_actions a LEFT JOIN users u ON a.user_id = u.id ${clause}`)
    .bind(...params)
    .first<{ total: number }>();
  return row?.total || 0;
}

/** 分页查询行为日志（含用户名，按创建时间倒序） */
export async function listActionLogs(
  db: D1Database,
  opts: { userId?: string; username?: string; action?: string; limit: number; offset: number }
): Promise<ActionLogRow[]> {
  const { clause, params } = actionLogFilter(opts);
  const rows = await db
    .prepare(
      `SELECT a.*, u.username
      FROM user_actions a
      LEFT JOIN users u ON a.user_id = u.id
      ${clause}
      ORDER BY a.created_at DESC
      LIMIT ? OFFSET ?`
    )
    .bind(...params, opts.limit, opts.offset)
    .all<ActionLogRow>();
  return rows.results || [];
}
