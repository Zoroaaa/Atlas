/** 通知中心（站内信 / 公告）领域类型 */

export interface NotificationWork {
  code: string;
  title?: string;
  cover?: string;
  date?: string;
  /** 预售提醒：距离发售日还有几天 */
  daysLeft?: number;
}

/** 关注合并通知按对象分组；单对象通知也可能只有 key/name */
export interface NotificationWorkGroup {
  key?: string;
  name?: string;
  count?: number;
  works?: NotificationWork[];
}

export interface NotificationItem {
  id: string;
  type: string;
  title: string;
  body: string;
  payload: {
    key?: string;
    name?: string;
    count?: number;
    works?: NotificationWork[];
    /** 关注合并通知按对象分组 */
    groups?: NotificationWorkGroup[];
    /** 内容订阅命中：订阅展示名与类型 */
    label?: string;
    kind?: string;
    value?: string;
    subscriptionId?: string;
    /** 关注类通知：被关注的实体类型与 watch key，用于跳关注动态并按对象筛选 */
    entityType?: string;
    /** 社区互动事件 */
    postId?: string;
    postTitle?: string;
    actorName?: string;
    comment?: string;
    /** 站点公告（读时合并） */
    announcementId?: string;
    level?: 'info' | 'success' | 'warning' | 'error';
    /** 反馈处理结果 */
    feedbackId?: string;
    feedbackTitle?: string;
    hasReply?: boolean;
    status?: string;
  };
  /** 收件箱来源：公告为读时合并，不落 notifications 表 */
  source?: 'notification' | 'announcement';
  createdAt: number;
  isRead: boolean;
}

export interface NotificationInboxData {
  items: NotificationItem[];
  total: number;
  unread: number;
  page: number;
  pageSize: number;
}

export interface NotificationPreferenceItem {
  type: string;
  inApp: boolean;
  email: boolean;
  /** 浏览器推送；默认关闭，且服务端未配置 VAPID 时不展示该列 */
  push: boolean;
}

export type DigestFrequency = 'instant' | 'daily' | 'weekly';

export interface NotificationSettingsData {
  emailHideDetails: boolean;
  /** 本地静默起始/结束小时（0-23）；相同表示不启用 */
  quietHoursStart: number | null;
  quietHoursEnd: number | null;
  /** 用户时区相对 UTC 的分钟偏移 */
  utcOffsetMinutes: number;
  digestFrequency: DigestFrequency;
}

export interface NotificationPreferencesData {
  preferences: NotificationPreferenceItem[];
  /** 邮箱已脱敏；未验证时不能开启邮件通知 */
  email: { address: string; verified: boolean };
  settings: NotificationSettingsData;
  /** 推送服务是否启用；未配置 VAPID 时前端隐藏入口 */
  push: { enabled: boolean; publicKey?: string };
}
