/**
 * 系统错误（system_errors）数据访问层：匿名上报限流计数与错误落库。
 *
 * 约束：上报端点允许匿名，限流按 IP 统计，不得依赖 user_id。
 */
import { generateId } from '@/utils';

/** 同一 IP 在时间窗内的上报条数，用于错误上报限流 */
export async function countRecentErrorsByIp(
  db: D1Database,
  ip: string,
  since: number
): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) AS cnt FROM system_errors WHERE ip_address = ? AND created_at > ?')
    .bind(ip, since)
    .first<{ cnt: number }>();
  return row?.cnt ?? 0;
}

export interface SystemErrorInput {
  source: string;
  errorType: string;
  message: string;
  stack: string | null;
  url: string | null;
  lineNumber: number | null;
  columnNumber: number | null;
  userId: string | null;
  sessionId: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  context: string;
  fingerprint: string;
  createdAt: number;
}

/** 写入一条错误记录，返回生成的错误编号供前端反馈时引用 */
export async function insertSystemError(
  db: D1Database,
  input: SystemErrorInput
): Promise<string> {
  const id = generateId();
  await db
    .prepare(
      `INSERT INTO system_errors
        (id, source, error_type, message, stack, url, line_number, column_number,
         user_id, session_id, ip_address, user_agent, context, fingerprint, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      id,
      input.source,
      input.errorType,
      input.message,
      input.stack,
      input.url,
      input.lineNumber,
      input.columnNumber,
      input.userId,
      input.sessionId,
      input.ipAddress,
      input.userAgent,
      input.context,
      input.fingerprint,
      input.createdAt
    )
    .run();
  return id;
}
