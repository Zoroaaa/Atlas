/**
 * 用户行为日志（user_actions）数据访问层。
 *
 * 约束：所有查询必须带 user_id；统计接口把多次扫描合并为一次聚合，避免 N 次 D1 往返。
 */

/** 分页查询用户行为日志；action 为空时不过滤 */
export async function listUserActionsPaged(
  db: D1Database,
  userId: string,
  opts: { action: string | null; limit: number; offset: number }
): Promise<{ rows: Record<string, unknown>[]; total: number }> {
  const where = opts.action ? 'WHERE user_id = ? AND action = ?' : 'WHERE user_id = ?';
  const args: (string | number)[] = opts.action ? [userId, opts.action] : [userId];

  const [rows, countRow] = await Promise.all([
    db
      .prepare(
        `SELECT id, action, data, ip_address, user_agent, created_at
         FROM user_actions
         ${where}
         ORDER BY created_at DESC
         LIMIT ? OFFSET ?`
      )
      .bind(...args, opts.limit, opts.offset)
      .all<Record<string, unknown>>(),
    db
      .prepare(`SELECT COUNT(*) as total FROM user_actions ${where}`)
      .bind(...args)
      .first<{ total: number }>(),
  ]);

  return { rows: rows.results || [], total: countRow?.total || 0 };
}

/** 行为统计：一次聚合覆盖今天/本周/本月/登录/搜索/收藏，再按 action 分组 */
export async function queryActivityStats(
  db: D1Database,
  userId: string,
  windows: {
    oneDayAgo: number;
    oneWeekAgo: number;
    oneMonthAgo: number;
    lastWeekStart: number;
  }
): Promise<{
  summary: {
    total: number;
    today: number;
    week: number;
    month: number;
    logins_month: number;
    logins_week: number;
    logins_last_week: number;
    failed_month: number;
    searches_month: number;
    favorites_month: number;
  } | null;
  actionsByType: Array<{ action: string; count: number }>;
}> {
  const [summaryResult, actionsByType] = (await db.batch([
    db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           COALESCE(SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END), 0) AS today,
           COALESCE(SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END), 0) AS week,
           COALESCE(SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END), 0) AS month,
           COALESCE(SUM(CASE WHEN action = 'login' AND created_at > ? THEN 1 ELSE 0 END), 0) AS logins_month,
           COALESCE(SUM(CASE WHEN action = 'login' AND created_at > ? THEN 1 ELSE 0 END), 0) AS logins_week,
           COALESCE(SUM(CASE WHEN action = 'login' AND created_at > ? AND created_at <= ? THEN 1 ELSE 0 END), 0) AS logins_last_week,
           COALESCE(SUM(CASE WHEN action = 'login_failed' AND created_at > ? THEN 1 ELSE 0 END), 0) AS failed_month,
           COALESCE(SUM(CASE WHEN action = 'search' AND created_at > ? THEN 1 ELSE 0 END), 0) AS searches_month,
           COALESCE(SUM(CASE WHEN action IN ('add_favorite', 'remove_favorite') AND created_at > ? THEN 1 ELSE 0 END), 0) AS favorites_month
         FROM user_actions
         WHERE user_id = ?`
      )
      .bind(
        windows.oneDayAgo,
        windows.oneWeekAgo,
        windows.oneMonthAgo,
        windows.oneMonthAgo,
        windows.oneWeekAgo,
        windows.lastWeekStart,
        windows.oneWeekAgo,
        windows.oneMonthAgo,
        windows.oneMonthAgo,
        windows.oneMonthAgo,
        userId
      ),
    db
      .prepare(
        `SELECT action, COUNT(*) as count
         FROM user_actions
         WHERE user_id = ?
         GROUP BY action
         ORDER BY count DESC`
      )
      .bind(userId),
  ])) as unknown as [
    {
      results: Array<{
        total: number;
        today: number;
        week: number;
        month: number;
        logins_month: number;
        logins_week: number;
        logins_last_week: number;
        failed_month: number;
        searches_month: number;
        favorites_month: number;
      }>;
    },
    { results: Array<{ action: string; count: number }> },
  ];

  return {
    summary: summaryResult.results?.[0] ?? null,
    actionsByType: actionsByType.results || [],
  };
}
