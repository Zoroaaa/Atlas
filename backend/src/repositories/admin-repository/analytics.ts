/**
 * 管理后台分析事件仓储：事件统计、类型/来源/小时分布与事件列表。
 */
import type { Row, SqlValue } from './shared';

// ── 分析事件 ────────────────────────────────────────────────────────

/** 统计自某时刻起的分析事件数 */
export async function countAnalyticsEventsSince(db: D1Database, startTime: number): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) as count FROM analytics_events WHERE created_at > ?')
    .bind(startTime)
    .first<{ count: number }>();
  return row?.count || 0;
}

/** 分析事件类型分布（自某时刻起） */
export async function listAnalyticsEventsByType(db: D1Database, startTime: number): Promise<Row[]> {
  const rows = await db
    .prepare(
      `SELECT event_type, COUNT(*) as count
      FROM analytics_events
      WHERE created_at > ?
      GROUP BY event_type
      ORDER BY count DESC`
    )
    .bind(startTime)
    .all();
  return rows.results || [];
}

/** 分析事件按天趋势（自某时刻起） */
export async function listAnalyticsDailyEvents(db: D1Database, startTime: number): Promise<Row[]> {
  const rows = await db
    .prepare(
      `SELECT date(created_at / 1000, 'unixepoch') as date, COUNT(*) as count
      FROM analytics_events
      WHERE created_at > ?
      GROUP BY date
      ORDER BY date`
    )
    .bind(startTime)
    .all();
  return rows.results || [];
}

/** 统计分析事件去重用户数（自某时刻起） */
export async function countAnalyticsUniqueUsers(db: D1Database, startTime: number): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(DISTINCT user_id) as count FROM analytics_events WHERE created_at > ? AND user_id IS NOT NULL')
    .bind(startTime)
    .first<{ count: number }>();
  return row?.count || 0;
}

/** 统计分析事件去重会话数（自某时刻起） */
export async function countAnalyticsUniqueSessions(db: D1Database, startTime: number): Promise<number> {
  const row = await db
    .prepare(
      'SELECT COUNT(DISTINCT session_id) as count FROM analytics_events WHERE created_at > ? AND session_id IS NOT NULL'
    )
    .bind(startTime)
    .first<{ count: number }>();
  return row?.count || 0;
}

/** 分析事件来源 Top 10（自某时刻起） */
export async function listAnalyticsTopReferers(db: D1Database, startTime: number): Promise<Row[]> {
  const rows = await db
    .prepare(
      `SELECT referer, COUNT(*) as count
      FROM analytics_events
      WHERE created_at > ? AND referer IS NOT NULL
      GROUP BY referer
      ORDER BY count DESC
      LIMIT 10`
    )
    .bind(startTime)
    .all();
  return rows.results || [];
}

/** 分析事件按小时分布（自某时刻起） */
export async function listAnalyticsHourlyDistribution(db: D1Database, startTime: number): Promise<Row[]> {
  const rows = await db
    .prepare(
      `SELECT strftime('%H', datetime(created_at / 1000, 'unixepoch')) as hour, COUNT(*) as count
      FROM analytics_events
      WHERE created_at > ?
      GROUP BY hour
      ORDER BY hour`
    )
    .bind(startTime)
    .all();
  return rows.results || [];
}

/** 分析事件过滤条件 */
function analyticsEventFilter(opts: { startTime: number; eventType?: string; userId?: string }): {
  clause: string;
  params: SqlValue[];
} {
  let clause = 'WHERE e.created_at > ?';
  const params: SqlValue[] = [opts.startTime];

  if (opts.eventType) {
    clause += ' AND e.event_type = ?';
    params.push(opts.eventType);
  }
  if (opts.userId) {
    clause += ' AND e.user_id = ?';
    params.push(opts.userId);
  }
  return { clause, params };
}

/** 统计分析事件总数（按类型 / 用户过滤） */
export async function countAnalyticsEvents(
  db: D1Database,
  opts: { startTime: number; eventType?: string; userId?: string }
): Promise<number> {
  const { clause, params } = analyticsEventFilter(opts);
  const row = await db
    .prepare(`SELECT COUNT(*) as total FROM analytics_events e ${clause}`)
    .bind(...params)
    .first<{ total: number }>();
  return row?.total || 0;
}

/** 分页查询分析事件列表（含用户名，按创建时间倒序） */
export async function listAnalyticsEvents(
  db: D1Database,
  opts: { startTime: number; eventType?: string; userId?: string; limit: number; offset: number }
): Promise<Row[]> {
  const { clause, params } = analyticsEventFilter(opts);
  const rows = await db
    .prepare(
      `SELECT e.*, u.username
      FROM analytics_events e
      LEFT JOIN users u ON e.user_id = u.id
      ${clause}
      ORDER BY e.created_at DESC
      LIMIT ? OFFSET ?`
    )
    .bind(...params, opts.limit, opts.offset)
    .all();
  return rows.results || [];
}
