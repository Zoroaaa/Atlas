/**
 * 通知路由：站内收件箱、公告合并、已读状态与通知偏好。
 *
 * 约束：全部接口要求登录；公告与站内通知在服务端合并后再分页，避免前端二次排序。
 */
import { Hono } from 'hono';
import { Env } from '@/types';
import { success, error } from '@/utils';
import { authMiddleware } from '@/middleware/auth';
import { NOTIFICATION, PUSH } from '@/constants';
import {
  getEmailInfo,
  getPreferences,
  getSettings,
  getUnreadCount,
  isNotificationInAppEnabled,
  isNotificationType,
  setPreference,
  setSettings,
  backfillRecentAnnouncementEmails,
} from '@/services/notification-service';
import {
  appUrls,
  buildTestEmail,
  createUnsubscribeToken,
  pickLang,
  sendEmail,
  unsubscribeHeaders,
} from '@/services/email-notification';
import { checkRateLimitD1 } from '@/utils/rate-limit';
import { EMAIL } from '@/constants';
import {
  countInboxNotifications,
  deleteNotificationById,
  deleteReadNotifications,
  dismissAnnouncement,
  listActiveAnnouncements,
  listInboxNotifications,
  markAllActiveAnnouncementsRead,
  markAllNotificationsRead,
  markAnnouncementsRead,
  markNotificationsRead,
} from '@/repositories/notification-repository';
import { findUserEmailInfo } from '@/repositories/user-repository';
import {
  countPushSubscriptions,
  deletePushSubscriptionByUserEndpoint,
  deletePushSubscriptionsByUser,
  findPushSubscriptionByEndpoint,
  upsertPushSubscription,
} from '@/repositories/push-repository';
import { getPushPublicConfig, isPushConfigured } from '@/services/push-service';

export const notificationRoutes = new Hono<{ Bindings: Env }>();

notificationRoutes.use('*', authMiddleware);

/** 收件箱类型筛选：category → 通知类型集合；site 只返回公告（公告不落在 notifications 表） */
const INBOX_CATEGORY_TYPES: Record<string, string[]> = {
  follow: ['follow.new_work'],
  community: ['community.like', 'community.comment', 'community.favorite', 'community.report_resolved'],
  feedback: ['feedback.reply'],
  content: ['content.subscription'],
};

function parsePayload(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

// 收件箱（服务端分页，可只看未读）
notificationRoutes.get('/', async (c) => {
  const user = c.get('user');

  try {
    const page = Math.max(1, parseInt(c.req.query('page') || '1', 10) || 1);
    const pageSize = Math.min(
      NOTIFICATION.MAX_PAGE_SIZE,
      Math.max(1, parseInt(c.req.query('pageSize') || '20', 10) || 20)
    );
    const unreadOnly = c.req.query('unreadOnly') === '1';
    // 类型筛选在 SQL 侧完成；非法 category 回退 all，避免前端传错导致空列表
    const rawCategory = c.req.query('category') || 'all';
    const category = rawCategory === 'all' || rawCategory === 'site' || rawCategory in INBOX_CATEGORY_TYPES
      ? rawCategory
      : 'all';
    const showNotifications = category !== 'site';
    const typeFilter = showNotifications && category !== 'all' ? INBOX_CATEGORY_TYPES[category] : undefined;
    const includeAnnouncements = category === 'all' || category === 'site';
    const offset = (page - 1) * pageSize;

    // 公告数量少，全部取出后与通知做一次有序合并；通知只需取到当前页末尾
    const [rows, total, announcementsInApp, unread] = await Promise.all([
      showNotifications
        ? listInboxNotifications(c.env.DB, user.userId, unreadOnly, offset + pageSize, typeFilter)
        : Promise.resolve([]),
      showNotifications
        ? countInboxNotifications(c.env.DB, user.userId, unreadOnly, typeFilter)
        : Promise.resolve(0),
      includeAnnouncements
        ? isNotificationInAppEnabled(c.env.DB, user.userId, 'site.announcement')
        : Promise.resolve(false),
      getUnreadCount(c.env.DB, user.userId),
    ]);
    const announcementRows = announcementsInApp
      ? await listActiveAnnouncements(c.env.DB, user.userId, unreadOnly)
      : [];

    const announcementItems = announcementRows.map((r) => ({
      id: `${NOTIFICATION.ANNOUNCEMENT_ID_PREFIX}${r.id}`,
      type: 'site.announcement',
      title: r.title,
      body: r.content,
      payload: { announcementId: r.id, level: r.type },
      source: 'announcement' as const,
      createdAt: r.created_at,
      isRead: r.read_at !== null,
    }));
    const notificationItems = rows.map((r) => ({
      id: r.id,
      type: r.type,
      title: r.title,
      body: r.body,
      payload: parsePayload(r.payload),
      source: 'notification' as const,
      createdAt: r.created_at,
      isRead: r.read_at !== null,
    }));
    const items = [...notificationItems, ...announcementItems]
      .sort((a, b) => (b.createdAt - a.createdAt) || b.id.localeCompare(a.id))
      .slice(offset, offset + pageSize);

    return c.json(success({
      items,
      total: total + announcementRows.length,
      unread,
      page,
      pageSize,
    }));
  } catch (err) {
    console.error('Get notifications error:', err);
    return c.json(error('SERVER_ERROR', '获取通知失败'), 500);
  }
});

notificationRoutes.get('/unread-count', async (c) => {
  const user = c.get('user');
  try {
    return c.json(success({ unread: await getUnreadCount(c.env.DB, user.userId) }));
  } catch (err) {
    console.error('Get unread count error:', err);
    return c.json(error('SERVER_ERROR', '获取未读数失败'), 500);
  }
});

// ── 浏览器推送订阅 ───────────────────────────────────────

/** 前端据此判断是否展示推送入口；未配置 VAPID 时 enabled=false */
notificationRoutes.get('/push/key', async (c) => {
  return c.json(success(getPushPublicConfig(c.env)));
});

/**
 * 当前浏览器端点是否已登记到服务端。
 *
 * 多设备场景不能只看本机 PushManager：本地有订阅但服务端没有（上次保存失败、
 * 设备被清理）时，必须让前端回到「已授权、未订阅」，否则用户会看到假的已开启。
 */
notificationRoutes.get('/push/status', async (c) => {
  const user = c.get('user');
  const endpoint = (c.req.query('endpoint') || '').trim();

  try {
    if (!endpoint || endpoint.length > 2048) {
      return c.json(success({ registered: false }));
    }
    const existing = await findPushSubscriptionByEndpoint(c.env.DB, endpoint);
    return c.json(success({ registered: existing?.user_id === user.userId }));
  } catch (err) {
    console.error('Get push status error:', err);
    return c.json(error('SERVER_ERROR', '获取推送状态失败'), 500);
  }
});

/** 保存当前浏览器的推送订阅；同一 endpoint 重复提交只更新凭据 */
notificationRoutes.post('/push/subscribe', async (c) => {
  const user = c.get('user');

  try {
    if (!isPushConfigured(c.env)) {
      return c.json(error('PUSH_DISABLED', '推送服务未启用'), 503);
    }

    const body = await c.req.json<{
      endpoint?: unknown;
      keys?: { p256dh?: unknown; auth?: unknown };
    }>().catch(() => ({} as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }));

    const endpoint = typeof body.endpoint === 'string' ? body.endpoint.trim() : '';
    const p256dh = typeof body.keys?.p256dh === 'string' ? body.keys.p256dh : '';
    const auth = typeof body.keys?.auth === 'string' ? body.keys.auth : '';

    let validEndpoint = false;
    try {
      const url = new URL(endpoint);
      validEndpoint = url.protocol === 'https:' && endpoint.length <= 2048;
    } catch {
      validEndpoint = false;
    }
    if (!validEndpoint) return c.json(error('VALIDATION_ERROR', '推送端点无效'), 400);
    // p256dh 是 65 字节公钥的 base64url（约 87 字符），auth 是 16 字节密钥
    if (!/^[A-Za-z0-9_-]{40,200}$/.test(p256dh) || !/^[A-Za-z0-9_-]{8,100}$/.test(auth)) {
      return c.json(error('VALIDATION_ERROR', '推送密钥无效'), 400);
    }

    const existing = await findPushSubscriptionByEndpoint(c.env.DB, endpoint);
    if (!existing || existing.user_id !== user.userId) {
      const count = await countPushSubscriptions(c.env.DB, user.userId);
      if (count >= PUSH.MAX_SUBSCRIPTIONS_PER_USER) {
        return c.json(
          error('PUSH_LIMIT', `最多绑定 ${PUSH.MAX_SUBSCRIPTIONS_PER_USER} 台设备，请先退订其他设备`),
          400
        );
      }
    }

    await upsertPushSubscription(c.env.DB, {
      userId: user.userId,
      endpoint,
      p256dh,
      auth,
      userAgent: c.req.header('User-Agent')?.slice(0, 300) ?? null,
      now: Date.now(),
    });
    return c.json(success({ subscribed: true, devices: await countPushSubscriptions(c.env.DB, user.userId) }));
  } catch (err) {
    console.error('Save push subscription error:', err);
    return c.json(error('SERVER_ERROR', '保存推送订阅失败'), 500);
  }
});

/**
 * 退订当前设备；不传 endpoint 时退回旧行为（清空该用户全部订阅）。
 * 关闭一台电脑不能静默让其他电脑也收不到推送。
 */
notificationRoutes.delete('/push/subscribe', async (c) => {
  const user = c.get('user');

  try {
    const body = await c.req.json<{ endpoint?: unknown }>().catch(() => ({} as { endpoint?: unknown }));
    const fromBody = typeof body.endpoint === 'string' ? body.endpoint.trim() : '';
    const endpoint = fromBody || (c.req.query('endpoint') || '').trim();

    if (endpoint && endpoint.length <= 2048) {
      await deletePushSubscriptionByUserEndpoint(c.env.DB, user.userId, endpoint);
    } else {
      await deletePushSubscriptionsByUser(c.env.DB, user.userId);
    }
    return c.json(success({ subscribed: false }));
  } catch (err) {
    console.error('Delete push subscription error:', err);
    return c.json(error('SERVER_ERROR', '退订推送失败'), 500);
  }
});

// 标记已读：传 ids 只标记这些，不传则全部已读
notificationRoutes.post('/read', async (c) => {
  const user = c.get('user');

  try {
    const body = await c.req.json<{ ids?: unknown }>().catch(() => ({} as { ids?: unknown }));
    const now = Date.now();

    const prefix = NOTIFICATION.ANNOUNCEMENT_ID_PREFIX;

    if (Array.isArray(body.ids) && body.ids.length > 0) {
      const ids = body.ids.filter((id): id is string => typeof id === 'string').slice(0, 100);
      const announcementIds = ids
        .filter((id) => id.startsWith(prefix))
        .map((id) => id.slice(prefix.length))
        .filter(Boolean);
      const notificationIds = ids.filter((id) => !id.startsWith(prefix));

      await markNotificationsRead(c.env.DB, user.userId, notificationIds, now);
      await markAnnouncementsRead(c.env.DB, user.userId, announcementIds, now);
    } else {
      await markAllNotificationsRead(c.env.DB, user.userId, now);

      // 全部已读：把当前有效公告也标记为已读（保留已有删除状态）
      if (await isNotificationInAppEnabled(c.env.DB, user.userId, 'site.announcement')) {
        await markAllActiveAnnouncementsRead(c.env.DB, user.userId, now);
      }
    }

    return c.json(success({ unread: await getUnreadCount(c.env.DB, user.userId) }));
  } catch (err) {
    console.error('Mark notifications read error:', err);
    return c.json(error('SERVER_ERROR', '标记已读失败'), 500);
  }
});

// 清除已读通知
notificationRoutes.delete('/read', async (c) => {
  const user = c.get('user');
  try {
    await deleteReadNotifications(c.env.DB, user.userId);
    return c.json(success({ unread: await getUnreadCount(c.env.DB, user.userId) }));
  } catch (err) {
    console.error('Clear read notifications error:', err);
    return c.json(error('SERVER_ERROR', '清除失败'), 500);
  }
});

// 公告不提供全局删除，删除动作只记录当前用户的 dismissed_at
notificationRoutes.delete('/:id', async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  const prefix = NOTIFICATION.ANNOUNCEMENT_ID_PREFIX;

  try {
    if (id.startsWith(prefix)) {
      await dismissAnnouncement(c.env.DB, user.userId, id.slice(prefix.length), Date.now());
    } else {
      await deleteNotificationById(c.env.DB, user.userId, id);
    }
    return c.json(success({ unread: await getUnreadCount(c.env.DB, user.userId) }));
  } catch (err) {
    console.error('Delete notification error:', err);
    return c.json(error('SERVER_ERROR', '删除失败'), 500);
  }
});

async function preferencesPayload(env: Env, userId: string) {
  const [preferences, email, settings] = await Promise.all([
    getPreferences(env.DB, userId),
    getEmailInfo(env.DB, userId),
    getSettings(env.DB, userId),
  ]);
  return { preferences, email, settings, push: getPushPublicConfig(env) };
}

/** 通知偏好：各类型的站内/邮件开关、邮箱验证状态与全局设置一并返回 */
notificationRoutes.get('/preferences', async (c) => {
  const user = c.get('user');
  try {
    return c.json(success(await preferencesPayload(c.env, user.userId)));
  } catch (err) {
    console.error('Get notification preferences error:', err);
    return c.json(error('SERVER_ERROR', '获取通知偏好失败'), 500);
  }
});

notificationRoutes.put('/preferences', async (c) => {
  const user = c.get('user');

  try {
    const body = await c.req.json<{ type?: unknown; inApp?: unknown; email?: unknown; push?: unknown }>().catch(() => ({} as Record<string, unknown>));
    if (!isNotificationType(body.type)) {
      return c.json(error('VALIDATION_ERROR', '通知类型无效'), 400);
    }
    // 邮箱未验证时不允许开启邮件通知：否则用户以为开了，实际永远收不到
    if (body.email === true && !(await getEmailInfo(c.env.DB, user.userId)).verified) {
      return c.json(error('EMAIL_NOT_VERIFIED', '请先验证邮箱后再开启邮件通知'), 400);
    }
    // 未配置 VAPID 时拒绝开启，避免前端显示一个永远不会生效的开关
    if (body.push === true && !isPushConfigured(c.env)) {
      return c.json(error('PUSH_DISABLED', '推送服务未启用'), 400);
    }
    await setPreference(c.env.DB, user.userId, body.type, {
      inApp: typeof body.inApp === 'boolean' ? body.inApp : undefined,
      email: typeof body.email === 'boolean' ? body.email : undefined,
      push: typeof body.push === 'boolean' ? body.push : undefined,
    });

    // 事后再打开公告邮件：补发近期公告，dedup_key 保证不会重复入队
    if (body.type === 'site.announcement' && body.email === true) {
      await backfillRecentAnnouncementEmails(c.env.DB, user.userId)
        .catch((err) => console.error('Backfill announcement emails error:', err));
    }

    return c.json(success(await preferencesPayload(c.env, user.userId)));
  } catch (err) {
    console.error('Set notification preference error:', err);
    return c.json(error('SERVER_ERROR', '保存通知偏好失败'), 500);
  }
});

notificationRoutes.put('/settings', async (c) => {
  const user = c.get('user');
  try {
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const patch: Parameters<typeof setSettings>[2] = {};
    const validHour = (value: unknown) => value === null || (Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 23);

    if (body.emailHideDetails !== undefined) {
      if (typeof body.emailHideDetails !== 'boolean') return c.json(error('VALIDATION_ERROR', '参数无效'), 400);
      patch.emailHideDetails = body.emailHideDetails;
    }
    if (body.quietHoursStart !== undefined) {
      if (!validHour(body.quietHoursStart)) return c.json(error('VALIDATION_ERROR', '静默起始时间无效'), 400);
      patch.quietHoursStart = body.quietHoursStart as number | null;
    }
    if (body.quietHoursEnd !== undefined) {
      if (!validHour(body.quietHoursEnd)) return c.json(error('VALIDATION_ERROR', '静默结束时间无效'), 400);
      patch.quietHoursEnd = body.quietHoursEnd as number | null;
    }
    if (body.utcOffsetMinutes !== undefined) {
      const offset = body.utcOffsetMinutes;
      if (!Number.isInteger(offset) || (offset as number) < -840 || (offset as number) > 840) {
        return c.json(error('VALIDATION_ERROR', '时区偏移无效'), 400);
      }
      patch.utcOffsetMinutes = offset as number;
    }
    if (body.digestFrequency !== undefined) {
      if (body.digestFrequency !== 'instant' && body.digestFrequency !== 'daily' && body.digestFrequency !== 'weekly') {
        return c.json(error('VALIDATION_ERROR', '摘要频率无效'), 400);
      }
      patch.digestFrequency = body.digestFrequency;
    }
    if (Object.keys(patch).length === 0) {
      return c.json(error('VALIDATION_ERROR', '参数无效'), 400);
    }

    await setSettings(c.env.DB, user.userId, patch);
    return c.json(success(await preferencesPayload(c.env, user.userId)));
  } catch (err) {
    console.error('Set notification settings error:', err);
    return c.json(error('SERVER_ERROR', '保存失败'), 500);
  }
});

// 发送测试邮件（立即发送，不经过队列；每人每分钟 1 次）
notificationRoutes.post('/email/test', async (c) => {
  const user = c.get('user');

  try {
    const row = await findUserEmailInfo(c.env.DB, user.userId);
    if (!row?.email || row.email_verified !== 1) {
      return c.json(error('EMAIL_NOT_VERIFIED', '请先验证邮箱'), 400);
    }

    const limit = await checkRateLimitD1(c.env.DB, `notify-test:${user.userId}`, EMAIL.TEST_RATE_LIMIT_MS, 1);
    if (!limit.allowed) {
      return c.json(error('RATE_LIMITED', '操作太频繁，请稍后再试'), 429);
    }

    const urls = appUrls(c.env);
    const unsubscribeUrl = `${urls.backend}/api/email/unsubscribe?token=${encodeURIComponent(await createUnsubscribeToken(c.env.JWT_SECRET, user.userId))}`;
    const content = buildTestEmail(pickLang(row.settings), urls.frontend, unsubscribeUrl);
    const result = await sendEmail(c.env, { to: row.email, ...content, headers: unsubscribeHeaders(unsubscribeUrl) });

    if (!result.ok) {
      console.error('Send test email failed:', result.error);
      return c.json(error('SEND_FAILED', '邮件发送失败，请稍后重试'), 502);
    }
    return c.json(success({ sent: true }));
  } catch (err) {
    console.error('Test email error:', err);
    return c.json(error('SERVER_ERROR', '发送失败'), 500);
  }
});
