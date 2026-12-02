/**
 * Web Push 订阅与推送偏好的数据访问层。
 *
 * 约束：所有查询必须带 user_id；endpoint 全局唯一，同一浏览器重复订阅只更新凭据。
 */

export interface PushSubscriptionRow {
  id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  user_agent: string | null;
  created_at: number;
  last_used_at: number | null;
  fail_count: number;
}

export interface PushSubscriptionInput {
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent: string | null;
  now: number;
}

/** 某用户当前的推送订阅数量；用于「每用户最多 N 台设备」限制 */
export async function countPushSubscriptions(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) AS count FROM push_subscriptions WHERE user_id = ?')
    .bind(userId)
    .first<{ count: number }>();
  return row?.count ?? 0;
}

/** 按 endpoint 查订阅；用于判断是新增设备还是更新已有凭据 */
export async function findPushSubscriptionByEndpoint(
  db: D1Database,
  endpoint: string
): Promise<PushSubscriptionRow | null> {
  return db
    .prepare('SELECT * FROM push_subscriptions WHERE endpoint = ?')
    .bind(endpoint)
    .first<PushSubscriptionRow>();
}

/** 新增或更新订阅：endpoint 冲突时覆盖凭据并清空失败计数 */
export async function upsertPushSubscription(db: D1Database, input: PushSubscriptionInput): Promise<void> {
  await db
    .prepare(
      `INSERT INTO push_subscriptions
         (id, user_id, endpoint, p256dh, auth, user_agent, created_at, last_used_at, fail_count)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 0)
       ON CONFLICT(endpoint) DO UPDATE SET
         user_id = excluded.user_id,
         p256dh = excluded.p256dh,
         auth = excluded.auth,
         user_agent = excluded.user_agent,
         fail_count = 0`
    )
    .bind(
      crypto.randomUUID(),
      input.userId,
      input.endpoint,
      input.p256dh,
      input.auth,
      input.userAgent,
      input.now
    )
    .run();
}

/** 删除某用户全部推送订阅（退订当前浏览器之外的所有设备时也用这个） */
export async function deletePushSubscriptionsByUser(db: D1Database, userId: string): Promise<void> {
  await db.prepare('DELETE FROM push_subscriptions WHERE user_id = ?').bind(userId).run();
}

/** 删除失效端点（410/404）；只按 endpoint 删除，避免误删其他用户的同 id */
export async function deletePushSubscriptionByEndpoint(db: D1Database, endpoint: string): Promise<void> {
  await db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').bind(endpoint).run();
}

/** 只删除当前用户的指定设备，避免关闭一台电脑时清掉其他设备 */
export async function deletePushSubscriptionByUserEndpoint(
  db: D1Database,
  userId: string,
  endpoint: string
): Promise<void> {
  await db
    .prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?')
    .bind(userId, endpoint)
    .run();
}

/** 推送成功：记录最近使用时间并清零失败计数 */
export async function markPushSubscriptionSuccess(
  db: D1Database,
  endpoint: string,
  now: number
): Promise<void> {
  await db
    .prepare('UPDATE push_subscriptions SET last_used_at = ?, fail_count = 0 WHERE endpoint = ?')
    .bind(now, endpoint)
    .run();
}

/** 推送失败：累计连续失败次数，便于管理员排查长期失效的设备 */
export async function markPushSubscriptionFailure(db: D1Database, endpoint: string): Promise<void> {
  await db
    .prepare('UPDATE push_subscriptions SET fail_count = fail_count + 1 WHERE endpoint = ?')
    .bind(endpoint)
    .run();
}

/** 某用户某类型的推送偏好；无记录 = 关闭 */
export async function isPushEnabled(db: D1Database, userId: string, type: string): Promise<boolean> {
  const row = await db
    .prepare('SELECT enabled FROM notification_push_preferences WHERE user_id = ? AND type = ?')
    .bind(userId, type)
    .first<{ enabled: number }>();
  return row?.enabled === 1;
}

/** 写入推送偏好 */
export async function setPushPreference(
  db: D1Database,
  userId: string,
  type: string,
  enabled: boolean,
  now: number
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO notification_push_preferences (user_id, type, enabled, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, type) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`
    )
    .bind(userId, type, enabled ? 1 : 0, now)
    .run();
}

/** 某用户的全部推送偏好，供设置页展示 */
export async function listPushPreferences(
  db: D1Database,
  userId: string
): Promise<Array<{ type: string; enabled: number }>> {
  const rows = await db
    .prepare('SELECT type, enabled FROM notification_push_preferences WHERE user_id = ?')
    .bind(userId)
    .all<{ type: string; enabled: number }>();
  return rows.results || [];
}

/**
 * 关注新作扇出：一次查出该关注对象下开启了推送的订阅。
 *
 * 同时尊重两处开关：user_follows.notify_in_app（关注对象静音）与
 * notification_push_preferences（推送类型开关，默认关闭）。
 */
export async function listFollowPushTargets(
  db: D1Database,
  watchKey: string,
  type: string,
  limit: number
): Promise<PushSubscriptionRow[]> {
  const rows = await db
    .prepare(
      `SELECT s.*
       FROM push_subscriptions s
       JOIN notification_push_preferences p
         ON p.user_id = s.user_id AND p.type = ?
       JOIN user_follows f
         ON f.user_id = s.user_id AND f.watch_key = ?
       WHERE p.enabled = 1 AND f.notify_in_app = 1
       ORDER BY s.created_at ASC
       LIMIT ?`
    )
    .bind(type, watchKey, limit)
    .all<PushSubscriptionRow>();
  return rows.results || [];
}
