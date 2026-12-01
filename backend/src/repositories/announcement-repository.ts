/**
 * 网站公告的数据访问层：公开列表、后台分页、增删改。
 *
 * 约束：公开列表只返回当前生效（is_active 且时间窗内）的公告；
 * 删除公告时必须同时清理该公告尚未发送的邮件队列，避免继续投递。
 */

export interface ActiveAnnouncement {
  id: string;
  title: string;
  content: string;
  type: string;
  is_pinned: number;
  created_at: number;
}

/** 公开接口：当前生效公告，置顶优先，最多 10 条 */
export async function listPublicAnnouncements(
  db: D1Database,
  now: number
): Promise<ActiveAnnouncement[]> {
  const rows = await db
    .prepare(
      `SELECT id, title, content, type, is_pinned, created_at
       FROM site_announcements
       WHERE is_active = 1
         AND (start_time IS NULL OR start_time <= ?)
         AND (end_time IS NULL OR end_time >= ?)
       ORDER BY is_pinned DESC, created_at DESC
       LIMIT 10`
    )
    .bind(now, now)
    .all<ActiveAnnouncement>();
  return rows.results || [];
}

/** 后台分页：含已失效公告，带发布管理员用户名 */
export async function listAnnouncementsForAdmin(
  db: D1Database,
  limit: number,
  offset: number
): Promise<{ items: unknown[]; total: number }> {
  const [countRow, rows] = await Promise.all([
    db.prepare('SELECT COUNT(*) as total FROM site_announcements').first<{ total: number }>(),
    db
      .prepare(
        `SELECT a.*, u.username as admin_username
         FROM site_announcements a
         LEFT JOIN users u ON a.admin_user_id = u.id
         ORDER BY a.created_at DESC
         LIMIT ? OFFSET ?`
      )
      .bind(limit, offset)
      .all(),
  ]);
  return { items: rows.results || [], total: countRow?.total || 0 };
}

/** 公告是否存在 */
export async function announcementExists(db: D1Database, id: string): Promise<boolean> {
  const row = await db.prepare('SELECT id FROM site_announcements WHERE id = ?').bind(id).first();
  return !!row;
}

/** 新建公告 */
export async function insertAnnouncement(
  db: D1Database,
  params: {
    id: string;
    title: string;
    content: string;
    type: string;
    isPinned: number;
    isActive: number;
    startTime: number | string | null;
    endTime: number | string | null;
    adminUserId: string;
    now: number;
  }
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO site_announcements (
        id, title, content, type, is_pinned, is_active,
        start_time, end_time, admin_user_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      params.id,
      params.title,
      params.content,
      params.type,
      params.isPinned,
      params.isActive,
      params.startTime,
      params.endTime,
      params.adminUserId,
      params.now,
      params.now
    )
    .run();
}

/** 编辑公告：未传字段（null）保持原值 */
export async function updateAnnouncement(
  db: D1Database,
  id: string,
  params: {
    title: string | null;
    content: string | null;
    type: string | null;
    isPinned: number | null;
    isActive: number | null;
    startTime: number | string | null;
    endTime: number | string | null;
    now: number;
  }
): Promise<void> {
  await db
    .prepare(
      `UPDATE site_announcements SET
        title = COALESCE(?, title),
        content = COALESCE(?, content),
        type = COALESCE(?, type),
        is_pinned = COALESCE(?, is_pinned),
        is_active = COALESCE(?, is_active),
        start_time = COALESCE(?, start_time),
        end_time = COALESCE(?, end_time),
        updated_at = ?
      WHERE id = ?`
    )
    .bind(
      params.title,
      params.content,
      params.type,
      params.isPinned,
      params.isActive,
      params.startTime,
      params.endTime,
      params.now,
      id
    )
    .run();
}

/** 删除公告：先清理该公告尚未发送的邮件，避免删除后仍继续投递 */
export async function deleteAnnouncement(db: D1Database, id: string): Promise<void> {
  await db.batch([
    db
      .prepare("DELETE FROM email_queue WHERE status = 'pending' AND dedup_key = ?")
      .bind(`announcement:${id}`),
    db.prepare('DELETE FROM site_announcements WHERE id = ?').bind(id),
  ]);
}
