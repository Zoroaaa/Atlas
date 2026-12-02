/**
 * 关注类通知的统一拼装与写入：新作与即将发售共用同一套标题、正文和 payload 结构。
 *
 * 约束：每轮（30 分钟）每个用户最多一条新作、一条预售；批量写入按 50 条分批，
 * 推送按用户合并后发送，避免同一轮多次 fan-out。
 */
import type { Env } from '@/types';
import { generateId } from '@/utils';
import { sendPushToUser } from '@/services/push-service';

export type FollowNotificationKind = 'new' | 'release';

export interface FollowNotificationWork {
  code: string;
  title: string;
  cover?: string | null;
  date?: string | null;
  /** 仅预售使用：距离发售日还有几天 */
  daysLeft?: number;
}

export interface FollowNotificationGroup {
  key: string;
  name: string;
  works: FollowNotificationWork[];
}

export interface FollowNotificationRecipient {
  userId: string;
  inAppEnabled: boolean;
  emailEnabled: boolean;
  emailVerified: boolean;
  pushEnabled: boolean;
  groups: FollowNotificationGroup[];
}

export interface FollowNotificationMessage {
  title: string;
  body: string;
  payload: string;
}

const ROUND_MS = 30 * 60 * 1000;
const PAYLOAD_WORK_LIMIT = 10;
const BODY_PREVIEW_PER_GROUP = 3;
const WRITE_BATCH_SIZE = 50;

/** 每 30 分钟一个批次；同一轮重复执行只保留一条 */
function roundKey(now: number): number {
  return Math.floor(now / ROUND_MS);
}

function workLine(work: FollowNotificationWork, kind: FollowNotificationKind): string {
  const base = `${work.code} ${work.title}`.trim();
  if (kind !== 'release') return base;
  const meta = [work.date, work.daysLeft != null ? `${work.daysLeft} 天后` : ''].filter(Boolean).join('，');
  return meta ? `${base}（${meta}）` : base;
}

/** 生成合并后的标题、正文与 payload；调用方保证 groups 已过滤空作品 */
export function buildFollowNotification(
  groups: FollowNotificationGroup[],
  kind: FollowNotificationKind
): FollowNotificationMessage {
  const total = groups.reduce((sum, group) => sum + group.works.length, 0);
  const entityCount = groups.length;
  const noun = kind === 'release' ? '部即将发售' : '部新作';

  const title = entityCount === 1
    ? `${groups[0].name} 有 ${total} ${noun}`
    : `关注的 ${entityCount} 个对象共有 ${total} ${noun}`;

  const lines: string[] = [];
  for (const group of groups) {
    if (entityCount > 1) lines.push(`【${group.name}】`);
    for (const work of group.works.slice(0, BODY_PREVIEW_PER_GROUP)) {
      lines.push(workLine(work, kind));
    }
    if (group.works.length > BODY_PREVIEW_PER_GROUP) {
      lines.push(`…共 ${group.works.length} 部`);
    }
  }

  const payloadWorks: FollowNotificationWork[] = [];
  const payloadGroups = groups.map((group) => {
    const remaining = Math.max(0, PAYLOAD_WORK_LIMIT - payloadWorks.length);
    const works = group.works.slice(0, remaining).map((work) => ({ ...work }));
    payloadWorks.push(...works);
    return { key: group.key, name: group.name, count: group.works.length, works };
  });

  return {
    title,
    body: lines.join('\n').trim(),
    payload: JSON.stringify({
      // 单个对象保留 key，前端可直接筛到该关注对象；多个对象不做筛选
      key: entityCount === 1 ? groups[0].key : undefined,
      name: entityCount === 1 ? groups[0].name : `${entityCount} 个关注对象`,
      count: total,
      kind,
      works: payloadWorks,
      groups: payloadGroups,
    }),
  };
}

/** 写入站内/邮件，并按用户合并推送；无 env 时只写站内与邮件 */
export async function writeFollowNotifications(
  db: D1Database,
  env: Env | undefined,
  recipients: FollowNotificationRecipient[],
  kind: FollowNotificationKind,
  now: number
): Promise<number> {
  const prefix = kind === 'release' ? 'follow_release_batch' : 'follow_new_batch';
  const round = roundKey(now);
  const statements: D1PreparedStatement[] = [];
  const pushJobs: Array<{ userId: string; message: FollowNotificationMessage; groups: FollowNotificationGroup[] }> = [];

  for (const recipient of recipients) {
    const groups = recipient.groups.filter((group) => group.works.length > 0);
    if (groups.length === 0) continue;
    if (!recipient.inAppEnabled && !recipient.emailEnabled && !recipient.pushEnabled) continue;

    const message = buildFollowNotification(groups, kind);
    const dedupKey = `${prefix}:${recipient.userId}:${round}`;

    if (recipient.inAppEnabled) {
      statements.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO notifications (id, user_id, type, title, body, payload, dedup_key, created_at)
             VALUES (?, ?, 'follow.new_work', ?, ?, ?, ?, ?)`
          )
          .bind(generateId(), recipient.userId, message.title, message.body, message.payload, dedupKey, now)
      );
    }

    if (recipient.emailEnabled && recipient.emailVerified) {
      statements.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO email_queue (id, user_id, type, title, body, payload, dedup_key, status, created_at)
             VALUES (?, ?, 'follow.new_work', ?, ?, ?, ?, 'pending', ?)`
          )
          .bind(generateId(), recipient.userId, message.title, message.body, message.payload, dedupKey, now)
      );
    }

    if (recipient.pushEnabled) {
      pushJobs.push({ userId: recipient.userId, message, groups });
    }
  }

  for (let i = 0; i < statements.length; i += WRITE_BATCH_SIZE) {
    await db.batch(statements.slice(i, i + WRITE_BATCH_SIZE));
  }

  if (env) {
    for (let i = 0; i < pushJobs.length; i += 5) {
      await Promise.all(
        pushJobs.slice(i, i + 5).map((job) => {
          const single = job.groups.length === 1 ? job.groups[0].key : null;
          return sendPushToUser(db, env, job.userId, {
            title: job.message.title,
            body: job.message.body,
            url: single
              ? `/dashboard/follow-feed?entity=${encodeURIComponent(single)}`
              : '/dashboard/follow-feed',
            tag: `follow_batch:${job.userId}:${round}`,
          }).catch((err) => console.error('[follow] merged push failed:', err));
        })
      );
    }
  }

  return recipients.length;
}
