/**
 * 用户反馈数据访问层：提交、本人列表、管理员列表/统计/详情、处理与删除。
 *
 * 约束：本人查询必须带 user_id；管理员列表的状态/类型/优先级/关键词过滤只在这里拼 SQL。
 */
import { generateId } from '@/utils';

export interface FeedbackCreateInput {
  userId: string | null;
  contactEmail: string | null;
  type: string;
  title: string;
  content: string;
  pageUrl: string | null;
  userAgent: string | null;
  ipAddress: string | null;
  now: number;
}

export interface AdminFeedbackFilters {
  status?: string;
  type?: string;
  priority?: string;
  searchPattern?: string;
}

/** 提交反馈，返回生成的反馈 id */
export async function insertFeedback(db: D1Database, input: FeedbackCreateInput): Promise<string> {
  const id = generateId();
  await db
    .prepare(
      `INSERT INTO user_feedback (
        id, user_id, contact_email, type, title, content,
        page_url, user_agent, ip_address, status, priority,
        email_sent, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'normal', 0, ?, ?)`
    )
    .bind(
      id,
      input.userId,
      input.contactEmail,
      input.type,
      input.title,
      input.content,
      input.pageUrl,
      input.userAgent,
      input.ipAddress,
      input.now,
      input.now
    )
    .run();
  return id;
}

/** 本人反馈分页；status 为空时不过滤 */
export async function listMyFeedback(
  db: D1Database,
  userId: string,
  status: string | null,
  limit: number,
  offset: number
): Promise<{ items: Array<Record<string, unknown>>; total: number }> {
  const where = status ? 'WHERE user_id = ? AND status = ?' : 'WHERE user_id = ?';
  const params: string[] = status ? [userId, status] : [userId];

  const [items, countRow] = await Promise.all([
    db
      .prepare(
        `SELECT id, type, title, content, status, priority, admin_reply, email_sent, created_at, updated_at
         FROM user_feedback
         ${where}
         ORDER BY created_at DESC
         LIMIT ? OFFSET ?`
      )
      .bind(...params, limit, offset)
      .all<Record<string, unknown>>(),
    db
      .prepare(`SELECT COUNT(*) as total FROM user_feedback ${where}`)
      .bind(...params)
      .first<{ total: number }>(),
  ]);

  return { items: items.results || [], total: countRow?.total || 0 };
}

/** 本人反馈的最小状态信息，用于判断能否删除 */
export async function findOwnFeedbackStatus(
  db: D1Database,
  feedbackId: string,
  userId: string
): Promise<{ id: string; status: string } | null> {
  return db
    .prepare('SELECT id, status FROM user_feedback WHERE id = ? AND user_id = ?')
    .bind(feedbackId, userId)
    .first<{ id: string; status: string }>();
}

export async function deleteOwnFeedback(
  db: D1Database,
  feedbackId: string,
  userId: string
): Promise<void> {
  await db
    .prepare('DELETE FROM user_feedback WHERE id = ? AND user_id = ?')
    .bind(feedbackId, userId)
    .run();
}

function buildAdminFeedbackWhere(filters: AdminFeedbackFilters): { clause: string; params: (string | number)[] } {
  let clause = 'WHERE 1=1';
  const params: (string | number)[] = [];

  if (filters.status) {
    clause += ' AND f.status = ?';
    params.push(filters.status);
  }
  if (filters.type) {
    clause += ' AND f.type = ?';
    params.push(filters.type);
  }
  if (filters.priority) {
    clause += ' AND f.priority = ?';
    params.push(filters.priority);
  }
  if (filters.searchPattern) {
    clause += " AND (f.title LIKE ? ESCAPE '\\' OR f.content LIKE ? ESCAPE '\\')";
    params.push(filters.searchPattern, filters.searchPattern);
  }
  return { clause, params };
}

/** 管理员列表：按优先级（紧急在前）再按时间倒序 */
export async function listAdminFeedback(
  db: D1Database,
  filters: AdminFeedbackFilters,
  limit: number,
  offset: number
): Promise<{ items: Array<Record<string, unknown>>; total: number }> {
  const { clause, params } = buildAdminFeedbackWhere(filters);

  const [items, countRow] = await Promise.all([
    db
      .prepare(
        `SELECT f.*, u.username, u.email as user_email
         FROM user_feedback f
         LEFT JOIN users u ON f.user_id = u.id
         ${clause}
         ORDER BY
           CASE f.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
           f.created_at DESC
         LIMIT ? OFFSET ?`
      )
      .bind(...params, limit, offset)
      .all<Record<string, unknown>>(),
    db
      .prepare(`SELECT COUNT(*) as total FROM user_feedback f ${clause}`)
      .bind(...params)
      .first<{ total: number }>(),
  ]);

  return { items: items.results || [], total: countRow?.total || 0 };
}

/** 管理员统计：一次聚合覆盖状态/类型/优先级 */
export async function getFeedbackStats(db: D1Database): Promise<Record<string, unknown> | null> {
  return db
    .prepare(
      `SELECT
        COUNT(*) as total,
        SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) as pending,
        SUM(CASE WHEN status = 'processing' THEN 1 ELSE 0 END) as processing,
        SUM(CASE WHEN status = 'resolved' THEN 1 ELSE 0 END) as resolved,
        SUM(CASE WHEN status = 'closed' THEN 1 ELSE 0 END) as closed,
        SUM(CASE WHEN type = 'bug' THEN 1 ELSE 0 END) as bugs,
        SUM(CASE WHEN type = 'suggestion' THEN 1 ELSE 0 END) as suggestions,
        SUM(CASE WHEN priority = 'urgent' THEN 1 ELSE 0 END) as urgent,
        SUM(CASE WHEN priority = 'high' THEN 1 ELSE 0 END) as high_priority
      FROM user_feedback`
    )
    .first<Record<string, unknown>>();
}

/** 管理员详情：附带提交人与处理人用户名 */
export async function findAdminFeedbackDetail(
  db: D1Database,
  feedbackId: string
): Promise<Record<string, unknown> | null> {
  return db
    .prepare(
      `SELECT f.*, u.username, u.email as user_email,
              a.username as admin_username
       FROM user_feedback f
       LEFT JOIN users u ON f.user_id = u.id
       LEFT JOIN users a ON f.admin_user_id = a.id
       WHERE f.id = ?`
    )
    .bind(feedbackId)
    .first<Record<string, unknown>>();
}

/** 管理员删除前的最小信息 */
export async function findAdminFeedbackBrief(
  db: D1Database,
  feedbackId: string
): Promise<{ id: string; user_id: string | null; title: string; status: string } | null> {
  return db
    .prepare('SELECT id, user_id, title, status FROM user_feedback WHERE id = ?')
    .bind(feedbackId)
    .first<{ id: string; user_id: string | null; title: string; status: string }>();
}

export async function deleteFeedback(db: D1Database, feedbackId: string): Promise<void> {
  await db.prepare('DELETE FROM user_feedback WHERE id = ?').bind(feedbackId).run();
}

/** 反馈删除后清理指向它的站内通知，避免点击跳到不存在的记录 */
export async function deleteFeedbackNotifications(
  db: D1Database,
  userId: string,
  feedbackId: string
): Promise<void> {
  await db
    .prepare('DELETE FROM notifications WHERE user_id = ? AND dedup_key LIKE ?')
    .bind(userId, `feedback:${feedbackId}:%`)
    .run();
}

/** 处理反馈所需：反馈本体 + 提交人用户名与邮箱 */
export async function findFeedbackWithUser(
  db: D1Database,
  feedbackId: string
): Promise<Record<string, unknown> | null> {
  return db
    .prepare(
      `SELECT f.*, u.username, u.email as user_email
       FROM user_feedback f
       LEFT JOIN users u ON f.user_id = u.id
       WHERE f.id = ?`
    )
    .bind(feedbackId)
    .first<Record<string, unknown>>();
}

/** 管理员处理反馈：状态、优先级、处理人、回复、备注与解决时间 */
export async function updateFeedbackHandling(
  db: D1Database,
  opts: {
    feedbackId: string;
    status: string;
    priority: string | null;
    adminUserId: string;
    adminReply: string | null;
    adminNotes: string | null;
    resolvedAt: number | null;
    now: number;
  }
): Promise<void> {
  await db
    .prepare(
      `UPDATE user_feedback
       SET
         status = ?,
         priority = COALESCE(?, priority),
         admin_user_id = ?,
         admin_reply = COALESCE(?, admin_reply),
         admin_notes = COALESCE(?, admin_notes),
         resolved_at = CASE WHEN ? IN ('resolved', 'closed') THEN ? ELSE resolved_at END,
         updated_at = ?
       WHERE id = ?`
    )
    .bind(
      opts.status,
      opts.priority,
      opts.adminUserId,
      opts.adminReply,
      opts.adminNotes,
      opts.status,
      opts.resolvedAt,
      opts.now,
      opts.feedbackId
    )
    .run();
}

export async function markFeedbackEmailSent(db: D1Database, feedbackId: string): Promise<void> {
  await db.prepare('UPDATE user_feedback SET email_sent = 1 WHERE id = ?').bind(feedbackId).run();
}
