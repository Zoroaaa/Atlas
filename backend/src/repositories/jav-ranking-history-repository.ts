/**
 * JAV 番号历史排名只读查询：按 code 取最近 N 次榜单条目，用于详情页排名趋势。
 *
 * 约束：只读；命中 idx_jav_ranking_entries_code，limit 由路由限制，禁止全表扫描。
 */

export interface JavRankingHistoryRow {
  listType: string;
  section: string;
  year: number | null;
  snapshotAt: number;
  rank: number;
}

/** 取某番号最近若干次上榜记录（按快照时间倒序） */
export async function listCodeRankingHistory(
  db: D1Database,
  code: string,
  limit: number
): Promise<JavRankingHistoryRow[]> {
  const rows = await db
    .prepare(
      `SELECT list_type, section, year, snapshot_at, rank
       FROM jav_ranking_entries
       WHERE code = ?
       ORDER BY snapshot_at DESC
       LIMIT ?`
    )
    .bind(code, limit)
    .all<{
      list_type: string;
      section: string;
      year: number | null;
      snapshot_at: number;
      rank: number;
    }>();

  return (rows.results || []).map((row) => ({
    listType: row.list_type,
    section: row.section,
    year: row.year,
    snapshotAt: row.snapshot_at,
    rank: row.rank,
  }));
}
