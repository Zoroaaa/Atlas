/**
 * JavDB 同步执行日志仓储：只负责 javdb_sync_log 的写入与分页查询。
 *
 * 约束：detail 为 JSON 字符串，写入前由调用方序列化；列表接口不返回 detail，
 * 避免一页数据把整份通道明细都带出来。
 */
export type JavdbSyncJob = 'ranking' | 'top250' | 'upcoming';
export type JavdbSyncStatus = 'success' | 'partial' | 'failed' | 'skipped';

export interface JavdbSyncLogInput {
  job: JavdbSyncJob;
  status: JavdbSyncStatus;
  startedAt: number;
  finishedAt: number;
  items: number;
  message?: string;
  detail?: unknown;
}

export interface JavdbSyncLogRow {
  id: number;
  job: string;
  status: string;
  started_at: number;
  finished_at: number | null;
  duration_ms: number | null;
  items: number;
  message: string | null;
}

export interface JavdbSyncLogDetail extends JavdbSyncLogRow {
  detail: string | null;
}

/** 写入一条执行日志；失败只抛给调用方记录，不影响抓取结果 */
export async function insertJavdbSyncLog(db: D1Database, input: JavdbSyncLogInput): Promise<void> {
  await db
    .prepare(
      `INSERT INTO javdb_sync_log (job, status, started_at, finished_at, duration_ms, items, message, detail)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      input.job,
      input.status,
      input.startedAt,
      input.finishedAt,
      Math.max(0, input.finishedAt - input.startedAt),
      input.items,
      input.message ?? null,
      input.detail === undefined ? null : JSON.stringify(input.detail)
    )
    .run();
}

export interface JavdbSyncLogQuery {
  page: number;
  pageSize: number;
  job?: string;
  status?: string;
}

/** 分页查询日志列表，按时间倒序 */
export async function listJavdbSyncLogs(
  db: D1Database,
  query: JavdbSyncLogQuery
): Promise<{ items: JavdbSyncLogRow[]; total: number }> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (query.job) {
    where.push('job = ?');
    params.push(query.job);
  }
  if (query.status) {
    where.push('status = ?');
    params.push(query.status);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const offset = (query.page - 1) * query.pageSize;

  const [rows, countRow] = await Promise.all([
    db
      .prepare(
        `SELECT id, job, status, started_at, finished_at, duration_ms, items, message
         FROM javdb_sync_log ${whereSql}
         ORDER BY started_at DESC, id DESC
         LIMIT ? OFFSET ?`
      )
      .bind(...params, query.pageSize, offset)
      .all<JavdbSyncLogRow>(),
    db
      .prepare(`SELECT COUNT(1) AS total FROM javdb_sync_log ${whereSql}`)
      .bind(...params)
      .first<{ total: number }>(),
  ]);

  return { items: rows.results ?? [], total: countRow?.total ?? 0 };
}

/** 单条详情，含通道明细 */
export async function getJavdbSyncLog(
  db: D1Database,
  id: number
): Promise<JavdbSyncLogDetail | null> {
  const row = await db
    .prepare(
      `SELECT id, job, status, started_at, finished_at, duration_ms, items, message, detail
       FROM javdb_sync_log WHERE id = ?`
    )
    .bind(id)
    .first<JavdbSyncLogDetail>();
  return row ?? null;
}
