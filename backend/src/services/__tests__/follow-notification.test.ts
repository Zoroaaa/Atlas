import { describe, expect, it } from 'vitest';
import { buildFollowNotification, type FollowNotificationGroup } from '../follow-notification';

const groups: FollowNotificationGroup[] = [
  {
    key: 'actress:a',
    name: '葵',
    works: [
      { code: 'ABC-001', title: '一' },
      { code: 'ABC-002', title: '二' },
    ],
  },
  {
    key: 'series:s',
    name: '系列',
    works: [{ code: 'XYZ-001', title: '三' }],
  },
];

describe('buildFollowNotification', () => {
  it('多个关注对象按对象分组，标题给出对象数与总数', () => {
    const message = buildFollowNotification(groups, 'new');

    expect(message.title).toBe('关注的 2 个对象共有 3 部新作');
    expect(message.body).toBe('【葵】\nABC-001 一\nABC-002 二\n【系列】\nXYZ-001 三');

    const payload = JSON.parse(message.payload);
    expect(payload.count).toBe(3);
    expect(payload.key).toBeUndefined();
    expect(payload.groups).toHaveLength(2);
    expect(payload.groups[1].works[0].code).toBe('XYZ-001');
  });

  it('单个关注对象保留 key，方便跳转时按对象筛选', () => {
    const message = buildFollowNotification([groups[0]], 'new');
    const payload = JSON.parse(message.payload);

    expect(message.title).toBe('葵 有 2 部新作');
    expect(payload.key).toBe('actress:a');
    expect(payload.name).toBe('葵');
  });

  it('预售使用发售日与剩余天数，格式与新作一致', () => {
    const message = buildFollowNotification(
      [
        {
          key: 'actress:a',
          name: '葵',
          works: [{ code: 'ABC-001', title: '一', date: '2026-12-09', daysLeft: 7 }],
        },
      ],
      'release'
    );

    expect(message.title).toBe('葵 有 1 部即将发售');
    expect(message.body).toBe('ABC-001 一（2026-12-09，7 天后）');
    expect(JSON.parse(message.payload).kind).toBe('release');
  });
});
