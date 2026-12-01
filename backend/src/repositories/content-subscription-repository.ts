/**
 * 关键词订阅的数据访问层（本地库自由文本提醒）。
 *
 * 约束：
 * - 只处理 kind='keyword'；系列/制作商等实体订阅统一走 user_follows，
 *   避免同一类需求存在两套并行逻辑。0011 的 CHECK 仍保留三个值以兼容已建表，
 *   但这里所有查询都限定 kind='keyword'，历史其它类型的行不会被读取或处理。
 * - 匹配基于 data_records 的 title/tags/code，时间窗口用 first_seen_at > last_checked_at。
 */
import { escapeLikePattern } from '@/utils/sql';

export type ContentSubscriptionKind = 'keyword';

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
       FROM content_subscriptions WHERE user_id = ? AND kind = 'keyword' ORDER BY created_at DESC`
    )
    .bind(userId)
    .all<ContentSubscriptionRow>();
  return rows.results || [];
}

/** 用户订阅数量，用于上限校验 */
export async function countContentSubscriptions(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare("SELECT COUNT(*) AS count FROM content_subscriptions WHERE user_id = ? AND kind = 'keyword'")
    .bind(userId)
    .first<{ count: number }>();
  return row?.count ?? 0;
}

/** 同一用户同类型同值只允许一条 */
export async function findContentSubscription(
  db: D1Database,
  userId: string,
  value: string
): Promise<ContentSubscriptionRow | null> {
  return db
    .prepare(
      `SELECT id, user_id, kind, value, label, notify_in_app, created_at, last_checked_at
       FROM content_subscriptions WHERE user_id = ? AND kind = 'keyword' AND value = ?`
    )
    .bind(userId, value)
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
       WHERE kind = 'keyword' AND last_checked_at <= ?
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
 * 在本地库里查找订阅窗口内的新作品。
 * 只匹配作品记录（排除 actress 等实体记录），避免关键词命中人名时提醒「新内容」。
 */
export async function matchNewDataRecords(
  db: D1Database,
  opts: { value: string; since: number; limit: number }
): Promise<NewDataRecordRow[]> {
  const pattern = `%${escapeLikePattern(opts.value)}%`;

  const rows = await db
    .prepare(
      `SELECT record_type, code, title, cover, first_seen_at
       FROM data_records
       WHERE status = 'active'
         AND record_type IN ('jav', 'anime', 'movie', 'manga', 'novel')
         AND first_seen_at > ?
         AND (title LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\' OR code LIKE ? ESCAPE '\\')
       ORDER BY first_seen_at DESC
       LIMIT ?`
    )
    .bind(opts.since, pattern, pattern, pattern, opts.limit)
    .all<NewDataRecordRow>();
  return rows.results || [];
}
