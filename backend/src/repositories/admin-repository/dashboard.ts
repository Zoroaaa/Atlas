/**
 * 管理后台看板仓储：首屏概览快照、趋势与用户行为分布。
 */
import type { Row } from './shared';

// ── 看板概览 ────────────────────────────────────────────────────────

/** 看板用户统计行 */
export interface DashboardUserStatsRow {
  total: number;
  active: number;
  new_today: number;
  new_week: number;
  new_month: number;
}

/** 看板用户统计（总量 / 活跃 / 新增） */
export async function getDashboardUserStats(
  db: D1Database,
  opts: { oneDayAgo: number; oneWeekAgo: number; oneMonthAgo: number }
): Promise<DashboardUserStatsRow | null> {
  return db
    .prepare(
      `SELECT 
        COUNT(*) as total,
        SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) as active,
        SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END) as new_today,
        SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END) as new_week,
        SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END) as new_month
      FROM users`
    )
    .bind(opts.oneDayAgo, opts.oneWeekAgo, opts.oneMonthAgo)
    .first<DashboardUserStatsRow>();
}

/** 看板会话统计（总量 / 活跃 / 去重用户） */
export async function getDashboardSessionStats(
  db: D1Database,
  now: number
): Promise<{ total: number; active: number; unique_users: number } | null> {
  return db
    .prepare(
      `SELECT 
        COUNT(*) as total,
        SUM(CASE WHEN expires_at > ? THEN 1 ELSE 0 END) as active,
        COUNT(DISTINCT user_id) as unique_users
      FROM user_sessions`
    )
    .bind(now)
    .first<{ total: number; active: number; unique_users: number }>();
}

/** 看板行为统计（总量 / 去重用户 / 今日 / 本周） */
export async function getDashboardActionStats(
  db: D1Database,
  opts: { oneDayAgo: number; oneWeekAgo: number }
): Promise<{ total: number; unique_users: number; today: number; week: number } | null> {
  return db
    .prepare(
      `SELECT 
        COUNT(*) as total,
        COUNT(DISTINCT user_id) as unique_users,
        SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END) as today,
        SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END) as week
      FROM user_actions`
    )
    .bind(opts.oneDayAgo, opts.oneWeekAgo)
    .first<{ total: number; unique_users: number; today: number; week: number }>();
}

/** 看板分析统计（总量 / 去重用户 / 去重会话 / 今日 / 本周） */
export async function getDashboardAnalyticsStats(
  db: D1Database,
  opts: { oneDayAgo: number; oneWeekAgo: number }
): Promise<{ total: number; unique_users: number; unique_sessions: number; today: number; week: number } | null> {
  return db
    .prepare(
      `SELECT 
        COUNT(*) as total,
        COUNT(DISTINCT user_id) as unique_users,
        COUNT(DISTINCT session_id) as unique_sessions,
        SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END) as today,
        SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END) as week
      FROM analytics_events`
    )
    .bind(opts.oneDayAgo, opts.oneWeekAgo)
    .first<{ total: number; unique_users: number; unique_sessions: number; today: number; week: number }>();
}

/** 看板搜索源统计（总量 / 活跃 / 总使用量） */
export async function getDashboardSourceStats(
  db: D1Database
): Promise<{ total: number; active: number; total_usage: number } | null> {
  return db
    .prepare(
      `SELECT 
        COUNT(*) as total,
        SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) as active,
        SUM(usage_count) as total_usage
      FROM search_sources
      WHERE owner_id IS NULL`
    )
    .first<{ total: number; active: number; total_usage: number }>();
}

/** 看板搜索统计（总量 / 去重用户 / 今日 / 本周） */
export async function getDashboardSearchStats(
  db: D1Database,
  opts: { oneDayAgo: number; oneWeekAgo: number }
): Promise<{ total: number; unique_users: number; today: number; week: number } | null> {
  return db
    .prepare(
      `SELECT 
        COUNT(*) as total,
        COUNT(DISTINCT user_id) as unique_users,
        SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END) as today,
        SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END) as week
      FROM user_search_history`
    )
    .bind(opts.oneDayAgo, opts.oneWeekAgo)
    .first<{ total: number; unique_users: number; today: number; week: number }>();
}

/** 看板登录统计（今日成功 / 失败） */
export async function getDashboardLoginStats(
  db: D1Database,
  oneDayAgo: number
): Promise<{ success: number; failed: number } | null> {
  return db
    .prepare(
      `SELECT 
        SUM(CASE WHEN action = 'login' THEN 1 ELSE 0 END) as success,
        SUM(CASE WHEN action = 'login_failed' THEN 1 ELSE 0 END) as failed
      FROM user_actions
      WHERE action IN ('login', 'login_failed') AND created_at > ?`
    )
    .bind(oneDayAgo)
    .first<{ success: number; failed: number }>();
}

/** 看板社区统计（帖子 / 评论 / 待处理举报） */
export async function getDashboardCommunityStats(
  db: D1Database
): Promise<{ posts: number; reviews: number; pending_reports: number } | null> {
  return db
    .prepare(
      `SELECT
        (SELECT COUNT(*) FROM community_posts WHERE status = 'active') as posts,
        (SELECT COUNT(*) FROM community_comments) as reviews,
        (SELECT COUNT(*) FROM community_reports WHERE status = 'pending') as pending_reports`
    )
    .first<{ posts: number; reviews: number; pending_reports: number }>();
}

/** 看板最近行为动态（含用户名，最多 20 条） */
export async function listDashboardRecentActions(db: D1Database): Promise<Row[]> {
  const rows = await db
    .prepare(
      `SELECT a.action, a.data, a.created_at, u.username
      FROM user_actions a
      LEFT JOIN users u ON a.user_id = u.id
      ORDER BY a.created_at DESC
      LIMIT 20`
    )
    .all();
  return rows.results || [];
}

/** 看板概览快照：各分区统计 + 最近行为动态 */
export interface DashboardOverviewSnapshot {
  userStats: DashboardUserStatsRow | null;
  sessionStats: { total: number; active: number; unique_users: number } | null;
  actionStats: { total: number; unique_users: number; today: number; week: number } | null;
  analyticsStats: { total: number; unique_users: number; unique_sessions: number; today: number; week: number } | null;
  sourceStats: { total: number; active: number; total_usage: number } | null;
  searchStats: { total: number; unique_users: number; today: number; week: number } | null;
  loginStats: { success: number; failed: number } | null;
  communityStats: { posts: number; reviews: number; pending_reports: number } | null;
  recentActions: Row[];
  activeUsersToday: number;
}

/** 10 条聚合查询合并为一个 db.batch，1 个 D1 往返生成看板首屏数据。 */
export async function getDashboardOverviewSnapshot(
  db: D1Database,
  opts: { oneDayAgo: number; oneWeekAgo: number; oneMonthAgo: number; now: number }
): Promise<DashboardOverviewSnapshot> {
  const [user, session, action, analytics, source, search, login, community, recent, activeToday] =
    await db.batch([
      db.prepare(
        `SELECT COUNT(*) as total,
          SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) as active,
          SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END) as new_today,
          SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END) as new_week,
          SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END) as new_month
        FROM users`
      ).bind(opts.oneDayAgo, opts.oneWeekAgo, opts.oneMonthAgo),
      db.prepare(
        `SELECT COUNT(*) as total,
          SUM(CASE WHEN expires_at > ? THEN 1 ELSE 0 END) as active,
          COUNT(DISTINCT user_id) as unique_users
        FROM user_sessions`
      ).bind(opts.now),
      db.prepare(
        `SELECT COUNT(*) as total,
          COUNT(DISTINCT user_id) as unique_users,
          SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END) as today,
          SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END) as week
        FROM user_actions`
      ).bind(opts.oneDayAgo, opts.oneWeekAgo),
      db.prepare(
        `SELECT COUNT(*) as total,
          COUNT(DISTINCT user_id) as unique_users,
          COUNT(DISTINCT session_id) as unique_sessions,
          SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END) as today,
          SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END) as week
        FROM analytics_events`
      ).bind(opts.oneDayAgo, opts.oneWeekAgo),
      db.prepare(
        `SELECT COUNT(*) as total,
          SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) as active,
          SUM(usage_count) as total_usage
        FROM search_sources`
      ),
      db.prepare(
        `SELECT COUNT(*) as total,
          COUNT(DISTINCT user_id) as unique_users,
          SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END) as today,
          SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END) as week
        FROM user_search_history`
      ).bind(opts.oneDayAgo, opts.oneWeekAgo),
      db.prepare(
        `SELECT SUM(CASE WHEN action = 'login' THEN 1 ELSE 0 END) as success,
          SUM(CASE WHEN action = 'login_failed' THEN 1 ELSE 0 END) as failed
        FROM user_actions
        WHERE action IN ('login', 'login_failed') AND created_at > ?`
      ).bind(opts.oneDayAgo),
      db.prepare(
        `SELECT
          (SELECT COUNT(*) FROM community_posts WHERE status = 'active') as posts,
          (SELECT COUNT(*) FROM community_comments) as reviews,
          (SELECT COUNT(*) FROM community_reports WHERE status = 'pending') as pending_reports`
      ),
      db.prepare(
        `SELECT a.action, a.data, a.created_at, u.username
        FROM user_actions a
        LEFT JOIN users u ON a.user_id = u.id
        ORDER BY a.created_at DESC
        LIMIT 20`
      ),
      // 今日活跃用户：沿用原语义，按会话 last_activity 去重统计（不是行为日志）
      db.prepare(
        `SELECT COUNT(DISTINCT user_id) as count FROM user_sessions WHERE last_activity > ?`
      ).bind(opts.oneDayAgo),
    ]);

  return {
    userStats: (user.results?.[0] as DashboardUserStatsRow) || null,
    sessionStats: (session.results?.[0] as DashboardOverviewSnapshot['sessionStats']) || null,
    actionStats: (action.results?.[0] as DashboardOverviewSnapshot['actionStats']) || null,
    analyticsStats: (analytics.results?.[0] as DashboardOverviewSnapshot['analyticsStats']) || null,
    sourceStats: (source.results?.[0] as DashboardOverviewSnapshot['sourceStats']) || null,
    searchStats: (search.results?.[0] as DashboardOverviewSnapshot['searchStats']) || null,
    loginStats: (login.results?.[0] as DashboardOverviewSnapshot['loginStats']) || null,
    communityStats: (community.results?.[0] as DashboardOverviewSnapshot['communityStats']) || null,
    recentActions: (recent.results || []) as Row[],
    activeUsersToday: (activeToday.results?.[0] as { count: number } | undefined)?.count || 0,
  };
}

// ── 趋势 / 用户行为 ─────────────────────────────────────────────────

/** 用户注册按天趋势 */
export async function listUserRegistrationsByDay(db: D1Database, startTime: number): Promise<Row[]> {
  const rows = await db
    .prepare(
      `SELECT date(created_at / 1000, 'unixepoch') as date, COUNT(*) as count
      FROM users
      WHERE created_at > ?
      GROUP BY date
      ORDER BY date`
    )
    .bind(startTime)
    .all();
  return rows.results || [];
}

/** 登录按天趋势（总量 / 成功 / 失败） */
export async function listDailyLoginStats(db: D1Database, startTime: number): Promise<Row[]> {
  const rows = await db
    .prepare(
      `SELECT 
        date(created_at / 1000, 'unixepoch') as date,
        COUNT(*) as total,
        SUM(CASE WHEN action = 'login' THEN 1 ELSE 0 END) as success,
        SUM(CASE WHEN action = 'login_failed' THEN 1 ELSE 0 END) as failed
      FROM user_actions
      WHERE created_at > ? AND action IN ('login', 'login_failed')
      GROUP BY date
      ORDER BY date`
    )
    .bind(startTime)
    .all();
  return rows.results || [];
}

/** 搜索按天趋势 */
export async function listDailySearches(db: D1Database, startTime: number): Promise<Row[]> {
  const rows = await db
    .prepare(
      `SELECT date(created_at / 1000, 'unixepoch') as date, COUNT(*) as count
      FROM user_search_history
      WHERE created_at > ?
      GROUP BY date
      ORDER BY date`
    )
    .bind(startTime)
    .all();
  return rows.results || [];
}

/** 活跃用户按天趋势（去重用户数） */
export async function listDailyActiveUsers(db: D1Database, startTime: number): Promise<Row[]> {
  const rows = await db
    .prepare(
      `SELECT date(last_activity / 1000, 'unixepoch') as date, COUNT(DISTINCT user_id) as count
      FROM user_sessions
      WHERE last_activity > ?
      GROUP BY date
      ORDER BY date`
    )
    .bind(startTime)
    .all();
  return rows.results || [];
}

/** 用户行为类型分布（自某时刻起，无条数上限） */
export async function listUserActionTypes(
  db: D1Database,
  startTime: number
): Promise<Array<{ action: string; count: number }>> {
  const rows = await db
    .prepare(
      `SELECT action, COUNT(*) as count
      FROM user_actions
      WHERE created_at > ?
      GROUP BY action
      ORDER BY count DESC`
    )
    .bind(startTime)
    .all<{ action: string; count: number }>();
  return rows.results || [];
}

/** 最活跃用户 Top 20（自某时刻起） */
export async function listTopActiveUsers(db: D1Database, startTime: number): Promise<Row[]> {
  const rows = await db
    .prepare(
      `SELECT u.id, u.username, u.email, COUNT(a.id) as action_count
      FROM users u
      LEFT JOIN user_actions a ON u.id = a.user_id AND a.created_at > ?
      GROUP BY u.id
      ORDER BY action_count DESC
      LIMIT 20`
    )
    .bind(startTime)
    .all();
  return rows.results || [];
}

/** 用户行为按小时分布 */
export async function listHourlyActivity(db: D1Database, startTime: number): Promise<Row[]> {
  const rows = await db
    .prepare(
      `SELECT strftime('%H', datetime(created_at / 1000, 'unixepoch')) as hour, COUNT(*) as count
      FROM user_actions
      WHERE created_at > ?
      GROUP BY hour
      ORDER BY hour`
    )
    .bind(startTime)
    .all();
  return rows.results || [];
}

/** 用户行为按星期分布 */
export async function listWeeklyActivity(db: D1Database, startTime: number): Promise<Row[]> {
  const rows = await db
    .prepare(
      `SELECT strftime('%w', datetime(created_at / 1000, 'unixepoch')) as weekday, COUNT(*) as count
      FROM user_actions
      WHERE created_at > ?
      GROUP BY weekday
      ORDER BY weekday`
    )
    .bind(startTime)
    .all();
  return rows.results || [];
}
