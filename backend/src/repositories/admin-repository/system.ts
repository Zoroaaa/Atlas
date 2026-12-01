/**
 * 管理后台系统观测仓储：系统统计行类型与错误监控 SQL。
 */
import type { Row, SqlValue } from './shared';

// ── 系统统计 ────────────────────────────────────────────────────────

/** 系统用户统计行（本周新增） */
export interface SystemUserStatsRow {
  total: number;
  active: number;
  verified: number;
  new_this_week: number;
}

/** 搜索源统计行 */
export interface SourceStatsRow {
  total: number;
  active: number;
  searchable: number;
  total_usage: number;
}

/** 搜索历史统计行 */
export interface SearchHistoryStatsRow {
  total: number;
  unique_users: number;
  unique_keywords: number;
}

/** 社区概要统计行（帖子 / 标签 / 评论 / 待处理举报） */
export interface CommunitySummaryStatsRow {
  posts: number;
  tags: number;
  reviews: number;
  pending_reports: number;
}

// ── 错误监控 ────────────────────────────────────────────────────────

/** 错误总体统计行 */
export interface SystemErrorStatsRow {
  total: number;
  frontend: number;
  backend: number;
  today: number;
  week: number;
  unique_fingerprints: number;
}

/** 错误总体统计 */
export async function getSystemErrorStats(
  db: D1Database,
  opts: { oneDayAgo: number; oneWeekAgo: number; startTime: number }
): Promise<SystemErrorStatsRow | null> {
  return db
    .prepare(
      `SELECT
        COUNT(*) as total,
        SUM(CASE WHEN source = 'frontend' THEN 1 ELSE 0 END) as frontend,
        SUM(CASE WHEN source = 'backend' THEN 1 ELSE 0 END) as backend,
        SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END) as today,
        SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END) as week,
        COUNT(DISTINCT fingerprint) as unique_fingerprints
      FROM system_errors
      WHERE created_at > ?`
    )
    .bind(opts.oneDayAgo, opts.oneWeekAgo, opts.startTime)
    .first<SystemErrorStatsRow>();
}

/** 错误按类型分布 Top 20 */
export async function listSystemErrorsByType(db: D1Database, startTime: number): Promise<Row[]> {
  const rows = await db
    .prepare(
      `SELECT error_type, COUNT(*) as count
      FROM system_errors
      WHERE created_at > ?
      GROUP BY error_type
      ORDER BY count DESC
      LIMIT 20`
    )
    .bind(startTime)
    .all();
  return rows.results || [];
}

/** 按指纹聚合的 Top 错误 */
export async function listTopSystemErrors(db: D1Database, startTime: number): Promise<Row[]> {
  const rows = await db
    .prepare(
      `SELECT
        fingerprint,
        MIN(message) as message,
        MIN(error_type) as error_type,
        MIN(source) as source,
        MIN(url) as url,
        COUNT(*) as count,
        MAX(created_at) as last_seen,
        MIN(created_at) as first_seen
      FROM system_errors
      WHERE created_at > ?
      GROUP BY fingerprint
      ORDER BY count DESC
      LIMIT 10`
    )
    .bind(startTime)
    .all();
  return rows.results || [];
}

/** 错误按天趋势 */
export async function listDailySystemErrors(db: D1Database, startTime: number): Promise<Row[]> {
  const rows = await db
    .prepare(
      `SELECT date(created_at / 1000, 'unixepoch') as date, COUNT(*) as count
      FROM system_errors
      WHERE created_at > ?
      GROUP BY date
      ORDER BY date`
    )
    .bind(startTime)
    .all();
  return rows.results || [];
}

/** 错误记录行 */
export interface SystemErrorRow {
  id: string;
  source: string;
  error_type: string;
  message: string;
  stack: string | null;
  url: string | null;
  line_number: number | null;
  column_number: number | null;
  user_id: string | null;
  session_id: string | null;
  ip_address: string | null;
  user_agent: string | null;
  fingerprint: string;
  /** D1 中为 INTEGER 毫秒时间戳 */
  created_at: number;
}

/** 错误列表过滤条件 */
function systemErrorFilter(opts: {
  source?: string;
  errorType?: string;
  fingerprint?: string;
  search?: string;
}): { clause: string; params: SqlValue[] } {
  const conditions: string[] = [];
  const params: SqlValue[] = [];

  // source 只接受 frontend/backend，非法值等价于不做来源过滤
  if (opts.source === 'frontend' || opts.source === 'backend') {
    conditions.push('source = ?');
    params.push(opts.source);
  }
  if (opts.errorType) {
    conditions.push('error_type = ?');
    params.push(opts.errorType);
  }
  if (opts.fingerprint) {
    conditions.push('fingerprint = ?');
    params.push(opts.fingerprint);
  }
  if (opts.search) {
    // 同时支持按 errorId 精确检索：用户反馈里只带编号，管理员直接粘贴即可定位
    conditions.push('(id LIKE ? OR message LIKE ? OR stack LIKE ? OR url LIKE ?)');
    const like = `%${opts.search}%`;
    params.push(like, like, like, like);
  }
  const clause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  return { clause, params };
}

/** 统计错误总数（按来源 / 类型 / 指纹 / 关键词过滤） */
export async function countSystemErrors(
  db: D1Database,
  opts: { source?: string; errorType?: string; fingerprint?: string; search?: string }
): Promise<number> {
  const { clause, params } = systemErrorFilter(opts);
  const row = await db
    .prepare(`SELECT COUNT(*) as count FROM system_errors ${clause}`)
    .bind(...params)
    .first<{ count: number }>();
  return row?.count || 0;
}

/** 分页查询错误列表（按创建时间倒序） */
export async function listSystemErrors(
  db: D1Database,
  opts: {
    source?: string;
    errorType?: string;
    fingerprint?: string;
    search?: string;
    limit: number;
    offset: number;
  }
): Promise<SystemErrorRow[]> {
  const { clause, params } = systemErrorFilter(opts);
  const rows = await db
    .prepare(
      `SELECT id, source, error_type, message, stack, url, line_number, column_number,
              user_id, session_id, ip_address, user_agent, fingerprint, created_at
       FROM system_errors ${clause}
       ORDER BY created_at DESC
       LIMIT ? OFFSET ?`
    )
    .bind(...params, opts.limit, opts.offset)
    .all<SystemErrorRow>();
  return rows.results || [];
}

/** 按 id 批量查询用户名（用于错误列表关联用户名）；ids 长度由调用方限制，此处不截断 */
export async function listUsernamesByIds(
  db: D1Database,
  ids: string[]
): Promise<Array<{ id: string; username: string }>> {
  const placeholders = ids.map(() => '?').join(',');
  const rows = await db
    .prepare(`SELECT id, username FROM users WHERE id IN (${placeholders})`)
    .bind(...ids)
    .all<{ id: string; username: string }>();
  return rows.results || [];
}

/** 按 id 查询错误记录 */
export async function findSystemErrorById(db: D1Database, errorId: string): Promise<SystemErrorRow | null> {
  return db.prepare('SELECT * FROM system_errors WHERE id = ?').bind(errorId).first<SystemErrorRow>();
}

/** 按 id 查询用户名 */
export async function findUsernameById(db: D1Database, userId: string): Promise<string | null> {
  const row = await db.prepare('SELECT username FROM users WHERE id = ?').bind(userId).first<{ username: string }>();
  return row?.username ?? null;
}

/** 查询同指纹的近期错误（排除自身，最多 20 条） */
export async function listRelatedSystemErrors(
  db: D1Database,
  opts: { fingerprint: string; excludeId: string }
): Promise<Row[]> {
  const rows = await db
    .prepare(
      `SELECT id, created_at, ip_address, user_agent FROM system_errors
       WHERE fingerprint = ? AND id != ?
       ORDER BY created_at DESC LIMIT 20`
    )
    .bind(opts.fingerprint, opts.excludeId)
    .all();
  return rows.results || [];
}

/** 按指纹批量删除错误记录，返回删除条数 */
export async function deleteSystemErrorsByFingerprint(db: D1Database, fingerprint: string): Promise<number> {
  const result = await db.prepare('DELETE FROM system_errors WHERE fingerprint = ?').bind(fingerprint).run();
  return result.meta?.changes || 0;
}

/** 按 id 删除错误记录 */
export async function deleteSystemErrorById(db: D1Database, errorId: string): Promise<void> {
  await db.prepare('DELETE FROM system_errors WHERE id = ?').bind(errorId).run();
}
