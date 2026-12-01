/**
 * 关键词 / 系列 / 制作商订阅的数据访问层。
 *
 * 约束：所有读写必须带 user_id；匹配基于 data_records 的 title/tags/publisher，
 * 时间窗口用 first_seen_at > last_checked_at，保证每条记录只触发一次提醒。
 */
import { escapeLikePattern } from '@/utils/sql';

export type ContentSubscriptionKind = 'keyword' | 'series' | 'publisher';

export interface ContentSubscriptionRow {
  id: string;
  user_id: string;
  kind: ContentSubscriptionKind;
  value: string;
  label: string;
  notify_in_app: number;
  created_at: number;
  last_checked_at: number;
}

export interface NewDataRecordRow {
  record_type: string;
  code: string | null;
  title: string;
  cover: string | null;
  first_seen_at: number;
}

/** 用户的订阅列表（按创建时间倒序） */
export async function listContentSubscriptions(
  db: D1Database,
  userId: string
): Promise<ContentSubscriptionRow[]> {
  const rows = await db
    .prepare(
      `SELECT id, user_id, kind, value, label, notify_in_app, created_at, last_checked_at
       FROM content_subscriptions WHERE user_id = ? ORDER BY created_at DESC`
    )
    .bind(userId)
    .all<ContentSubscriptionRow>();
  return rows.results || [];
}

/** 用户订阅数量，用于上限校验 */
export async function countContentSubscriptions(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) AS count FROM content_subscriptions WHERE user_id = ?')
    .bind(userId)
    .first<{ count: number }>();
  return row?.count ?? 0;
}

/** 同一用户同类型同值只允许一条 */
export async function findContentSubscription(
  db: D1Database,
  userId: string,
  kind: ContentSubscriptionKind,
  value: string
): Promise<ContentSubscriptionRow | null> {
  return db
    .prepare(
      `SELECT id, user_id, kind, value, label, notify_in_app, created_at, last_checked_at
       FROM content_subscriptions WHERE user_id = ? AND kind = ? AND value = ?`
    )
    .bind(userId, kind, value)
    .first<ContentSubscriptionRow>();
}

/** 新建订阅；last_checked_at 从当前时间起算，避免一订阅就推送历史全量 */
export async function insertContentSubscription(
  db: D1Database,
  input: { id: string; userId: string; kind: ContentSubscriptionKind; value: string; label: string; now: number }
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO content_subscriptions
         (id, user_id, kind, value, label, notify_in_app, created_at, last_checked_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?)`
    )
    .bind(input.id, input.userId, input.kind, input.value, input.label, input.now, input.now)
    .run();
}

/** 切换某条订阅的站内提醒 */
export async function updateContentSubscriptionNotify(
  db: D1Database,
  userId: string,
  id: string,
  notifyInApp: boolean
): Promise<void> {
  await db
    .prepare('UPDATE content_subscriptions SET notify_in_app = ? WHERE user_id = ? AND id = ?')
    .bind(notifyInApp ? 1 : 0, userId, id)
    .run();
}

/** 删除订阅；WHERE 带 user_id 防止越权 */
export async function deleteContentSubscription(
  db: D1Database,
  userId: string,
  id: string
): Promise<void> {
  await db
    .prepare('DELETE FROM content_subscriptions WHERE user_id = ? AND id = ?')
    .bind(userId, id)
    .run();
}

/** 到期订阅：上次检查早于 dueBefore 的，按最久未检查排序 */
export async function listDueContentSubscriptions(
  db: D1Database,
  dueBefore: number,
  limit: number
): Promise<ContentSubscriptionRow[]> {
  const rows = await db
    .prepare(
      `SELECT id, user_id, kind, value, label, notify_in_app, created_at, last_checked_at
       FROM content_subscriptions
       WHERE last_checked_at <= ?
       ORDER BY last_checked_at ASC
       LIMIT ?`
    )
    .bind(dueBefore, limit)
    .all<ContentSubscriptionRow>();
  return rows.results || [];
}

/** 推进检查时间；即使本轮没有命中也要推进，避免同一批订阅被反复扫描 */
export async function markContentSubscriptionChecked(
  db: D1Database,
  id: string,
  now: number
): Promise<void> {
  await db.prepare('UPDATE content_subscriptions SET last_checked_at = ? WHERE id = ?').bind(now, id).run();
}

/**
 * 在本地库里查找订阅窗口内的新记录。
 * keyword/series 命中标题、标签或番号；publisher 只命中发行商字段。
 */
export async function matchNewDataRecords(
  db: D1Database,
  opts: { kind: ContentSubscriptionKind; value: string; since: number; limit: number }
): Promise<NewDataRecordRow[]> {
  const pattern = `%${escapeLikePattern(opts.value)}%`;
  const where =
    opts.kind === 'publisher'
      ? `publisher LIKE ? ESCAPE '\\'`
      : `(title LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\' OR code LIKE ? ESCAPE '\\')`;
  // 绑定顺序必须与 SQL 一致：first_seen_at 在 LIKE 条件之前，LIMIT 在最后
  const bindings: unknown[] = opts.kind === 'publisher'
    ? [opts.since, pattern, opts.limit]
    : [opts.since, pattern, pattern, pattern, opts.limit];

  const rows = await db
    .prepare(
      `SELECT record_type, code, title, cover, first_seen_at
       FROM data_records
       WHERE status = 'active' AND first_seen_at > ? AND ${where}
       ORDER BY first_seen_at DESC
       LIMIT ?`
    )
    .bind(...bindings)
    .all<NewDataRecordRow>();
  return rows.results || [];
}
