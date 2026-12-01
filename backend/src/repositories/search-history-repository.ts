/**
 * 搜索历史数据访问层
 *
 * 收口 user_search_history 的写入/删除/增强更新、控制台管理查询与「建议/热门」统计，
 * 使 search / user 路由不再直接持有 SQL。
 */
import type { UserSearchHistory } from '@/types';
import { escapeLikePattern } from '@/utils/sql';

/** 新增一条搜索历史（results_count 初始为 0，命中结果后回填） */
export async function insertSearchHistory(
  db: D1Database,
  rec: {
    id: string;
    userId: string;
    query: string;
    source: string;
    keyword: string;
    createdAt: number;
  }
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO user_search_history (id, user_id, query, source, results_count, created_at, keyword)
       VALUES (?, ?, ?, ?, 0, ?, ?)`
    )
    .bind(rec.id, rec.userId, rec.query, rec.source, rec.createdAt, rec.keyword)
    .run();
}

/** 搜索失败时删除已写入的历史记录 */
export async function deleteSearchHistory(
  db: D1Database,
  id: string,
  userId: string
): Promise<void> {
  await db
    .prepare('DELETE FROM user_search_history WHERE id = ? AND user_id = ?')
    .bind(id, userId)
    .run();
}

/** 回填结果数量（通用模式直接使用） */
export async function updateSearchHistoryResultsCount(
  db: D1Database,
  id: string,
  userId: string,
  count: number
): Promise<void> {
  await db
    .prepare('UPDATE user_search_history SET results_count = ? WHERE id = ? AND user_id = ?')
    .bind(count, id, userId)
    .run();
}

/**
 * 应用「历史增强」字段（由 Provider 从结果形态提取），自动附带回填 results_count
 * @param fields 形如 ['title=?', 'cover=?']
 * @param values 与 fields 顺序对应的绑定值
 */
export async function enrichSearchHistory(
  db: D1Database,
  id: string,
  userId: string,
  fields: string[],
  values: (string | number)[],
  resultsCount: number
): Promise<void> {
  // fields 由调用方按固定白名单构造（形如 'title=?'），不得拼接用户输入
  const allFields = [...fields, 'results_count=?'];
  const allValues: (string | number)[] = [...values, resultsCount, id, userId];
  await db
    .prepare(`UPDATE user_search_history SET ${allFields.join(', ')} WHERE id = ? AND user_id = ?`)
    .bind(...allValues)
    .run();
}

/** 「建议」前缀统计；since 由调用方给定窗口（业务侧取近 30 天），source='all' 表示通用模式记录 */
export async function querySuggestionStats(
  db: D1Database,
  opts: { since: number; prefix: string; source: string; limit: number; compactPrefix?: string }
): Promise<{ keyword: string; count: number }[]> {
  // LIKE 无法命中普通索引，这里用「去掉横杠 + 转小写」的表达式索引做范围扫描。
  // 索引界只取 LIKE 里第一段字面量：遇到 % / _ 通配符就截断（用户输入本身可含通配符），
  // 通配符仍由 LIKE 判断，避免范围收窄导致漏结果。
  const literal = opts.prefix.split(/[%_]/)[0] ?? '';
  const keyPrefix = literal.toLowerCase().replace(/-/g, '');
  const rangeClause = keyPrefix
    ? `AND lower(replace(query, '-', '')) >= ? AND lower(replace(query, '-', '')) < ?`
    : '';
  // U+10FFFF 的 UTF-8 编码大于任何常规字符，任何以 keyPrefix 开头的字符串都落在区间内
  const rangeValues = keyPrefix
    ? [keyPrefix, keyPrefix + String.fromCodePoint(0x10ffff)]
    : [];

  // JAV 番号 WAAA-624 / WAAA624 等价：额外用「去掉横杠」的形式匹配一次；
  // 副作用是 GROUP BY query 仍按原始写法分组，两种写法会各自计数
  const compactClause = opts.compactPrefix ? ` OR replace(query, '-', '') LIKE ?` : '';
  const values: (string | number)[] = [
    opts.since,
    ...rangeValues,
    opts.source,
    opts.prefix,
    ...(opts.compactPrefix ? [opts.compactPrefix] : []),
    opts.limit,
  ];

  const rows = await db
    .prepare(
      `SELECT query as keyword, COUNT(*) as count
       FROM user_search_history
       WHERE created_at > ?
         ${rangeClause}
         AND source IN (?, 'all')
         AND (query LIKE ?${compactClause})
       GROUP BY query
       ORDER BY count DESC
       LIMIT ?`
    )
    .bind(...values)
    .all<{ keyword: string; count: number }>();
  return rows.results || [];
}

// ── 控制台管理 ─────────────────────────────────────────

/** 同步状态：历史数量 + 最近新增时间 */
export async function getSearchHistorySyncState(
  db: D1Database,
  userId: string
): Promise<{ count: number; updated_at: number }> {
  const row = await db
    .prepare(
      'SELECT COUNT(*) AS count, COALESCE(MAX(created_at), 0) AS updated_at FROM user_search_history WHERE user_id = ?'
    )
    .bind(userId)
    .first<{ count: number; updated_at: number }>();
  return row ?? { count: 0, updated_at: 0 };
}

/** 历史统计：总数 / 今日 / 去重关键词 / 活跃天数 + 热门关键词 */
export async function queryHistoryStats(
  db: D1Database,
  userId: string,
  todayStart: number,
  tzOffsetMinutes: number
): Promise<{
  total: number;
  todayCount: number;
  uniqueKeywords: number;
  activeDays: number;
  topKeywords: Array<{ keyword: string; count: number }>;
}> {
  const [summary, top] = await Promise.all([
    db
      .prepare(
        `SELECT COUNT(*) AS total,
                COALESCE(SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END), 0) AS today_count,
                COUNT(DISTINCT query) AS unique_keywords,
                COUNT(DISTINCT date(created_at / 1000 + ? * 60, 'unixepoch')) AS active_days
         FROM user_search_history WHERE user_id = ?`
      )
      .bind(todayStart, tzOffsetMinutes, userId)
      .first<{
        total: number;
        today_count: number;
        unique_keywords: number;
        active_days: number;
      }>(),
    db
      .prepare(
        `SELECT query AS keyword, COUNT(*) AS count FROM user_search_history
         WHERE user_id = ? AND TRIM(query) != ''
         GROUP BY query ORDER BY count DESC, MAX(created_at) DESC LIMIT 20`
      )
      .bind(userId)
      .all<{ keyword: string; count: number }>(),
  ]);

  return {
    total: summary?.total ?? 0,
    todayCount: summary?.today_count ?? 0,
    uniqueKeywords: summary?.unique_keywords ?? 0,
    activeDays: summary?.active_days ?? 0,
    topKeywords: top.results || [],
  };
}

/** 分页查询（可选关键词 / since）；COUNT 与列表同批执行，1 个 D1 往返 */
export async function listHistoryPaged(
  db: D1Database,
  userId: string,
  opts: { q: string; since: number; limit: number; offset: number }
): Promise<{ rows: UserSearchHistory[]; total: number }> {
  const conds = ['user_id = ?'];
  const args: unknown[] = [userId];
  if (opts.q) {
    conds.push("query LIKE ? ESCAPE '\\'");
    args.push(`%${escapeLikePattern(opts.q)}%`);
  }
  if (opts.since > 0) {
    conds.push('created_at >= ?');
    args.push(opts.since);
  }
  const where = conds.join(' AND ');

  // ORDER BY 只保留 created_at，完全命中 idx_history_user_created，避免临时 B 树
  const [countResult, rowsResult] = (await db.batch([
    db.prepare(`SELECT COUNT(*) AS total FROM user_search_history WHERE ${where}`).bind(...args),
    db
      .prepare(
        `SELECT * FROM user_search_history WHERE ${where}
         ORDER BY created_at DESC LIMIT ? OFFSET ?`
      )
      .bind(...args, opts.limit, opts.offset),
  ])) as unknown as [
    { results: Array<{ total: number }> },
    { results: UserSearchHistory[] },
  ];

  return {
    rows: rowsResult.results || [],
    total: countResult.results?.[0]?.total ?? 0,
  };
}

/** 最近若干条历史（不传 page 时的行为） */
export async function listRecentHistory(
  db: D1Database,
  userId: string,
  limit: number
): Promise<UserSearchHistory[]> {
  const rows = await db
    .prepare(
      'SELECT * FROM user_search_history WHERE user_id = ? ORDER BY created_at DESC LIMIT ?'
    )
    .bind(userId, limit)
    .all<UserSearchHistory>();
  return rows.results || [];
}

/** 按 id 查询历史（更新前校验归属） */
export async function findHistoryById(
  db: D1Database,
  id: string,
  userId: string
): Promise<{ id: string } | null> {
  return db
    .prepare('SELECT id FROM user_search_history WHERE id = ? AND user_id = ?')
    .bind(id, userId)
    .first<{ id: string }>();
}

/** 更新历史增强字段；fields 由调用方按固定列名白名单构造 */
export async function updateHistoryFields(
  db: D1Database,
  id: string,
  userId: string,
  fields: string[],
  values: Array<string | number | null>,
  now: number
): Promise<void> {
  const allFields = [...fields, 'updated_at = ?'];
  await db
    .prepare(
      `UPDATE user_search_history SET ${allFields.join(', ')} WHERE id = ? AND user_id = ?`
    )
    .bind(...values, now, id, userId)
    .run();
}

/** 清空该用户全部历史 */
export async function clearSearchHistory(db: D1Database, userId: string): Promise<void> {
  await db.prepare('DELETE FROM user_search_history WHERE user_id = ?').bind(userId).run();
}

/** 删除一条历史，返回受影响行数 */
export async function deleteHistoryById(
  db: D1Database,
  id: string,
  userId: string
): Promise<number> {
  const result = await db
    .prepare('DELETE FROM user_search_history WHERE id = ? AND user_id = ?')
    .bind(id, userId)
    .run();
  return result.meta.changes ?? 0;
}

/** 批量删除，返回受影响行数；WHERE 同时带 id 与 user_id */
export async function batchDeleteHistory(
  db: D1Database,
  userId: string,
  ids: string[]
): Promise<number> {
  if (ids.length === 0) return 0;
  const placeholders = ids.map(() => '?').join(',');
  const result = await db
    .prepare(`DELETE FROM user_search_history WHERE id IN (${placeholders}) AND user_id = ?`)
    .bind(...ids, userId)
    .run();
  return result.meta.changes ?? 0;
}

/** 搜索统计：总量、热门来源、最近搜索与本周/上周对比 */
export async function queryUserSearchStats(
  db: D1Database,
  userId: string,
  windows: { weekAgo: number; twoWeeksAgo: number }
): Promise<{
  total: number;
  topSources: Array<{ source: string; count: number }>;
  recent: Array<{ query: string; created_at: number }>;
  thisWeek: number;
  lastWeek: number;
}> {
  const [totalRow, topSources, recent, thisWeekRow, lastWeekRow] = await Promise.all([
    db
      .prepare('SELECT COUNT(*) as count FROM user_search_history WHERE user_id = ?')
      .bind(userId)
      .first<{ count: number }>(),
    db
      .prepare(
        `SELECT source, COUNT(*) as count
         FROM user_search_history
         WHERE user_id = ? AND source != ''
         GROUP BY source
         ORDER BY count DESC
         LIMIT 5`
      )
      .bind(userId)
      .all<{ source: string; count: number }>(),
    db
      .prepare(
        'SELECT query, created_at FROM user_search_history WHERE user_id = ? ORDER BY created_at DESC LIMIT 10'
      )
      .bind(userId)
      .all<{ query: string; created_at: number }>(),
    db
      .prepare(
        'SELECT COUNT(*) as count FROM user_search_history WHERE user_id = ? AND created_at >= ?'
      )
      .bind(userId, windows.weekAgo)
      .first<{ count: number }>(),
    db
      .prepare(
        'SELECT COUNT(*) as count FROM user_search_history WHERE user_id = ? AND created_at >= ? AND created_at < ?'
      )
      .bind(userId, windows.twoWeeksAgo, windows.weekAgo)
      .first<{ count: number }>(),
  ]);

  return {
    total: totalRow?.count || 0,
    topSources: topSources.results || [],
    recent: recent.results || [],
    thisWeek: thisWeekRow?.count || 0,
    lastWeek: lastWeekRow?.count || 0,
  };
}
