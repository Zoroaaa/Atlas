/**
 * 数据存储管理（data_records / data_record_sources / jav_detail_meta）数据访问层。
 *
 * 约束：列表筛选的 SQL 拼装集中在这里；标签统计用 JSON1 聚合，旧逗号格式仍需应用层兼容。
 */

export interface DataStorageTimeWindows {
  now: number;
  dayMs: number;
  weekMs: number;
  monthMs: number;
  trendStart: number;
}

export interface DataStorageOverview {
  byType: Array<{ type: string; cnt: number }>;
  detailCompleted: Array<{ completed: number; total: number }>;
  added: Array<{ today: number | null; week: number | null; month: number | null }>;
  hidden: Array<{ cnt: number }>;
  overTime: Array<{ d: string; cnt: number }>;
  topSources: Array<{ source_name: string; cnt: number }>;
}

/** 概览统计：类型分布、完成度、时间窗新增、30 天趋势（补零）、隐藏数、来源 Top10 */
export async function getDataStorageOverview(
  db: D1Database,
  w: DataStorageTimeWindows
): Promise<DataStorageOverview> {
  const results = (await db.batch([
    db.prepare(
      `SELECT record_type as type, COUNT(*) as cnt
       FROM data_records GROUP BY record_type ORDER BY cnt DESC`
    ),
    db.prepare(
      `SELECT
         SUM(CASE WHEN detail_completed = 1 THEN 1 ELSE 0 END) as completed,
         COUNT(*) as total
       FROM data_records`
    ),
    // 三个时间窗合并成一次范围扫描，避免对全表执行三次 COUNT
    db.prepare(
      `SELECT
         SUM(CASE WHEN first_seen_at > ? THEN 1 ELSE 0 END) AS today,
         SUM(CASE WHEN first_seen_at > ? THEN 1 ELSE 0 END) AS week,
         SUM(CASE WHEN first_seen_at > ? THEN 1 ELSE 0 END) AS month
       FROM data_records
       WHERE first_seen_at > ?`
    ).bind(w.now - w.dayMs, w.now - w.weekMs, w.now - w.monthMs, w.now - w.monthMs),
    db.prepare("SELECT COUNT(*) as cnt FROM data_records WHERE status = 'hidden'"),
    db.prepare(
      // 补零：没有新增记录的日期也要占一个点，否则 30 天会被压缩成「有数据的那几天」，
      // x 轴既不是等距时间轴，也看不出中间断了多久。
      `WITH RECURSIVE days(d) AS (
         SELECT date(?, 'unixepoch', '+8 hours')
         UNION ALL
         SELECT date(d, '+1 day') FROM days
         WHERE d < date(?, 'unixepoch', '+8 hours')
       )
       SELECT days.d AS d, COALESCE(cnt, 0) AS cnt
       FROM days
       LEFT JOIN (
         SELECT date(first_seen_at / 1000, 'unixepoch', '+8 hours') AS d, COUNT(*) AS cnt
         FROM data_records
         WHERE first_seen_at >= ?
         GROUP BY d
       ) t ON t.d = days.d
       ORDER BY days.d ASC`
    ).bind(Math.floor(w.trendStart / 1000), Math.floor(w.now / 1000), w.trendStart),
    db.prepare(
      `SELECT source_name, COUNT(*) as cnt
       FROM data_record_sources GROUP BY source_name ORDER BY cnt DESC LIMIT 10`
    ),
  ])) as unknown as [
    { results: DataStorageOverview['byType'] },
    { results: DataStorageOverview['detailCompleted'] },
    { results: DataStorageOverview['added'] },
    { results: DataStorageOverview['hidden'] },
    { results: DataStorageOverview['overTime'] },
    { results: DataStorageOverview['topSources'] },
  ];

  return {
    byType: results[0].results || [],
    detailCompleted: results[1].results || [],
    added: results[2].results || [],
    hidden: results[3].results || [],
    overTime: results[4].results || [],
    topSources: results[5].results || [],
  };
}

/** 标签频次：JSON 数组交给 JSON1 聚合；旧逗号格式单独取回由调用方拆分 */
export async function listTagFrequencies(
  db: D1Database
): Promise<{ jsonTags: Array<{ tag: string; cnt: number }>; legacyTags: Array<{ tags: string }> }> {
  const [jsonTagRows, legacyTagRows] = await Promise.all([
    db
      .prepare(
        `SELECT j.value AS tag, COUNT(*) AS cnt
         FROM data_records d,
              json_each(CASE WHEN json_valid(d.tags) AND json_type(d.tags) = 'array' THEN d.tags ELSE '[]' END) j
         WHERE d.tags IS NOT NULL AND d.tags != '[]' AND j.value != ''
         GROUP BY j.value ORDER BY cnt DESC LIMIT 30`
      )
      .all<{ tag: string; cnt: number }>(),
    db
      .prepare(
        `SELECT tags FROM data_records
         WHERE tags IS NOT NULL AND tags != '[]' AND NOT json_valid(tags)`
      )
      .all<{ tags: string }>(),
  ]);
  return { jsonTags: jsonTagRows.results || [], legacyTags: legacyTagRows.results || [] };
}

export interface DataRecordFilters {
  type?: string;
  status?: string;
  /** 已转义的 LIKE 模式（含 %） */
  searchPattern?: string;
  detail?: 'complete' | 'incomplete' | 'error';
  missingMask?: number;
  retry?: 'no' | 'yes';
}

function buildRecordWhere(filters: DataRecordFilters): { clause: string; params: (string | number)[] } {
  const where: string[] = [];
  const params: (string | number)[] = [];

  if (filters.type) {
    where.push('d.record_type = ?');
    params.push(filters.type);
  }
  if (filters.status) {
    where.push('d.status = ?');
    params.push(filters.status);
  }
  if (filters.searchPattern) {
    where.push("(d.title LIKE ? ESCAPE '\\' OR d.code LIKE ? ESCAPE '\\')");
    params.push(filters.searchPattern, filters.searchPattern);
  }
  if (filters.detail === 'complete') {
    where.push("d.detail_completed = 1 AND (d.record_type <> 'jav' OR COALESCE(m.missing_mask, 0) = 0)");
  } else if (filters.detail === 'incomplete') {
    where.push("(d.detail_completed = 0 OR (d.record_type = 'jav' AND COALESCE(m.missing_mask, 0) <> 0))");
  } else if (filters.detail === 'error') {
    where.push("d.record_type = 'jav' AND COALESCE(m.status, 'pending') = 'error'");
  }
  if (filters.missingMask) {
    where.push('(COALESCE(m.missing_mask, 0) & ?) <> 0');
    params.push(filters.missingMask);
  }
  // 重试状态筛选与缺字段筛选是 AND 关系，可组合成「缺磁力 + 不再重试」
  if (filters.retry === 'no') {
    where.push('COALESCE(m.retry_exhausted, 0) = 1');
  } else if (filters.retry === 'yes') {
    where.push(
      "d.record_type = 'jav' AND COALESCE(m.retry_exhausted, 0) = 0 AND (m.record_id IS NULL OR m.status <> 'complete')"
    );
  }

  return { clause: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

/** 记录分页；COUNT 与列表同批执行，避免多次 D1 往返 */
export async function listDataRecords(
  db: D1Database,
  filters: DataRecordFilters,
  page: number,
  pageSize: number
): Promise<{ rows: Array<Record<string, unknown>>; total: number }> {
  const { clause, params } = buildRecordWhere(filters);
  const fromClause = 'FROM data_records d LEFT JOIN jav_detail_meta m ON m.record_id = d.id';

  const results = (await db.batch([
    db.prepare(`SELECT COUNT(*) as total ${fromClause} ${clause}`).bind(...params),
    db
      .prepare(
        `SELECT d.*,
                m.status AS detail_status,
                m.missing_mask AS detail_missing_mask,
                m.attempts AS detail_attempts,
                m.transient_failures AS detail_transient_failures,
                m.next_retry_at AS detail_next_retry_at,
                m.retry_exhausted AS detail_retry_exhausted,
                m.last_error AS detail_last_error,
                m.fetched_at AS detail_fetched_at
         ${fromClause} ${clause}
         ORDER BY d.first_seen_at DESC LIMIT ? OFFSET ?`
      )
      .bind(...params, pageSize, (page - 1) * pageSize),
  ])) as unknown as [
    { results: Array<{ total: number }> },
    { results: Array<Record<string, unknown>> },
  ];

  return {
    total: results[0].results?.[0]?.total || 0,
    rows: results[1].results || [],
  };
}

export async function findDataRecordWithDetail(
  db: D1Database,
  id: string
): Promise<Record<string, unknown> | null> {
  return db
    .prepare(
      `SELECT d.*,
              m.status AS detail_status,
              m.missing_mask AS detail_missing_mask,
              m.attempts AS detail_attempts,
              m.transient_failures AS detail_transient_failures,
              m.next_retry_at AS detail_next_retry_at,
              m.retry_exhausted AS detail_retry_exhausted,
              m.last_error AS detail_last_error,
              m.fetched_at AS detail_fetched_at
       FROM data_records d
       LEFT JOIN jav_detail_meta m ON m.record_id = d.id
       WHERE d.id = ?`
    )
    .bind(id)
    .first<Record<string, unknown>>();
}

export async function listDataRecordSources(
  db: D1Database,
  recordId: string
): Promise<Array<Record<string, unknown>>> {
  const rows = await db
    .prepare('SELECT * FROM data_record_sources WHERE record_id = ? ORDER BY created_at ASC')
    .bind(recordId)
    .all<Record<string, unknown>>();
  return rows.results || [];
}

export async function dataRecordExists(db: D1Database, id: string): Promise<boolean> {
  const row = await db.prepare('SELECT id FROM data_records WHERE id = ?').bind(id).first();
  return Boolean(row);
}

export async function updateDataRecordStatus(
  db: D1Database,
  id: string,
  status: string,
  now: number
): Promise<void> {
  await db
    .prepare('UPDATE data_records SET status = ?, last_updated_at = ? WHERE id = ?')
    .bind(status, now, id)
    .run();
}

/** 读取记录类型，供补详情接口判断是否 JAV（非 JAV 直接拒绝） */
export async function findDataRecordType(
  db: D1Database,
  id: string
): Promise<{ id: string; record_type: string } | null> {
  return db
    .prepare('SELECT id, record_type FROM data_records WHERE id = ?')
    .bind(id)
    .first<{ id: string; record_type: string }>();
}

export async function deleteDataRecord(db: D1Database, id: string): Promise<void> {
  // 外键 ON DELETE CASCADE 自动清理 data_record_sources
  await db.prepare('DELETE FROM data_records WHERE id = ?').bind(id).run();
}

/** 清理全部隐藏记录，返回实际删除条数 */
export async function cleanupHiddenDataRecords(db: D1Database): Promise<number> {
  const result = await db.prepare("DELETE FROM data_records WHERE status = 'hidden'").run();
  return result.meta?.changes || 0;
}

/** 最近 20 条补详情失败记录；先在子查询里按索引收敛，再回表补记录字段 */
export async function listRecentDetailFailures(
  db: D1Database
): Promise<Array<Record<string, unknown>>> {
  const rows = await db
    .prepare(
      `SELECT d.id, d.code, d.title, m.status, m.last_error, m.next_retry_at,
              m.attempts, m.transient_failures, m.retry_exhausted, m.missing_mask
       FROM (
         SELECT record_id, status, last_error, next_retry_at, attempts,
                transient_failures, retry_exhausted, missing_mask, updated_at
         FROM jav_detail_meta
         WHERE last_error IS NOT NULL OR status IN ('partial', 'absent', 'error')
         ORDER BY updated_at DESC
         LIMIT 20
       ) m
       JOIN data_records d ON d.id = m.record_id
       WHERE d.record_type = 'jav'
       ORDER BY m.updated_at DESC`
    )
    .all<Record<string, unknown>>();
  return rows.results || [];
}
