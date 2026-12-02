import { describe, it, expect } from 'vitest';
import type { TFunction } from 'i18next';
import type { NotificationItem } from '@/types';
import { describeNotification, notificationTargetPath } from '../notificationView';

const t = ((key: string, options?: Record<string, unknown>) =>
  options ? `${key}|${JSON.stringify(options)}` : key) as unknown as TFunction;

const base: NotificationItem = {
  id: 'n1',
  type: 'follow.new_work',
  title: '标题',
  body: '正文',
  payload: {},
  createdAt: 0,
  isRead: false,
};

describe('describeNotification', () => {
  it('新作通知带出关注对象 key，用于跳关注动态', () => {
    const view = describeNotification({
      ...base,
      payload: { key: 'actress:abc', name: '葵', count: 2, works: [{ code: 'ABC-001' }, { code: 'ABC-002' }] },
    }, t);

    expect(view.followKey).toBe('actress:abc');
    expect(view.code).toBe('ABC-001');
    expect(view.body).toBe('ABC-001、ABC-002');
  });

  it('多个关注对象的合并通知按对象分组，且不带上单个 key', () => {
    const view = describeNotification({
      ...base,
      payload: {
        count: 3,
        works: [{ code: 'ABC-001', title: '一' }],
        groups: [
          { key: 'actress:a', name: '葵', count: 2, works: [{ code: 'ABC-001', title: '一' }, { code: 'ABC-002', title: '二' }] },
          { key: 'series:s', name: '系列', count: 1, works: [{ code: 'XYZ-001', title: '三' }] },
        ],
      },
    }, t);

    expect(view.title).toBe('notify:followUpdates|{"entities":2,"count":3}');
    expect(view.body).toBe('【葵】\nABC-001 一\nABC-002 二\n【系列】\nXYZ-001 三');
    expect(view.followKey).toBeUndefined();
  });

  it('预售合并通知使用预售标题并展示发售日与剩余天数', () => {
    const view = describeNotification({
      ...base,
      payload: {
        kind: 'release',
        name: '葵',
        count: 1,
        works: [{ code: 'ABC-001', title: '一', date: '2026-12-09', daysLeft: 7 }],
        groups: [{ key: 'actress:a', name: '葵', count: 1, works: [{ code: 'ABC-001', title: '一', date: '2026-12-09', daysLeft: 7 }] }],
      },
    }, t);

    expect(view.title).toBe('notify:releaseSingle|{"name":"葵","count":1}');
    expect(view.body).toBe('ABC-001 一（2026-12-09，notify:detail.releaseDays|{"days":7}）');
    expect(view.followKey).toBe('actress:a');
  });

  it('内容订阅通知带出展示名与首条番号，无匹配时也能渲染标题', () => {
    const view = describeNotification({
      ...base,
      type: 'content.subscription',
      payload: { label: '测试', count: 2, works: [{ code: 'ABC-001', title: '一' }, { code: 'ABC-002', title: '二' }] },
    }, t);

    expect(view.title).toBe('notify:contentSubscription|{"label":"测试","count":2}');
    expect(view.body).toBe('ABC-001、ABC-002');
    expect(view.code).toBe('ABC-001');
    expect(notificationTargetPath(view)).toBe('/main?tab=jav&q=ABC-001&sub=code');
  });

  it('社区通知带帖子 ID', () => {
    const view = describeNotification({
      ...base,
      type: 'community.comment',
      payload: { postId: 'p1', actorName: '甲', comment: '不错' },
    }, t);

    expect(view.postId).toBe('p1');
    expect(view.code).toBeUndefined();
  });

  it('反馈回复通知带反馈 ID，并优先跳我的反馈', () => {
    const view = describeNotification({
      ...base,
      type: 'feedback.reply',
      payload: { feedbackId: 'f1', hasReply: true, feedbackTitle: '标题' },
    }, t);

    expect(view.feedbackId).toBe('f1');
    expect(notificationTargetPath(view)).toBe('/dashboard/feedback');
  });

  it('反馈状态通知没有回复时仍能解析标题', () => {
    const view = describeNotification({
      ...base,
      type: 'feedback.reply',
      body: '当前状态：已解决',
      payload: { feedbackId: 'f2', hasReply: false, status: 'resolved' },
    }, t);

    expect(view.title).toBe('notify:feedbackStatus');
    expect(view.body).toBe('feedback:my.status.resolved');
  });
});

describe('notificationTargetPath', () => {
  it('新作通知优先跳关注动态而不是搜番号', () => {
    expect(notificationTargetPath({ title: '', body: '', followKey: 'actress:abc', code: 'ABC-001' }))
      .toBe('/dashboard/follow-feed?entity=actress%3Aabc');
  });

  it('社区通知跳帖子详情', () => {
    expect(notificationTargetPath({ title: '', body: '', postId: 'p 1' })).toBe('/community/post/p%201');
  });

  it('番号搜索走 /main（/ 不解析 q 参数）', () => {
    expect(notificationTargetPath({ title: '', body: '', code: 'ABC-001' }))
      .toBe('/main?tab=jav&q=ABC-001&sub=code');
  });

  it('公告无独立页面时返回 null', () => {
    expect(notificationTargetPath({ title: '', body: '' })).toBeNull();
  });
});
