/**
 * 即将发售提醒：对关注实体的 upcoming 作品在 T-7 / T-3 / T-1 天生成提醒。
 *
 * 约束：复用 follow.new_work 类型；每轮把所有命中作品按用户合并成一条，
 * 与「新作」使用同一套标题、正文和 payload；单轮最多处理 200 部作品，
 * 由 30 分钟 cron 触发，不新增高频定时任务。
 */
import type { Env } from '@/types';
import {
  listDueReleaseWorks,
  listReleaseReminderRecipients,
  insertReleaseReminderMarks,
  releaseWorkKey,
  type DueReleaseWork,
} from '@/repositories/release-reminder-repository';
import {
  writeFollowNotifications,
  type FollowNotificationGroup,
  type FollowNotificationRecipient,
} from '@/services/follow-notification';

const REMINDER_DAYS = [7, 3, 1];
const MAX_WORKS_PER_RUN = 200;
const DAY_MS = 24 * 60 * 60 * 1000;

const toDateKey = (date: Date): string => date.toISOString().slice(0, 10);

const diffDays = (fromKey: string, toKey: string): number =>
  Math.round((Date.parse(`${toKey}T00:00:00Z`) - Date.parse(`${fromKey}T00:00:00Z`)) / DAY_MS);

/** 执行一轮发售提醒；按用户合并，标记表保证同一节点只提醒一次 */
export async function dispatchReleaseReminders(env: Env): Promise<void> {
  const today = new Date();
  const todayKey = toDateKey(today);
  const untilKey = toDateKey(new Date(today.getTime() + 7 * DAY_MS));

  const works = await listDueReleaseWorks(env.DB, todayKey, untilKey, MAX_WORKS_PER_RUN);
  const now = Date.now();

  const byUser = new Map<string, FollowNotificationRecipient>();
  const groupByUser = new Map<string, Map<string, FollowNotificationGroup>>();
  const marks: Array<{ userId: string; workKey: string; daysLeft: number }> = [];
  const seenMarks = new Set<string>();

  const dueWorks: Array<{ work: DueReleaseWork; daysLeft: number }> = [];
  for (const work of works) {
    const daysLeft = diffDays(todayKey, work.releaseDate);
    if (!REMINDER_DAYS.includes(daysLeft)) continue;
    dueWorks.push({ work, daysLeft });
  }

  for (const { work, daysLeft } of dueWorks) {
    const rows = await listReleaseReminderRecipients(env.DB, work, daysLeft);

    for (const row of rows) {
      let recipient = byUser.get(row.user_id);
      if (!recipient) {
        recipient = {
          userId: row.user_id,
          inAppEnabled: row.in_app_enabled === 1,
          emailEnabled: row.email_enabled === 1,
          emailVerified: row.email_verified === 1,
          pushEnabled: row.push_enabled === 1,
          groups: [],
        };
        byUser.set(row.user_id, recipient);
        groupByUser.set(row.user_id, new Map());
      }

      const groups = groupByUser.get(row.user_id)!;
      let group = groups.get(work.watchKey);
      if (!group) {
        group = { key: work.watchKey, name: row.name, works: [] };
        groups.set(work.watchKey, group);
        recipient.groups.push(group);
      }
      group.works.push({
        code: work.code,
        title: work.title,
        cover: work.cover,
        date: work.releaseDate,
        daysLeft,
      });

      const workKey = releaseWorkKey(work.watchKey, work.code);
      const markKey = `${row.user_id}:${workKey}:${daysLeft}`;
      if (!seenMarks.has(markKey)) {
        seenMarks.add(markKey);
        marks.push({ userId: row.user_id, workKey, daysLeft });
      }
    }
  }

  if (byUser.size === 0) return;

  // 先写站内/邮件并推送，成功后再落标记：写入失败时下一轮可重试
  await writeFollowNotifications(env.DB, env, [...byUser.values()], 'release', now);
  await insertReleaseReminderMarks(env.DB, marks, now);
}
