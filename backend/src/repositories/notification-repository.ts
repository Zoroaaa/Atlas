/**
 * 通知收件箱与公告已读状态的数据访问层。
 *
 * 约束：所有查询必须带 user_id；公告已读状态以 user_announcement_reads 为准，
 * 公告本身不提供全局删除，用户删除只写 dismissed_at。
 */

export interface NotificationRow {
  id: string;
  type: string;
  title: string;
  body: string;
  payload: string;
  created_at: number;
  read_at: number | null;
}

export interface AnnouncementRow {
  id: string;
  title: string;
  content: string;
  type: string;
  created_at: number;
  read_at: number | null;
}

/** 当前有效公告 + 当前用户的已读状态；unreadOnly 时只返回未读 */
export async function listActiveAnnouncements(
  db: D1Database,
  userId: string,
  unreadOnly: boolean
): Promise<AnnouncementRow[]> {
  const now = Date.now();
  const rows = await db
    .prepare(
      `SELECT a.id, a.title, a.content, a.type, a.created_at, r.read_at
       FROM site_announcements a
       LEFT JOIN user_announcement_reads r
         ON r.announcement_id = a.id AND r.user_id = ?
       WHERE a.is_active = 1
         AND (a.start_time IS NULL OR a.start_time <= ?)
         AND (a.end_time IS NULL OR a.end_time >= ?)
         AND r.dismissed_at IS NULL
         ${unreadOnly ? 'AND r.read_at IS NULL' : ''}
       ORDER BY a.created_at DESC`
    )
    .bind(userId, now, now)
    .all<AnnouncementRow>();
  return rows.results || [];
}

/** 收件箱 where 片段：类型过滤在 SQL 侧完成，避免前端只过滤当前页造成分页错乱 */
function inboxWhere(unreadOnly: boolean, types?: string[]): string {
  const clauses = ['user_id = ?'];
  if (unreadOnly) clauses.push('read_at IS NULL');
  if (types && types.length > 0) clauses.push(`type IN (${types.map(() => '?').join(',')})`);
  return clauses.join(' AND ');
}

/** 收件箱通知分页查询；通知与公告在服务端合并，因此这里一直取到 offset+pageSize */
export async function listInboxNotifications(
  db: D1Database,
  userId: string,
  unreadOnly: boolean,
  limit: number,
  types?: string[]
): Promise<NotificationRow[]> {
  const rows = await db
    .prepare(
      `SELECT id, type, title, body, payload, created_at, read_at FROM notifications
       WHERE ${inboxWhere(unreadOnly, types)} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET 0`
    )
    .bind(userId, ...(types ?? []), limit)
    .all<NotificationRow>();
  return rows.results || [];
}

/** 收件箱通知总数（与 listInboxNotifications 保持同一 where 条件） */
export async function countInboxNotifications(
  db: D1Database,
  userId: string,
  unreadOnly: boolean,
  types?: string[]
): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS count FROM notifications WHERE ${inboxWhere(unreadOnly, types)}`)
    .bind(userId, ...(types ?? []))
    .first<{ count: number }>();
  return row?.count ?? 0;
}

/** 按 id 批量把通知标记为已读；id 数量由调用方限制（最多 100） */
export async function markNotificationsRead(
  db: D1Database,
  userId: string,
  ids: string[],
  now: number
): Promise<void> {
  if (ids.length === 0) return;
  const placeholders = ids.map(() => '?').join(',');
  await db
    .prepare(
      `UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL AND id IN (${placeholders})`
    )
    .bind(now, userId, ...ids)
    .run();
}

/** 按 id 批量把公告标记为已读；已读时间不覆盖较早值 */
export async function markAnnouncementsRead(
  db: D1Database,
  userId: string,
  ids: string[],
  now: number
): Promise<void> {
  if (ids.length === 0) return;
  await db.batch(
    ids.map((id) =>
      db
        .prepare(
          `INSERT INTO user_announcement_reads (user_id, announcement_id, read_at, dismissed_at)
           SELECT ?, a.id, ?, NULL FROM site_announcements a WHERE a.id = ?
           ON CONFLICT(user_id, announcement_id)
           DO UPDATE SET read_at = COALESCE(user_announcement_reads.read_at, excluded.read_at)`
        )
        .bind(userId, now, id)
    )
  );
}

/** 全部通知标记为已读 */
export async function markAllNotificationsRead(
  db: D1Database,
  userId: string,
  now: number
): Promise<void> {
  await db
    .prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL')
    .bind(now, userId)
    .run();
}

/** 全部已读：把当前有效公告也写入已读，保留既有删除状态 */
export async function markAllActiveAnnouncementsRead(
  db: D1Database,
  userId: string,
  now: number
): Promise<void> {
  await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO user_announcement_reads (user_id, announcement_id, read_at, dismissed_at)
         SELECT ?, a.id, ?, NULL
         FROM site_announcements a
         WHERE a.is_active = 1
           AND (a.start_time IS NULL OR a.start_time <= ?)
           AND (a.end_time IS NULL OR a.end_time >= ?)`
      )
      .bind(userId, now, now, now),
    db
      .prepare(
        'UPDATE user_announcement_reads SET read_at = ? WHERE user_id = ? AND read_at IS NULL AND dismissed_at IS NULL'
      )
      .bind(now, userId),
  ]);
}

/** 清除该用户全部已读通知 */
export async function deleteReadNotifications(db: D1Database, userId: string): Promise<void> {
  await db
    .prepare('DELETE FROM notifications WHERE user_id = ? AND read_at IS NOT NULL')
    .bind(userId)
    .run();
}

/** 删除一条通知；WHERE 带 user_id，避免删到他人记录 */
export async function deleteNotificationById(
  db: D1Database,
  userId: string,
  id: string
): Promise<void> {
  await db.prepare('DELETE FROM notifications WHERE user_id = ? AND id = ?').bind(userId, id).run();
}

/** 用户删除公告：只记录 dismissed_at，不改公告本身 */
export async function dismissAnnouncement(
  db: D1Database,
  userId: string,
  announcementId: string,
  now: number
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO user_announcement_reads (user_id, announcement_id, read_at, dismissed_at)
       SELECT ?, a.id, ?, ? FROM site_announcements a WHERE a.id = ?
       ON CONFLICT(user_id, announcement_id)
       DO UPDATE SET
         read_at = COALESCE(user_announcement_reads.read_at, excluded.read_at),
         dismissed_at = excluded.dismissed_at`
    )
    .bind(userId, now, now, announcementId)
    .run();
}
