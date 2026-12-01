/**
 * 内容订阅检查编排：命中才发通知、去重键按 UTC 日期、无论是否命中都推进检查时间。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { runContentSubscriptionCheck } from '../content-subscription-service';
import { emitNotification } from '@/services/notification-service';
import {
  listDueContentSubscriptions,
  markContentSubscriptionChecked,
  matchNewDataRecords,
} from '@/repositories/content-subscription-repository';
import type { Env } from '@/types';

vi.mock('@/services/notification-service', () => ({ emitNotification: vi.fn() }));
vi.mock('@/repositories/content-subscription-repository', () => ({
  listDueContentSubscriptions: vi.fn(),
  matchNewDataRecords: vi.fn(),
  markContentSubscriptionChecked: vi.fn(),
}));

const env = { DB: {} as D1Database, JWT_SECRET: 'secret' } as Env;
const now = Date.UTC(2026, 0, 2, 3, 4, 5);

const subscription = {
  id: 'sub-1',
  user_id: 'user-1',
  kind: 'keyword' as const,
  value: '测试',
  label: '测试',
  notify_in_app: 1,
  created_at: now - 1000,
  last_checked_at: now - 2000,
};

beforeEach(() => {
  vi.mocked(emitNotification).mockReset().mockResolvedValue({ inApp: true, email: false });
  vi.mocked(listDueContentSubscriptions).mockReset();
  vi.mocked(matchNewDataRecords).mockReset();
  vi.mocked(markContentSubscriptionChecked).mockReset().mockResolvedValue();
});

describe('runContentSubscriptionCheck', () => {
  it('命中新记录时发通知，去重键包含 UTC 日期', async () => {
    vi.mocked(listDueContentSubscriptions).mockResolvedValue([subscription]);
    vi.mocked(matchNewDataRecords).mockResolvedValue([
      { record_type: 'jav', code: 'ABC-123', title: '测试作品', cover: null, first_seen_at: now },
    ]);

    const result = await runContentSubscriptionCheck(env.DB, env, now);

    expect(result).toEqual({ checked: 1, notified: 1 });
    expect(emitNotification).toHaveBeenCalledWith(
      env.DB,
      expect.objectContaining({
        userId: 'user-1',
        type: 'content.subscription',
        dedupKey: 'sub:sub-1:2026-01-02',
        channels: { inApp: true },
      })
    );
    expect(markContentSubscriptionChecked).toHaveBeenCalledWith(env.DB, 'sub-1', now);
  });

  it('没有命中时不发通知，但仍推进检查时间', async () => {
    vi.mocked(listDueContentSubscriptions).mockResolvedValue([subscription]);
    vi.mocked(matchNewDataRecords).mockResolvedValue([]);

    const result = await runContentSubscriptionCheck(env.DB, env, now);

    expect(result).toEqual({ checked: 1, notified: 0 });
    expect(emitNotification).not.toHaveBeenCalled();
    expect(markContentSubscriptionChecked).toHaveBeenCalledWith(env.DB, 'sub-1', now);
  });

  it('订阅被静音时关闭站内渠道', async () => {
    vi.mocked(listDueContentSubscriptions).mockResolvedValue([{ ...subscription, notify_in_app: 0 }]);
    vi.mocked(matchNewDataRecords).mockResolvedValue([
      { record_type: 'jav', code: 'ABC-123', title: '测试作品', cover: null, first_seen_at: now },
    ]);

    await runContentSubscriptionCheck(env.DB, env, now);

    expect(emitNotification).toHaveBeenCalledWith(
      env.DB,
      expect.objectContaining({ channels: { inApp: false } })
    );
  });
});
