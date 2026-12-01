/**
 * 搜索源健康探测结果缓存（source_status_cache）数据访问层。
 *
 * 约束：同一「源 + 关键词哈希」只保留最新一条；缓存只用于展示最近状态，
 * 探测接口本身不得读缓存，否则用户点按钮看不到新结果。
 */
import type { SourceStatusCache } from '@/types';
import { generateId } from '@/utils';

export interface SourceStatusCacheInput {
  sourceId: string;
  keyword: string;
  keywordHash: string;
  status: string;
  available: boolean;
  responseTime: number;
  note: string | null;
  httpStatus: number | null;
  probeUrl: string;
  homepageHttpStatus: number | null;
  /** 相对当前时间的缓存有效期 */
  ttlMs: number;
}

/** 用最新探测结果覆盖同一源+关键词的缓存行 */
export async function replaceSourceStatusCache(
  db: D1Database,
  input: SourceStatusCacheInput
): Promise<void> {
  const now = Date.now();
  await db.batch([
    db
      .prepare('DELETE FROM source_status_cache WHERE source_id = ? AND keyword_hash = ?')
      .bind(input.sourceId, input.keywordHash),
    db
      .prepare(
        `INSERT INTO source_status_cache
          (id, source_id, keyword, keyword_hash, status, available, content_match,
           response_time, quality_score, match_details, page_info, check_error,
           expires_at, created_at, last_accessed, access_count)
        VALUES (?, ?, ?, ?, ?, ?, 0, ?, 0, ?, ?, ?, ?, ?, ?, 0)`
      )
      .bind(
        generateId(),
        input.sourceId,
        input.keyword,
        input.keywordHash,
        input.status,
        input.available ? 1 : 0,
        input.responseTime,
        JSON.stringify({ note: input.note }),
        JSON.stringify({
          httpStatus: input.httpStatus,
          probeUrl: input.probeUrl,
          homepageHttpStatus: input.homepageHttpStatus,
        }),
        // 可用时清空错误列，避免上一轮的失败原因残留
        input.available ? null : input.note,
        now + input.ttlMs,
        now,
        now
      ),
  ]);
}

/** 按时间窗读取某个源的探测历史，最新在前 */
export async function listSourceStatusHistory(
  db: D1Database,
  sourceId: string,
  since: number,
  limit: number
): Promise<SourceStatusCache[]> {
  const rows = await db
    .prepare(
      `SELECT * FROM source_status_cache
       WHERE source_id = ? AND created_at > ?
       ORDER BY created_at DESC LIMIT ?`
    )
    .bind(sourceId, since, limit)
    .all<SourceStatusCache>();
  return rows.results || [];
}
