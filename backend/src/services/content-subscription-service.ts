/**
 * 关键词订阅检查：每小时把到期订阅与本地库新记录做一次匹配并发出通知。
 *
 * 与关注（user_follows）的分工：关注负责女优/导演/制作商/系列/标签等实体，
 * 由外部源跟踪；这里只做「本地库自由文本关键词」这一种能力，不重复实体订阅。
 *
 * 约束：
 * - 每条订阅 24 小时检查一次；命中窗口是 first_seen_at > last_checked_at，
 *   因此同一条记录不会被重复提醒。
 * - 去重键按订阅 + UTC 日期生成：同一天多次命中只留一条站内通知。
 * - 默认只发站内；邮件/推送仍由用户的通知偏好决定（推送默认关闭）。
 */
import { CONTENT_SUBSCRIPTION } from '@/constants';
import type { Env } from '@/types';
import { emitNotification } from '@/services/notification-service';
import {
  listDueContentSubscriptions,
  markContentSubscriptionChecked,
  matchNewDataRecords,
} from '@/repositories/content-subscription-repository';

/** 同一天多次检查命中同一订阅时复用同一个 dedupKey */
function utcDateKey(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** 定时任务入口：返回本轮检查与命中的订阅数 */
export async function runContentSubscriptionCheck(
  db: D1Database,
  env: Env,
  now = Date.now()
): Promise<{ checked: number; notified: number }> {
  const dueBefore = now - CONTENT_SUBSCRIPTION.CHECK_INTERVAL_MS;
  const subscriptions = await listDueContentSubscriptions(db, dueBefore, CONTENT_SUBSCRIPTION.DUE_BATCH);

  let notified = 0;
  for (const subscription of subscriptions) {
    try {
      const since = subscription.last_checked_at || subscription.created_at;
      const records = await matchNewDataRecords(db, {
        value: subscription.value,
        since,
        limit: CONTENT_SUBSCRIPTION.MATCH_LIMIT,
      });

      if (records.length > 0) {
        const label = subscription.label || subscription.value;
        const preview = records
          .slice(0, 5)
          .map((record) => record.code || record.title)
          .join('、');
        const body = preview + (records.length > 5 ? '…' : '');
        const dedupKey = `sub:${subscription.id}:${utcDateKey(now)}`;

        await emitNotification(db, {
          userId: subscription.user_id,
          type: 'content.subscription',
          title: `${label} 有 ${records.length} 条新内容`,
          body,
          payload: {
            subscriptionId: subscription.id,
            kind: subscription.kind,
            value: subscription.value,
            label,
            count: records.length,
            works: records.slice(0, 10).map((record) => ({
              code: record.code ?? '',
              title: record.title,
              cover: record.cover ?? undefined,
            })),
          },
          dedupKey,
          // 订阅的站内开关在订阅记录上；邮件/推送仍走用户通知偏好
          channels: { inApp: subscription.notify_in_app === 1 },
          env,
        });
        notified++;
      }
    } catch (err) {
      // 单条订阅失败不影响其余订阅；下一轮（24 小时后）会重试
      console.error(`[content-subscription] check failed id=${subscription.id}:`, err);
    } finally {
      await markContentSubscriptionChecked(db, subscription.id, now).catch((err) =>
        console.error(`[content-subscription] mark checked failed id=${subscription.id}:`, err)
      );
    }
  }

  return { checked: subscriptions.length, notified };
}
