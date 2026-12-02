/**
 * 统一通知服务
 *
 * 所有功能只调用 emitNotification：写站内收件箱、入邮件队列、发 Web Push，由用户偏好决定。
 * 站内 (user_id, dedup_key) 唯一、邮件 (user_id, dedup_key) 唯一，重复调用是安全的（幂等）。
 */
import { generateId, maskEmail } from '@/utils';

import { NOTIFICATION } from '@/constants';
import type { Env } from '@/types';
import { isPushEnabled, listPushPreferences, setPushPreference } from '@/repositories/push-repository';
import { sendPushToUser } from '@/services/push-service';

export type NotificationType = typeof NOTIFICATION.TYPES[number];

export interface NotificationInput {
  userId: string;
  type: NotificationType;
  title: string;
  body?: string;
  payload?: Record<string, unknown>;
  dedupKey: string;
  /**
   * 强制指定渠道；不传时按用户偏好。
   * 反馈回复的富文本邮件由反馈模块单独发送，这里必须显式关闭邮件渠道，避免重复发信。
   */
  channels?: { inApp?: boolean; email?: boolean; push?: boolean };
  /**
   * 传了 env 才尝试 Web Push：推送需要 VAPID 密钥，且未配置时静默跳过。
   * 推送是 best-effort，失败不影响站内/邮件落库。
   */
  env?: Env;
}

export interface NotificationPreference {
  type: NotificationType;
  inApp: boolean;
  email: boolean;
  /** 浏览器推送；默认关闭，且全站未配置 VAPID 时前端隐藏 */
  push: boolean;
}

export interface EmailInfo {
  /** 脱敏后的邮箱，如 a***@example.com */
  address: string;
  verified: boolean;
}

/** 类型守卫：字符串是否为已注册的通知类型。 */
export function isNotificationType(value: unknown): value is NotificationType {
  return typeof value === 'string' && (NOTIFICATION.TYPES as readonly string[]).includes(value);
}

export { maskEmail };

export interface EmitResult {
  inApp: boolean;
  email: boolean;
}

/**
 * 发出一条通知：
 * - 站内：偏好未关闭（默认开）就写入收件箱
 * - 邮件：偏好开启（默认关）且邮箱已验证，就写入邮件队列，由定时任务合并发送
 */
export async function emitNotification(db: D1Database, input: NotificationInput): Promise<EmitResult> {
  const pref = await db
    .prepare('SELECT in_app, email FROM notification_preferences WHERE user_id = ? AND type = ?')
    .bind(input.userId, input.type)
    .first<{ in_app: number; email: number }>();
  const wantsInApp = input.channels?.inApp ?? (pref ? pref.in_app === 1 : true);
  const wantsEmail = input.channels?.email ?? (pref ? pref.email === 1 : false);

  const result: EmitResult = { inApp: false, email: false };
  const now = Date.now();
  const payload = JSON.stringify(input.payload ?? {});

  if (wantsInApp) {
    const r = await db
      .prepare(
        `INSERT OR IGNORE INTO notifications (id, user_id, type, title, body, payload, dedup_key, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(generateId(), input.userId, input.type, input.title, input.body ?? '', payload, input.dedupKey, now)
      .run();
    result.inApp = (r.meta?.changes ?? 0) > 0;
  }

  if (wantsEmail) {
    const user = await db
      .prepare('SELECT email, email_verified FROM users WHERE id = ?')
      .bind(input.userId)
      .first<{ email: string | null; email_verified: number }>();
    if (user?.email && user.email_verified === 1) {
      const r = await db
        .prepare(
          `INSERT OR IGNORE INTO email_queue (id, user_id, type, title, body, payload, dedup_key, status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
        )
        .bind(generateId(), input.userId, input.type, input.title, input.body ?? '', payload, input.dedupKey, now)
        .run();
      result.email = (r.meta?.changes ?? 0) > 0;
    }
  }

  // 推送：显式 channels.push 优先，否则读用户推送偏好（默认关闭）；未配置 VAPID 时整体跳过
  if (input.env) {
    const wantsPush = input.channels?.push ?? (await isPushEnabled(db, input.userId, input.type));
    if (wantsPush) {
      await sendPushToUser(db, input.env, input.userId, {
        title: input.title,
        body: input.body ?? '',
        url: pushUrlFor(input.type, input.payload),
        tag: input.dedupKey,
      }).catch((err) => console.error('Emit push notification error:', err));
    }
  }

  return result;
}

/** 推送点击落地页；与前端 notificationTargetPath 保持同一套路径规则 */
function pushUrlFor(type: NotificationType, payload?: Record<string, unknown>): string {
  if (type.startsWith('community.') && typeof payload?.postId === 'string') {
    return `/community/post/${encodeURIComponent(payload.postId)}`;
  }
  if (type === 'feedback.reply') return '/dashboard/feedback';
  if (type === 'follow.new_work' && typeof payload?.key === 'string') {
    return `/dashboard/follow-feed?entity=${encodeURIComponent(payload.key)}`;
  }
  if (type === 'content.subscription') return '/dashboard/notifications';
  return '/dashboard/notifications';
}

/** 某类型是否开启站内通知（无记录 = 默认开启） */
export async function isNotificationInAppEnabled(
  db: D1Database,
  userId: string,
  type: string
): Promise<boolean> {
  const row = await db
    .prepare('SELECT in_app FROM notification_preferences WHERE user_id = ? AND type = ?')
    .bind(userId, type)
    .first<{ in_app: number }>();
  return !row || row.in_app !== 0;
}

/** 有效时间窗内的公告未读数（删除的公告、关闭站内开关均不计入） */
export async function getUnreadAnnouncementCount(db: D1Database, userId: string): Promise<number> {
  if (!(await isNotificationInAppEnabled(db, userId, 'site.announcement'))) return 0;
  const now = Date.now();
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS count
       FROM site_announcements a
       LEFT JOIN user_announcement_reads r
         ON r.announcement_id = a.id AND r.user_id = ?
       WHERE a.is_active = 1
         AND (a.start_time IS NULL OR a.start_time <= ?)
         AND (a.end_time IS NULL OR a.end_time >= ?)
         AND r.read_at IS NULL
         AND r.dismissed_at IS NULL`
    )
    .bind(userId, now, now)
    .first<{ count: number }>();
  return row?.count ?? 0;
}

/** 站内未读数 = 收件箱未读 + 仍在生效的公告未读。 */
export async function getUnreadCount(db: D1Database, userId: string): Promise<number> {
  const [notificationRow, announcementUnread] = await Promise.all([
    db
      .prepare('SELECT COUNT(*) AS count FROM notifications WHERE user_id = ? AND read_at IS NULL')
      .bind(userId)
      .first<{ count: number }>(),
    getUnreadAnnouncementCount(db, userId),
  ]);
  return (notificationRow?.count ?? 0) + announcementUnread;
}

/**
 * 公告发布时只给“已开启公告邮件”的用户入队，避免向全体用户扇出。
 * 收件箱仍走读时合并，不写 notifications。
 */
export async function enqueueAnnouncementEmail(
  db: D1Database,
  opts: { announcementId: string; title: string; body: string; level: string; createdAt: number }
): Promise<number> {
  const users = await db
    .prepare(
      `SELECT u.id
       FROM users u
       JOIN notification_preferences p ON p.user_id = u.id
       WHERE p.type = 'site.announcement' AND p.email = 1
         AND u.email IS NOT NULL AND u.email_verified = 1`
    )
    .all<{ id: string }>();

  const rows = users.results || [];
  if (rows.length === 0) return 0;

  const payload = JSON.stringify({ announcementId: opts.announcementId, level: opts.level });
  const statements = rows.map((row) =>
    db
      .prepare(
        `INSERT OR IGNORE INTO email_queue (id, user_id, type, title, body, payload, dedup_key, status, created_at)
         VALUES (?, ?, 'site.announcement', ?, ?, ?, ?, 'pending', ?)`
      )
      .bind(
        generateId(),
        row.id,
        opts.title,
        opts.body,
        payload,
        `announcement:${opts.announcementId}`,
        opts.createdAt
      )
  );

  for (let i = 0; i < statements.length; i += 50) {
    await db.batch(statements.slice(i, i + 50));
  }
  return statements.length;
}

/** 用户事后开启公告邮件时，补发近期仍在生效的公告（dedup 保证不重复轰炸） */
export async function backfillRecentAnnouncementEmails(
  db: D1Database,
  userId: string,
  now = Date.now()
): Promise<number> {
  const pref = await db
    .prepare(
      `SELECT u.email_verified, p.email
       FROM users u
       LEFT JOIN notification_preferences p
         ON p.user_id = u.id AND p.type = 'site.announcement'
       WHERE u.id = ?`
    )
    .bind(userId)
    .first<{ email_verified: number; email: number | null }>();

  if (!pref || pref.email_verified !== 1 || pref.email !== 1) return 0;

  const cutoff = now - NOTIFICATION.ANNOUNCEMENT_BACKFILL_DAYS * 24 * 60 * 60 * 1000;
  const announcements = await db
    .prepare(
      `SELECT id, title, content, type, created_at
       FROM site_announcements
       WHERE is_active = 1
         AND (start_time IS NULL OR start_time <= ?)
         AND (end_time IS NULL OR end_time >= ?)
         AND created_at >= ?
       ORDER BY created_at DESC
       LIMIT ?`
    )
    .bind(now, now, cutoff, NOTIFICATION.ANNOUNCEMENT_BACKFILL_LIMIT)
    .all<{ id: string; title: string; content: string; type: string; created_at: number }>();

  const rows = announcements.results || [];
  let queued = 0;

  for (const item of rows) {
    const r = await db
      .prepare(
        `INSERT INTO email_queue (id, user_id, type, title, body, payload, dedup_key, status, created_at)
         VALUES (?, ?, 'site.announcement', ?, ?, ?, ?, 'pending', ?)
         ON CONFLICT(user_id, dedup_key) DO UPDATE SET
           status = 'pending',
           title = excluded.title,
           body = excluded.body,
           payload = excluded.payload,
           created_at = excluded.created_at
         WHERE email_queue.status IN ('skipped', 'failed')`
      )
      .bind(
        generateId(),
        userId,
        item.title,
        item.content,
        JSON.stringify({ announcementId: item.id, level: item.type }),
        `announcement:${item.id}`,
        item.created_at
      )
      .run();
    queued += r.meta?.changes ?? 0;
  }

  return queued;
}

/** 每种类型的偏好（未设置的用默认：站内开、邮件关） */
export async function getPreferences(db: D1Database, userId: string): Promise<NotificationPreference[]> {
  const [rows, pushRows] = await Promise.all([
    db
      .prepare('SELECT type, in_app, email FROM notification_preferences WHERE user_id = ?')
      .bind(userId)
      .all<{ type: string; in_app: number; email: number }>(),
    listPushPreferences(db, userId),
  ]);
  const byType = new Map((rows.results || []).map((r) => [r.type, r]));
  const pushByType = new Map(pushRows.map((r) => [r.type, r.enabled === 1]));

  return NOTIFICATION.TYPES.map((type) => {
    const row = byType.get(type);
    return {
      type,
      inApp: row ? row.in_app === 1 : true,
      email: row ? row.email === 1 : false,
      push: pushByType.get(type) ?? false,
    };
  });
}

/** 增量更新单类型偏好：未传的字段沿用当前值。 */
export async function setPreference(
  db: D1Database,
  userId: string,
  type: NotificationType,
  patch: { inApp?: boolean; email?: boolean; push?: boolean }
): Promise<void> {
  const current = (await getPreferences(db, userId)).find((p) => p.type === type)!;

  if (patch.inApp !== undefined || patch.email !== undefined) {
    const inApp = patch.inApp ?? current.inApp;
    const email = patch.email ?? current.email;
    await db
      .prepare(
        `INSERT INTO notification_preferences (user_id, type, in_app, email, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id, type) DO UPDATE SET in_app = excluded.in_app, email = excluded.email, updated_at = excluded.updated_at`
      )
      .bind(userId, type, inApp ? 1 : 0, email ? 1 : 0, Date.now())
      .run();
  }

  if (patch.push !== undefined) {
    await setPushPreference(db, userId, type, patch.push, Date.now());
  }
}

/** 返回脱敏邮箱与验证状态，供设置页展示。 */
export async function getEmailInfo(db: D1Database, userId: string): Promise<EmailInfo> {
  const user = await db
    .prepare('SELECT email, email_verified FROM users WHERE id = ?')
    .bind(userId)
    .first<{ email: string | null; email_verified: number }>();
  return {
    address: user?.email ? maskEmail(user.email) : '',
    verified: user?.email_verified === 1,
  };
}

export type DigestFrequency = 'instant' | 'daily' | 'weekly';

export interface NotificationSettings {
  emailHideDetails: boolean;
  /** 本地静默起始小时（0-23）；与 quietHoursEnd 相同表示不启用 */
  quietHoursStart: number | null;
  quietHoursEnd: number | null;
  /** 用户时区相对 UTC 的分钟偏移（东八区 480） */
  utcOffsetMinutes: number;
  digestFrequency: DigestFrequency;
}

const isDigestFrequency = (value: unknown): value is DigestFrequency =>
  value === 'instant' || value === 'daily' || value === 'weekly';

/** 读取通知设置；未设置时按默认值返回。 */
export async function getSettings(db: D1Database, userId: string): Promise<NotificationSettings> {
  const row = await db
    .prepare(
      `SELECT email_hide_details, quiet_hours_start, quiet_hours_end, utc_offset_minutes, digest_frequency
       FROM notification_settings WHERE user_id = ?`
    )
    .bind(userId)
    .first<{
      email_hide_details: number;
      quiet_hours_start: number | null;
      quiet_hours_end: number | null;
      utc_offset_minutes: number;
      digest_frequency: string;
    }>();
  return {
    emailHideDetails: row?.email_hide_details === 1,
    quietHoursStart: row?.quiet_hours_start ?? null,
    quietHoursEnd: row?.quiet_hours_end ?? null,
    utcOffsetMinutes: row?.utc_offset_minutes ?? 0,
    digestFrequency: isDigestFrequency(row?.digest_frequency) ? row!.digest_frequency : 'instant',
  };
}

/** 增量更新通知设置，未传字段沿用当前值。 */
export async function setSettings(
  db: D1Database,
  userId: string,
  patch: Partial<NotificationSettings>
): Promise<void> {
  const current = await getSettings(db, userId);
  const hide = patch.emailHideDetails ?? current.emailHideDetails;
  const quietStart = patch.quietHoursStart !== undefined ? patch.quietHoursStart : current.quietHoursStart;
  const quietEnd = patch.quietHoursEnd !== undefined ? patch.quietHoursEnd : current.quietHoursEnd;
  const offset = patch.utcOffsetMinutes ?? current.utcOffsetMinutes;
  const frequency = patch.digestFrequency ?? current.digestFrequency;
  await db
    .prepare(
      `INSERT INTO notification_settings
         (user_id, email_hide_details, quiet_hours_start, quiet_hours_end, utc_offset_minutes, digest_frequency, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         email_hide_details = excluded.email_hide_details,
         quiet_hours_start = excluded.quiet_hours_start,
         quiet_hours_end = excluded.quiet_hours_end,
         utc_offset_minutes = excluded.utc_offset_minutes,
         digest_frequency = excluded.digest_frequency,
         updated_at = excluded.updated_at`
    )
    .bind(
      userId,
      hide ? 1 : 0,
      quietStart ?? null,
      quietEnd ?? null,
      offset,
      frequency,
      Date.now()
    )
    .run();
}

/** 关闭该用户所有类型的邮件通知，并放弃队列里还没发的邮件（退订） */
export async function disableAllEmail(db: D1Database, userId: string): Promise<void> {
  const now = Date.now();
  await db.batch([
    ...NOTIFICATION.TYPES.map((type) =>
      db
        .prepare(
          `INSERT INTO notification_preferences (user_id, type, in_app, email, updated_at)
           VALUES (?, ?, 1, 0, ?)
           ON CONFLICT(user_id, type) DO UPDATE SET email = 0, updated_at = excluded.updated_at`
        )
        .bind(userId, type, now)
    ),
    db
      .prepare("UPDATE email_queue SET status = 'skipped' WHERE user_id = ? AND status = 'pending'")
      .bind(userId),
  ]);
}
