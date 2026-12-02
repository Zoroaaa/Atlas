/**
 * 即将发售提醒的只读查询、收件人与去重标记。
 *
 * 约束：复用 follow.new_work 类型；同一用户同一作品同一提醒节点（T-7/T-3/T-1）
 * 只提醒一次，标记写入 follow_release_marks，避免每 30 分钟重复。
 */

export interface DueReleaseWork {
  watchKey: string;
  code: string;
  title: string;
  cover: string | null;
  releaseDate: string;
}

export interface ReleaseReminderRecipientRow {
  user_id: string;
  watch_key: string;
  name: string;
  in_app_enabled: number;
  email_enabled: number;
  email_verified: number;
  push_enabled: number;
}

/** 取窗口内即将发售的作品（按发售日升序，limit 限制单轮处理量） */
export async function listDueReleaseWorks(
  db: D1Database,
  fromDate: string,
  toDate: string,
  limit: number
): Promise<DueReleaseWork[]> {
  const rows = await db
    .prepare(
      `SELECT watch_key, code, title, cover, release_date
       FROM follow_upcoming
       WHERE release_date >= ? AND release_date <= ?
       ORDER BY release_date ASC
       LIMIT ?`
    )
    .bind(fromDate, toDate, limit)
    .all<{ watch_key: string; code: string; title: string; cover: string | null; release_date: string }>();

  return (rows.results || []).map((row) => ({
    watchKey: row.watch_key,
    code: row.code,
    title: row.title,
    cover: row.cover,
    releaseDate: row.release_date,
  }));
}

/** 同一作品 + 提醒节点在标记表中的唯一键 */
export function releaseWorkKey(watchKey: string, code: string): string {
  return `${watchKey}:${code}`;
}

/**
 * 查该作品在指定提醒节点的收件人。
 *
 * 同时排除已有标记与旧版单条通知（release_soon:code:daysLeft），
 * 使升级后的第一轮不会把刚提醒过的作品再合并发一次。
 */
export async function listReleaseReminderRecipients(
  db: D1Database,
  work: DueReleaseWork,
  daysLeft: number
): Promise<ReleaseReminderRecipientRow[]> {
  const workKey = releaseWorkKey(work.watchKey, work.code);
  const legacyDedupKey = `release_soon:${work.code}:${daysLeft}`;

  const rows = await db
    .prepare(
      `SELECT f.user_id, f.watch_key, w.name,
              COALESCE(p.in_app, 1) AS in_app_enabled,
              COALESCE(p.email, 0) AS email_enabled,
              COALESCE(u.email_verified, 0) AS email_verified,
              COALESCE(pp.enabled, 0) AS push_enabled
       FROM user_follows f
       JOIN actress_watch w ON w.key = f.watch_key
       JOIN users u ON u.id = f.user_id
       LEFT JOIN notification_preferences p
         ON p.user_id = f.user_id AND p.type = 'follow.new_work'
       LEFT JOIN notification_push_preferences pp
         ON pp.user_id = f.user_id AND pp.type = 'follow.new_work'
       LEFT JOIN follow_release_marks m
         ON m.user_id = f.user_id AND m.work_key = ? AND m.days_left = ?
       LEFT JOIN notifications n
         ON n.user_id = f.user_id AND n.dedup_key = ?
       WHERE f.watch_key = ? AND f.notify_in_app = 1
         AND m.user_id IS NULL AND n.user_id IS NULL`
    )
    .bind(workKey, daysLeft, legacyDedupKey, work.watchKey)
    .all<ReleaseReminderRecipientRow>();

  return rows.results || [];
}

/** 写入已提醒标记；调用方保证同一批 user/work/daysLeft 不重复 */
export async function insertReleaseReminderMarks(
  db: D1Database,
  marks: Array<{ userId: string; workKey: string; daysLeft: number }>,
  now: number
): Promise<void> {
  if (marks.length === 0) return;
  const statements = marks.map((mark) =>
    db
      .prepare(
        `INSERT OR IGNORE INTO follow_release_marks (user_id, work_key, days_left, notified_at)
         VALUES (?, ?, ?, ?)`
      )
      .bind(mark.userId, mark.workKey, mark.daysLeft, now)
  );

  for (let i = 0; i < statements.length; i += 50) {
    await db.batch(statements.slice(i, i + 50));
  }
}
