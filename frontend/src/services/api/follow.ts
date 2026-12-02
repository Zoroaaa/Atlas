import { apiClient } from './client';
import type {
  FollowsData,
  FollowFeedData,
  FollowFeedSearchData,
  FollowFeedTab,
  FollowEntityType,
  NotificationInboxData,
  NotificationPreferencesData,
  NotificationSettingsData,
  ContentSubscriptionsData,
  ContentSubscriptionKind,
  ContentSubscription,
} from '@/types';

interface Envelope<T> {
  success: boolean;
  data: T;
}

export const followApi = {
  list: async (): Promise<FollowsData> => {
    const res = await apiClient.get<Envelope<FollowsData>>('/follows');
    return res.data;
  },

  follow: async (body: { name: string; key?: string; avatar?: string; entityType?: FollowEntityType }) => {
    const res = await apiClient.post<Envelope<{ key: string; name: string; alreadyFollowing?: boolean }>>('/follows', body);
    return res.data;
  },

  unfollow: async (key: string) => {
    await apiClient.delete(`/follows/${encodeURIComponent(key)}`);
  },

  setNotify: async (key: string, notifyInApp: boolean) => {
    await apiClient.patch(`/follows/${encodeURIComponent(key)}`, { notifyInApp });
  },

  feed: async (tab: FollowFeedTab, page: number, pageSize: number, entity?: string): Promise<FollowFeedData> => {
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const res = await apiClient.get<Envelope<FollowFeedData>>(
      `/follows/feed?tab=${tab}&page=${page}&pageSize=${pageSize}&today=${today}${entity ? `&entity=${encodeURIComponent(entity)}` : ''}`
    );
    return res.data;
  },

  /** 关键词集合搜索：跨全部关注对象聚合相关作品 */
  feedSearch: async (q: string, page: number, pageSize: number): Promise<FollowFeedSearchData> => {
    const res = await apiClient.get<Envelope<FollowFeedSearchData>>(
      `/follows/search?q=${encodeURIComponent(q)}&page=${page}&pageSize=${pageSize}`
    );
    return res.data;
  },

  markViewed: async () => {
    await apiClient.post('/follows/viewed', {});
  },

  listSubscriptions: async (): Promise<ContentSubscriptionsData> => {
    const res = await apiClient.get<Envelope<ContentSubscriptionsData>>('/follows/subscriptions');
    return res.data;
  },

  addSubscription: async (body: {
    kind: ContentSubscriptionKind;
    value: string;
    label?: string;
  }): Promise<{ subscription: ContentSubscription; alreadySubscribed?: boolean }> => {
    const res = await apiClient.post<Envelope<{ subscription: ContentSubscription; alreadySubscribed?: boolean }>>(
      '/follows/subscriptions',
      body
    );
    return res.data;
  },

  setSubscriptionNotify: async (id: string, notifyInApp: boolean) => {
    await apiClient.patch(`/follows/subscriptions/${encodeURIComponent(id)}`, { notifyInApp });
  },

  removeSubscription: async (id: string) => {
    await apiClient.delete(`/follows/subscriptions/${encodeURIComponent(id)}`);
  },
};

export const notificationApi = {
  list: async (
    page: number,
    pageSize: number,
    unreadOnly = false,
    category = 'all'
  ): Promise<NotificationInboxData> => {
    const categoryQuery = category && category !== 'all' ? `&category=${encodeURIComponent(category)}` : '';
    const res = await apiClient.get<Envelope<NotificationInboxData>>(
      `/notifications?page=${page}&pageSize=${pageSize}${unreadOnly ? '&unreadOnly=1' : ''}${categoryQuery}`
    );
    return res.data;
  },

  unreadCount: async (): Promise<number> => {
    const res = await apiClient.get<Envelope<{ unread: number }>>('/notifications/unread-count');
    return res.data.unread;
  },

  markRead: async (ids?: string[]): Promise<number> => {
    const res = await apiClient.post<Envelope<{ unread: number }>>('/notifications/read', ids ? { ids } : {});
    return res.data.unread;
  },

  remove: async (id: string): Promise<number> => {
    const res = await apiClient.delete<Envelope<{ unread: number }>>(`/notifications/${encodeURIComponent(id)}`);
    return res.data.unread;
  },

  clearRead: async (): Promise<number> => {
    const res = await apiClient.delete<Envelope<{ unread: number }>>('/notifications/read');
    return res.data.unread;
  },

  preferences: async (): Promise<NotificationPreferencesData> => {
    const res = await apiClient.get<Envelope<NotificationPreferencesData>>('/notifications/preferences');
    return res.data;
  },

  setPreference: async (type: string, patch: { inApp?: boolean; email?: boolean; push?: boolean }): Promise<NotificationPreferencesData> => {
    const res = await apiClient.put<Envelope<NotificationPreferencesData>>('/notifications/preferences', { type, ...patch });
    return res.data;
  },

  setSettings: async (patch: Partial<NotificationSettingsData>): Promise<NotificationPreferencesData> => {
    const res = await apiClient.put<Envelope<NotificationPreferencesData>>('/notifications/settings', patch);
    return res.data;
  },

  /** 推送配置：未配置 VAPID 时 enabled=false */
  pushKey: async (): Promise<{ enabled: boolean; publicKey?: string }> => {
    const res = await apiClient.get<Envelope<{ enabled: boolean; publicKey?: string }>>('/notifications/push/key');
    return res.data;
  },

  pushSubscribe: async (subscription: {
    endpoint: string;
    keys: { p256dh: string; auth: string };
  }): Promise<void> => {
    await apiClient.post('/notifications/push/subscribe', subscription);
  },

  /** 当前浏览器端点是否已登记到服务端；多设备下不能只信本机 PushManager */
  pushStatus: async (endpoint: string): Promise<boolean> => {
    const res = await apiClient.get<Envelope<{ registered: boolean }>>(
      `/notifications/push/status?endpoint=${encodeURIComponent(endpoint)}`
    );
    return res.data.registered;
  },

  /** 只退订当前设备；其他电脑的订阅保持不动 */
  pushUnsubscribe: async (endpoint: string): Promise<void> => {
    await apiClient.delete('/notifications/push/subscribe', { endpoint });
  },

  sendTestEmail: async (): Promise<void> => {
    await apiClient.post('/notifications/email/test', {});
  },
};
