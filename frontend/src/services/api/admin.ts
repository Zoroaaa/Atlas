/**
 * 后台管理 API：分组封装 /admin 及数据存储接口，响应统一解包 { success, data }。
 *
 * 约定：分页接口把后端行数组映射为 items，并补齐 totalPages。
 */

import { apiClient } from './client';
import { parseRequest } from '../validation';
import type { Role, AdminUser, AdminUserDetail } from '@/types';
import type {
  UpdateUserRoleRequest,
  UpdateUserStatusRequest,
  HandleReportRequest,
  UpdateDataRecordStatusRequest,
} from '@codeseek/shared';
import type {
  DataRecord,
  DataRecordDetail,
  DataStorageStats,
  DataRecordsQuery,
  DataRecordStatus,
  JavDetailJobView,
  JavDetailJobFilter,
  RankingArchiveEntry,
  RankingArchiveSnapshot,
  RankingArchiveMeta,
  RankingArchiveQuery,
  CoverStats,
  R2DashboardStats,
  R2ObjectsPage,
  R2ObjectsQuery,
  R2ReclaimPreview,
  R2ReclaimResult,
  R2ReclaimScope,
  R2ScanStatus,
} from '@/types';

interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export type ActivityRankingPeriod = 'today' | 'week' | 'month' | 'all';
export type ActivityRankingMetric = 'overall' | 'search' | 'favorite' | 'follow';

export interface ActivityRankingEntry {
  rank: number;
  userId: string;
  username: string;
  email: string;
  roleDisplayName: string;
  isActive: boolean;
  searches: number;
  favorites: number;
  follows: number;
  logins: number;
  score: number;
  lastActiveAt: number;
}

export interface ActivityRanking {
  period: ActivityRankingPeriod;
  startTime: number;
  weights: { search: number; favorite: number; follow: number; login: number };
  summary: {
    activeUsers: number;
    totalSearches: number;
    totalFavorites: number;
    totalFollows: number;
    totalLogins: number;
    totalFeedback: number;
  };
  rankings: {
    overall: ActivityRankingEntry[];
    search: ActivityRankingEntry[];
    favorite: ActivityRankingEntry[];
    follow: ActivityRankingEntry[];
  };
}

export interface CleanupTargetPreview {
  key: string;
  mode: 'auto' | 'manual';
  retentionDays: number;
  count: number;
}

export interface CleanupResult {
  results: Array<{ key: string; deleted: number }>;
  total: number;
  checkedAt: number;
}

export interface AliasVariant {
  text: string;
  lang: string;
  source: string;
  confidence: number;
}

export interface AliasIngestResult {
  report: {
    tmdb: number;
    bangumi: number;
    mangadex: number;
    failed: string[];
  };
  resolved: {
    from: 'deterministic' | 'database' | 'network';
    canonicalIds: string[];
    variants: AliasVariant[];
  };
}

export interface AliasSuggestion {
  text: string;
  lang: 'ja' | 'en';
  verified: boolean;
}

export interface AliasSuggestResult {
  enabled: boolean;
  suggestions: AliasSuggestion[];
  written: number;
}

/** 后台管理接口集合；分页接口统一把后端 rows/total 映射为 items/totalPages。 */
export const adminApi = {  getRoles: async (): Promise<Role[]> => {
    const response = await apiClient.get<{ success: boolean; data: { roles: Role[] } }>('/admin/roles');
    return response.data.roles;
  },

  getUsersStats: async (): Promise<{
    total: number;
    active: number;
    inactive: number;
    verified: number;
    newToday: number;
    newWeek: number;
    newMonth: number;
    activeToday: number;
    roleDistribution: Array<{ display_name: string; count: number }>;
  }> => {
    const response = await apiClient.get<{ success: boolean; data: any }>('/admin/users/stats');
    return response.data;
  },

  getUsers: async (params: {
    page?: number;
    pageSize?: number;
    search?: string;
    status?: string;
    roleId?: string;
  } = {}): Promise<PaginatedResponse<AdminUser>> => {
    const queryParams = new URLSearchParams();
    if (params.page) queryParams.set('page', params.page.toString());
    if (params.pageSize) queryParams.set('pageSize', params.pageSize.toString());
    if (params.search) queryParams.set('search', params.search);
    if (params.status) queryParams.set('status', params.status);
    if (params.roleId) queryParams.set('roleId', params.roleId);

    const response = await apiClient.get<{
      success: boolean;
      data: {
        users: AdminUser[];
        total: number;
        page: number;
        pageSize: number;
        totalPages: number;
      };
    }>(`/admin/users?${queryParams.toString()}`);

    return {
      items: response.data.users,
      total: response.data.total,
      page: response.data.page,
      pageSize: response.data.pageSize,
      totalPages: response.data.totalPages,
    };
  },

  getUserDetail: async (userId: string): Promise<AdminUserDetail> => {
    const response = await apiClient.get<{ success: boolean; data: { user: Omit<AdminUserDetail, 'stats' | 'recentSessions' | 'recentActions'>; stats: AdminUserDetail['stats']; recentSessions: AdminUserDetail['recentSessions']; recentActions: AdminUserDetail['recentActions'] } }>(`/admin/users/${userId}`);
    return {
      ...response.data.user,
      stats: response.data.stats,
      recentSessions: response.data.recentSessions || [],
      recentActions: response.data.recentActions || [],
    } as AdminUserDetail;
  },

  updateUserStatus: async (userId: string, isActive: boolean, reason?: string): Promise<void> => {
    const { updateUserStatusSchema } = await import('@codeseek/shared/schemas/admin');
    const payload = await parseRequest<UpdateUserStatusRequest>(updateUserStatusSchema, { isActive, reason });
    await apiClient.put(`/admin/users/${userId}/status`, payload);
  },

  updateUserRole: async (userId: string, roleId: string): Promise<{ roleId: string; roleName: string }> => {
    const { updateUserRoleSchema } = await import('@codeseek/shared/schemas/admin');
    const payload = await parseRequest<UpdateUserRoleRequest>(updateUserRoleSchema, { roleId });
    const response = await apiClient.put<{ success: boolean; data: { roleId: string; roleName: string } }>(`/admin/users/${userId}/role`, payload);
    return response.data;
  },

  getActivityRanking: async (params: {
    period?: ActivityRankingPeriod;
    limit?: number;
  } = {}): Promise<ActivityRanking> => {
    const queryParams = new URLSearchParams();
    if (params.period) queryParams.set('period', params.period);
    if (params.limit) queryParams.set('limit', params.limit.toString());

    const response = await apiClient.get<{ success: boolean; data: ActivityRanking }>(`/admin/activity-ranking?${queryParams.toString()}`);
    return response.data;
  },

  getLogsStats: async (): Promise<{
    total: number;
    today: number;
    week: number;
    uniqueUsersToday: number;
    actionsByType: Array<{ action: string; count: number }>;
    loginToday: { success: number; failed: number };
  }> => {
    const response = await apiClient.get<{ success: boolean; data: any }>('/admin/logs/stats');
    return response.data;
  },

  getLogs: async (params: {
    page?: number;
    pageSize?: number;
    userId?: string;
    username?: string;
    action?: string;
  } = {}): Promise<PaginatedResponse<{
    id: string;
    user_id: string | null;
    action: string;
    data: string;
    ip_address: string | null;
    user_agent: string | null;
    created_at: number;
    username: string | null;
  }>> => {
    const queryParams = new URLSearchParams();
    if (params.page) queryParams.set('page', params.page.toString());
    if (params.pageSize) queryParams.set('pageSize', params.pageSize.toString());
    if (params.userId) queryParams.set('userId', params.userId);
    if (params.username) queryParams.set('username', params.username);
    if (params.action) queryParams.set('action', params.action);

    const response = await apiClient.get<{
      success: boolean;
      data: {
        logs: Array<{
          id: string;
          user_id: string | null;
          action: string;
          data: string;
          ip_address: string | null;
          user_agent: string | null;
          created_at: number;
          username: string | null;
        }>;
        total: number;
        page: number;
        pageSize: number;
        totalPages: number;
      };
    }>(`/admin/logs?${queryParams.toString()}`);

    return {
      items: response.data.logs,
      total: response.data.total,
      page: response.data.page,
      pageSize: response.data.pageSize,
      totalPages: response.data.totalPages,
    };
  },

  previewCleanup: async (): Promise<{ items: CleanupTargetPreview[]; checkedAt: number }> => {
    const response = await apiClient.get<{
      success: boolean;
      data: { items: CleanupTargetPreview[]; checkedAt: number };
    }>('/admin/cleanup/preview');
    return response.data;
  },

  cleanup: async (targets: string[]): Promise<CleanupResult> => {
    const response = await apiClient.post<{ success: boolean; data: CleanupResult }>(
      '/admin/cleanup',
      { targets }
    );
    return response.data;
  },

  getDashboardOverview: async (): Promise<{
    users: {
      total: number;
      active: number;
      newToday: number;
      newWeek: number;
      newMonth: number;
      activeToday: number;
    };
    sessions: {
      total: number;
      active: number;
      uniqueUsers: number;
    };
    actions: {
      total: number;
      uniqueUsers: number;
      today: number;
      week: number;
    };
    analytics: {
      total: number;
      uniqueUsers: number;
      uniqueSessions: number;
      today: number;
      week: number;
    };
    sources: {
      total: number;
      active: number;
      totalUsage: number;
    };
    searches: {
      total: number;
      uniqueUsers: number;
      today: number;
      week: number;
    };
    logins: {
      successToday: number;
      failedToday: number;
    };
    community: {
      posts: number;
      reviews: number;
      pendingReports: number;
    };
    recentActions: Array<{
      action: string;
      data: Record<string, unknown>;
      createdAt: number;
      username: string;
    }>;
  }> => {
    const response = await apiClient.get<{ success: boolean; data: any }>('/admin/dashboard/overview');
    return response.data;
  },

  getDashboardTrends: async (days: number = 7): Promise<{
    userRegistrations: Array<{ date: string; count: number }>;
    dailyLogins: Array<{ date: string; total: number; success: number; failed: number }>;
    dailySearches: Array<{ date: string; count: number }>;
    dailyAnalytics: Array<{ date: string; count: number }>;
    dailyActiveUsers: Array<{ date: string; count: number }>;
    period: { days: number; startTime: number };
  }> => {
    const response = await apiClient.get<{ success: boolean; data: any }>(`/admin/dashboard/trends?days=${days}`);
    return response.data;
  },

  getUserBehavior: async (days: number = 7): Promise<{
    actionsByType: Array<{ action: string; count: number }>;
    topActiveUsers: Array<{ id: string; username: string; email: string; action_count: number }>;
    hourlyActivity: Array<{ hour: string; count: number }>;
    weeklyActivity: Array<{ weekday: string; count: number }>;
    period: { days: number; startTime: number };
  }> => {
    const response = await apiClient.get<{ success: boolean; data: any }>(`/admin/dashboard/user-behavior?days=${days}`);
    return response.data;
  },

  getSessionsStats: async (): Promise<{
    total: number;
    active: number;
    uniqueUsers: number;
    recentlyActive: number;
    todaySessions: number;
    deviceDistribution: Array<{ device_type: string; count: number }>;
  }> => {
    const response = await apiClient.get<{ success: boolean; data: any }>('/admin/sessions/stats');
    return response.data;
  },

  getSessions: async (params: {
    page?: number;
    pageSize?: number;
    userId?: string;
    status?: string;
  } = {}): Promise<PaginatedResponse<{
    id: string;
    userId: string;
    username: string;
    email: string;
    ipAddress: string;
    userAgent: string;
    createdAt: number;
    lastActivity: number;
    expiresAt: number;
    isActive: boolean;
    expiresInSeconds: number;
  }>> => {
    const queryParams = new URLSearchParams();
    if (params.page) queryParams.set('page', params.page.toString());
    if (params.pageSize) queryParams.set('pageSize', params.pageSize.toString());
    if (params.userId) queryParams.set('userId', params.userId);
    if (params.status) queryParams.set('status', params.status);

    const response = await apiClient.get<{ success: boolean; data: any }>(`/admin/sessions?${queryParams.toString()}`);
    return {
      items: response.data.sessions,
      total: response.data.total,
      page: response.data.page,
      pageSize: response.data.pageSize,
      totalPages: response.data.totalPages,
    };
  },

  terminateSession: async (sessionId: string): Promise<void> => {
    await apiClient.delete(`/admin/sessions/${sessionId}`);
  },

  getAnalyticsStats: async (days: number = 7): Promise<{
    totalEvents: number;
    uniqueUsers: number;
    uniqueSessions: number;
    eventsByType: Array<{ event_type: string; count: number }>;
    dailyEvents: Array<{ date: string; count: number }>;
    topReferers: Array<{ referer: string; count: number }>;
    hourlyDistribution: Array<{ hour: string; count: number }>;
    period: { days: number; startTime: number };
  }> => {
    const response = await apiClient.get<{ success: boolean; data: any }>(`/admin/analytics/stats?days=${days}`);
    const data = response.data;
    return {
      totalEvents: data?.totalEvents ?? 0,
      uniqueUsers: data?.uniqueUsers ?? 0,
      uniqueSessions: data?.uniqueSessions ?? 0,
      eventsByType: data?.eventsByType ?? [],
      dailyEvents: data?.dailyEvents ?? [],
      topReferers: data?.topReferers ?? [],
      hourlyDistribution: data?.hourlyDistribution ?? [],
      period: data?.period ?? { days, startTime: Date.now() - days * 86400000 },
    };
  },

  getAnalyticsEvents: async (params: {
    page?: number;
    pageSize?: number;
    eventType?: string;
    userId?: string;
  } = {}): Promise<PaginatedResponse<{
    id: string;
    userId: string;
    username: string;
    sessionId: string;
    eventType: string;
    eventData: Record<string, unknown>;
    ipAddress: string;
    userAgent: string;
    referer: string;
    createdAt: number;
  }>> => {
    const queryParams = new URLSearchParams();
    if (params.page) queryParams.set('page', params.page.toString());
    if (params.pageSize) queryParams.set('pageSize', params.pageSize.toString());
    if (params.eventType) queryParams.set('eventType', params.eventType);
    if (params.userId) queryParams.set('userId', params.userId);

    const response = await apiClient.get<{ success: boolean; data: any }>(`/admin/analytics/events?${queryParams.toString()}`);
    return {
      items: response.data.events,
      total: response.data.total,
      page: response.data.page,
      pageSize: response.data.pageSize,
      totalPages: response.data.totalPages,
    };
  },

  getReports: async (params: {
    page?: number;
    pageSize?: number;
    status?: string;
  } = {}): Promise<PaginatedResponse<{
    id: string;
    post_id: string;
    title: string;
    post_type: string;
    reporter_user_id: string;
    reporter_username: string;
    report_reason: string;
    report_details: string | null;
    status: string;
    created_at: number;
  }>> => {
    const queryParams = new URLSearchParams();
    if (params.page) queryParams.set('page', params.page.toString());
    if (params.pageSize) queryParams.set('pageSize', params.pageSize.toString());
    if (params.status) queryParams.set('status', params.status);

    const response = await apiClient.get<{
      success: boolean;
      data: {
        reports: Array<{
          id: string;
          post_id: string;
          title: string;
          post_type: string;
          reporter_user_id: string;
          reporter_username: string;
          report_reason: string;
          report_details: string | null;
          status: string;
          created_at: number;
        }>;
        total: number;
        page: number;
        pageSize: number;
        totalPages: number;
      };
    }>(`/admin/reports?${queryParams.toString()}`);

    return {
      items: response.data.reports,
      total: response.data.total,
      page: response.data.page,
      pageSize: response.data.pageSize,
      totalPages: response.data.totalPages,
    };
  },

  handleReport: async (reportId: string, data: HandleReportRequest): Promise<void> => {
    const { handleReportSchema } = await import('@codeseek/shared/schemas/admin');
    const payload = await parseRequest<HandleReportRequest>(handleReportSchema, data);
    await apiClient.put(`/admin/reports/${reportId}`, payload);
  },

  // 系统观测（错误监控）
  getErrorStats: async (days: number = 7): Promise<{
    total: number;
    frontend: number;
    backend: number;
    today: number;
    week: number;
    uniqueErrors: number;
    byType: Array<{ error_type: string; count: number }>;
    topErrors: Array<{
      fingerprint: string;
      message: string;
      error_type: string;
      source: string;
      url: string | null;
      count: number;
      last_seen: number;
      first_seen: number;
    }>;
    dailyErrors: Array<{ date: string; count: number }>;
    period: { days: number; startTime: number };
  }> => {
    const response = await apiClient.get<{ success: boolean; data: any }>(`/admin/errors/stats?days=${days}`);
    return response.data;
  },

  getErrors: async (params: {
    page?: number;
    pageSize?: number;
    source?: 'frontend' | 'backend';
    errorType?: string;
    fingerprint?: string;
    search?: string;
  } = {}): Promise<PaginatedResponse<{
    id: string;
    source: string;
    error_type: string;
    message: string;
    stack: string | null;
    url: string | null;
    line_number: number | null;
    column_number: number | null;
    user_id: string | null;
    session_id: string | null;
    ip_address: string | null;
    user_agent: string | null;
    fingerprint: string | null;
    created_at: number;
    username: string | null;
  }>> => {
    const queryParams = new URLSearchParams();
    if (params.page) queryParams.set('page', params.page.toString());
    if (params.pageSize) queryParams.set('pageSize', params.pageSize.toString());
    if (params.source) queryParams.set('source', params.source);
    if (params.errorType) queryParams.set('errorType', params.errorType);
    if (params.fingerprint) queryParams.set('fingerprint', params.fingerprint);
    if (params.search) queryParams.set('search', params.search);

    const response = await apiClient.get<{ success: boolean; data: any }>(`/admin/errors?${queryParams.toString()}`);
    return {
      items: response.data.errors,
      total: response.data.total,
      page: response.data.page,
      pageSize: response.data.pageSize,
      totalPages: response.data.totalPages,
    };
  },

  getErrorDetail: async (errorId: string): Promise<{
    error: any;
    related: Array<{ id: string; created_at: number; ip_address: string | null; user_agent: string | null }>;
  }> => {
    const response = await apiClient.get<{ success: boolean; data: any }>(`/admin/errors/${errorId}`);
    return response.data;
  },

  deleteError: async (errorId: string, byFingerprint: boolean = false): Promise<void> => {
    const query = byFingerprint ? '?byFingerprint=true' : '';
    await apiClient.delete(`/admin/errors/${errorId}${query}`);
  },

  // 邮件日志/队列挂在 /config 路由下，不在 /admin 命名空间
  getEmailLogs: async (params: {
    page?: number;
    pageSize?: number;
    type?: string;
    status?: string;
    provider?: string;
  } = {}): Promise<PaginatedResponse<EmailLogRow>> => {
    const queryParams = new URLSearchParams();
    if (params.page) queryParams.set('page', params.page.toString());
    if (params.pageSize) queryParams.set('pageSize', params.pageSize.toString());
    if (params.type) queryParams.set('type', params.type);
    if (params.status) queryParams.set('status', params.status);
    if (params.provider) queryParams.set('provider', params.provider);

    const response = await apiClient.get<{
      success: boolean;
      data: { logs: EmailLogRow[]; total: number; page: number; pageSize: number };
    }>(`/config/email/logs?${queryParams.toString()}`);

    return {
      items: response.data.logs,
      total: response.data.total,
      page: response.data.page,
      pageSize: response.data.pageSize,
      totalPages: Math.ceil(response.data.total / response.data.pageSize),
    };
  },

  getEmailQueue: async (params: {
    page?: number;
    pageSize?: number;
    type?: string;
    status?: string;
  } = {}): Promise<PaginatedResponse<EmailQueueRow>> => {
    const queryParams = new URLSearchParams();
    if (params.page) queryParams.set('page', params.page.toString());
    if (params.pageSize) queryParams.set('pageSize', params.pageSize.toString());
    if (params.type) queryParams.set('type', params.type);
    if (params.status) queryParams.set('status', params.status);

    const response = await apiClient.get<{
      success: boolean;
      data: { items: EmailQueueRow[]; total: number; page: number; pageSize: number };
    }>(`/config/email/queue?${queryParams.toString()}`);

    return {
      items: response.data.items,
      total: response.data.total,
      page: response.data.page,
      pageSize: response.data.pageSize,
      totalPages: Math.ceil(response.data.total / response.data.pageSize),
    };
  },

  ingestAliases: async (keyword: string): Promise<AliasIngestResult> => {
    const response = await apiClient.post<{ success: boolean; data: AliasIngestResult }>(
      '/admin/aliases/ingest',
      { keyword }
    );
    return response.data;
  },

  suggestAliases: async (keyword: string, lang: 'ja' | 'en' = 'ja'): Promise<AliasSuggestResult> => {
    const response = await apiClient.post<{ success: boolean; data: AliasSuggestResult }>(
      '/admin/aliases/suggest',
      { keyword, lang }
    );
    return response.data;
  },
};

export interface EmailLogRow {
  id: string;
  user_id: string | null;
  recipient_email: string;
  email_type: string;
  send_status: 'sent' | 'failed';
  provider: string;
  provider_message_id: string | null;
  template_name: string | null;
  subject: string | null;
  send_error: string | null;
  ip_address: string | null;
  rate_limit_key: string | null;
  created_at: number;
  sent_at: number | null;
  delivered_at: number | null;
  username: string | null;
}

export interface EmailQueueRow {
  id: string;
  user_id: string;
  type: string;
  title: string;
  body: string;
  payload: string;
  dedup_key: string;
  status: 'pending' | 'sent' | 'skipped' | 'failed';
  created_at: number;
  sent_at: number | null;
  username: string | null;
  user_email: string | null;
  last_error: string | null;
}

// ── 数据存储管理 ──────────────────────────────────────────────

/** 数据存储治理接口：记录补全、封面回填、榜单归档与 genre 词典同步。 */
export const dataStorageApi = {
  getStats: async (): Promise<DataStorageStats> => {
    const response = await apiClient.get<{ success: boolean; data: DataStorageStats }>(
      '/admin/data-storage/stats'
    );
    return response.data;
  },

  getRecords: async (params: DataRecordsQuery = {}): Promise<PaginatedResponse<DataRecord>> => {
    const queryParams = new URLSearchParams();
    if (params.page) queryParams.set('page', params.page.toString());
    if (params.pageSize) queryParams.set('pageSize', params.pageSize.toString());
    if (params.type) queryParams.set('type', params.type);
    if (params.status) queryParams.set('status', params.status);
    if (params.search) queryParams.set('search', params.search);
    if (params.detail) queryParams.set('detail', params.detail);
    if (params.missing) queryParams.set('missing', params.missing);
    if (params.retry) queryParams.set('retry', params.retry);

    const response = await apiClient.get<{ success: boolean; data: PaginatedResponse<DataRecord> }>(
      `/admin/data-storage/records?${queryParams.toString()}`
    );
    return response.data;
  },

  getRecord: async (id: string): Promise<DataRecordDetail> => {
    const response = await apiClient.get<{ success: boolean; data: DataRecordDetail }>(
      `/admin/data-storage/records/${id}`
    );
    return response.data;
  },

  updateRecordStatus: async (id: string, status: DataRecordStatus): Promise<void> => {
    const { updateDataRecordStatusSchema } = await import('@codeseek/shared/schemas/admin');
    const payload = await parseRequest<UpdateDataRecordStatusRequest>(updateDataRecordStatusSchema, { status });
    await apiClient.put(`/admin/data-storage/records/${id}/status`, payload);
  },

  /** 重置源站缺失次数：清零 attempts / transient_failures，清掉耗尽与下次重试时间 */
  resetRecordDetailRetry: async (id: string): Promise<void> => {
    await apiClient.post(`/admin/data-storage/records/${id}/detail/reset`, {});
  },

  /** 单条数据补详情：立即抓取，不等每分钟批次 */
  fetchRecordDetail: async (id: string): Promise<{ ok: boolean; error: string | null }> => {
    const response = await apiClient.post<{
      success: boolean;
      data: { ok: boolean; error: string | null };
    }>(`/admin/data-storage/records/${id}/detail/fetch`, {});
    return response.data;
  },

  deleteRecord: async (id: string): Promise<void> => {
    await apiClient.delete(`/admin/data-storage/records/${id}`);
  },

  cleanup: async (): Promise<{ deleted: number }> => {
    const response = await apiClient.post<{ success: boolean; data: { deleted: number } }>(
      '/admin/data-storage/cleanup',
      {}
    );
    return response.data;
  },

  syncGenreDictionary: async (): Promise<{ updated: number; sections: Record<string, string> }> => {
    const response = await apiClient.post<{
      success: boolean;
      data: { updated: number; sections: Record<string, string> };
    }>('/admin/data-storage/genre-dict/sync', {});
    return response.data;
  },

  getDetailJob: async (params: { scope?: 'progress' } = {}): Promise<JavDetailJobView> => {
    // 运行中的轮询走轻量 scope：只回任务行与开关，不带统计/失败列表
    const query = params.scope === 'progress' ? '?scope=progress' : '';
    const response = await apiClient.get<{ success: boolean; data: JavDetailJobView }>(
      `/admin/data-storage/detail-jobs/current${query}`
    );
    return response.data;
  },

  startDetailJob: async (params: {
    batchSize?: number;
    /** 筛选范围：字段名 / transient（暂时失败）/ absent（源站缺失）/ pending（待补全） */
    missing?: JavDetailJobFilter;
  } = {}): Promise<JavDetailJobView> => {
    const response = await apiClient.post<{ success: boolean; data: JavDetailJobView }>(
      '/admin/data-storage/detail-jobs',
      params
    );
    return response.data;
  },

  stopDetailJob: async (): Promise<JavDetailJobView> => {
    const response = await apiClient.post<{ success: boolean; data: JavDetailJobView }>(
      '/admin/data-storage/detail-jobs/stop',
      {}
    );
    return response.data;
  },

  pauseDetailJob: async (): Promise<JavDetailJobView> => {
    const response = await apiClient.post<{ success: boolean; data: JavDetailJobView }>(
      '/admin/data-storage/detail-jobs/pause',
      {}
    );
    return response.data;
  },

  resumeDetailJob: async (): Promise<JavDetailJobView> => {
    const response = await apiClient.post<{ success: boolean; data: JavDetailJobView }>(
      '/admin/data-storage/detail-jobs/resume',
      {}
    );
    return response.data;
  },

  /** 封面覆盖率、回填开关与最近失败 */
  getCoverStats: async (): Promise<CoverStats> => {
    const response = await apiClient.get<{ success: boolean; data: CoverStats }>(
      '/admin/data-storage/covers/stats'
    );
    return response.data;
  },

  /** 更新封面回填两条通道的开关 / 每轮批次大小，返回最新统计 */
  updateCoverBackfill: async (params: {
    enabled?: boolean;
    hourlyEnabled?: boolean;
    batchSize?: number;
  }): Promise<CoverStats> => {
    const response = await apiClient.put<{ success: boolean; data: CoverStats }>(
      '/admin/data-storage/covers/settings',
      params
    );
    return response.data;
  },

  /** 把失败/缺失封面重新入队，清空重试次数与退避 */
  requeueCoverFailures: async (): Promise<CoverStats> => {
    const response = await apiClient.post<{ success: boolean; data: CoverStats }>(
      '/admin/data-storage/covers/requeue',
      {}
    );
    return response.data;
  },

  getRankingArchiveMeta: async (): Promise<RankingArchiveMeta> => {
    const response = await apiClient.get<{ success: boolean; data: RankingArchiveMeta }>(
      '/admin/data-storage/rankings/meta'
    );
    return response.data;
  },

  getRankingArchiveSnapshots: async (
    params: RankingArchiveQuery = {}
  ): Promise<PaginatedResponse<RankingArchiveSnapshot>> => {
    const query = new URLSearchParams();
    if (params.listType) query.set('listType', params.listType);
    if (params.section) query.set('section', params.section);
    if (params.year) query.set('year', String(params.year));
    if (params.cycleKey) query.set('cycleKey', params.cycleKey);
    if (params.page) query.set('page', String(params.page));
    if (params.pageSize) query.set('pageSize', String(params.pageSize));

    const response = await apiClient.get<{
      success: boolean;
      data: PaginatedResponse<RankingArchiveSnapshot>;
    }>(`/admin/data-storage/rankings/snapshots?${query.toString()}`);
    return response.data;
  },

  getRankingArchiveEntries: async (
    params: RankingArchiveQuery = {}
  ): Promise<PaginatedResponse<RankingArchiveEntry>> => {
    const query = new URLSearchParams();
    if (params.listType) query.set('listType', params.listType);
    if (params.section) query.set('section', params.section);
    if (params.year) query.set('year', String(params.year));
    if (params.snapshotKey) query.set('snapshotKey', params.snapshotKey);
    if (params.cycleKey) query.set('cycleKey', params.cycleKey);
    if (params.search) query.set('search', params.search);
    if (params.page) query.set('page', String(params.page));
    if (params.pageSize) query.set('pageSize', String(params.pageSize));

    const response = await apiClient.get<{
      success: boolean;
      data: PaginatedResponse<RankingArchiveEntry>;
    }>(`/admin/data-storage/rankings/entries?${query.toString()}`);
    return response.data;
  },
};

/**
 * R2 管理看板：R2 真实对象与账本/业务引用的对账、对象浏览、扫描与回收。
 *
 * 与 dataStorageApi 分开：这里的读接口大多带 no-store，且回收是不可逆操作，
 * 混在一起容易在调用处误用。
 */
export const r2AdminApi = {
  getStats: async (): Promise<R2DashboardStats> => {
    const response = await apiClient.get<{ success: boolean; data: R2DashboardStats }>(
      '/admin/r2/stats'
    );
    return response.data;
  },

  getScanState: async (): Promise<{
    status: R2ScanStatus;
    pagesDone: number;
    objectsSeen: number;
    skippedKeys: number;
    startedAt: number | null;
    completedAt: number | null;
    nextScanAt: number;
    trigger: string;
    lastError: string | null;
  }> => {
    const response = await apiClient.get<{
      success: boolean;
      data: {
        status: R2ScanStatus;
        pagesDone: number;
        objectsSeen: number;
        skippedKeys: number;
        startedAt: number | null;
        completedAt: number | null;
        nextScanAt: number;
        trigger: string;
        lastError: string | null;
      };
    }>('/admin/r2/scan/state');
    return response.data;
  },

  /** 立即扫描：后端会当场推进一个分片（1-5 页），返回本轮进度 */
  triggerScan: async (): Promise<{
    tick: { ran: boolean; pages: number; objects: number; done: boolean };
    state: unknown;
  }> => {
    const response = await apiClient.post<{
      success: boolean;
      data: { tick: { ran: boolean; pages: number; objects: number; done: boolean }; state: unknown };
    }>('/admin/r2/scan', {});
    return response.data;
  },

  /** 对象分页；后端只在第一页算总数，total 可能为 null，调用方沿用上一次的值 */
  getObjects: async (query: R2ObjectsQuery = {}): Promise<R2ObjectsPage> => {
    const params = new URLSearchParams();
    if (query.page) params.set('page', String(query.page));
    if (query.pageSize) params.set('pageSize', String(query.pageSize));
    if (query.namespace) params.set('namespace', query.namespace);
    if (query.registered) params.set('registered', query.registered);
    if (query.status) params.set('status', query.status);
    if (query.minAgeDays) params.set('minAgeDays', String(query.minAgeDays));
    if (query.sort) params.set('sort', query.sort);

    const response = await apiClient.get<{ success: boolean; data: R2ObjectsPage }>(
      `/admin/r2/objects?${params.toString()}`
    );
    return response.data;
  },

  /** 预览可回收对象：只统计，不删除 */
  previewReclaim: async (params: {
    scope: R2ReclaimScope;
    days: number;
    namespace?: string;
  }): Promise<R2ReclaimPreview> => {
    const response = await apiClient.post<{ success: boolean; data: R2ReclaimPreview }>(
      '/admin/r2/reclaim/preview',
      params
    );
    return response.data;
  },

  /** 执行回收：需要超级管理员；删除后对象由代理在下次访问时自动重建 */
  reclaim: async (params: {
    scope: R2ReclaimScope;
    days: number;
    namespace?: string;
    limit?: number;
  }): Promise<R2ReclaimResult> => {
    const response = await apiClient.post<{ success: boolean; data: R2ReclaimResult }>(
      '/admin/r2/reclaim',
      params
    );
    return response.data;
  },
};

export interface JavdbSessionStatus {
  configured: boolean;
  disabled: boolean;
  updatedAt: number | null;
  expiresAt: number | null;
}

/** JavDB 网页会话：管理后台查看状态、生成一次性上传码、清除会话。 */
export const javdbSessionApi = {
  getStatus: async (): Promise<JavdbSessionStatus> => {
    const response = await apiClient.get<{ success: boolean; data: JavdbSessionStatus }>(
      '/admin/javdb-session'
    );
    return response.data;
  },

  createUploadToken: async (): Promise<{ token: string; expiresAt: number }> => {
    const response = await apiClient.post<{
      success: boolean;
      data: { token: string; expiresAt: number };
    }>('/admin/javdb-session/token', {});
    return response.data;
  },

  clear: async (): Promise<void> => {
    await apiClient.delete<{ success: boolean }>('/admin/javdb-session', undefined);
  },

  probe: async (): Promise<JavdbProbeResult> => {
    const response = await apiClient.post<{ success: boolean; data: JavdbProbeResult }>(
      '/admin/javdb-session/probe',
      {}
    );
    return response.data;
  },

  listLogs: async (params: {
    page?: number;
    pageSize?: number;
    job?: string;
    status?: string;
  } = {}): Promise<JavdbSyncLogPage> => {
    const query = new URLSearchParams();
    if (params.page) query.set('page', String(params.page));
    if (params.pageSize) query.set('pageSize', String(params.pageSize));
    if (params.job) query.set('job', params.job);
    if (params.status) query.set('status', params.status);
    const response = await apiClient.get<{ success: boolean; data: JavdbSyncLogPage }>(
      `/admin/javdb-session/logs?${query.toString()}`
    );
    return response.data;
  },

  getLog: async (id: number): Promise<JavdbSyncLogDetail> => {
    const response = await apiClient.get<{ success: boolean; data: JavdbSyncLogDetail }>(
      `/admin/javdb-session/logs/${id}`
    );
    return response.data;
  },

  trigger: async (job: JavdbSyncJob): Promise<void> => {
    await apiClient.post<{ success: boolean }>('/admin/javdb-session/sync', { job });
  },

  /** 直接保存从浏览器复制的 Cookie 请求头，无需本机脚本 */
  saveCookie: async (cookie: string): Promise<void> => {
    await apiClient.post<{ success: boolean }>('/admin/javdb-session/cookie', { cookie });
  },
};

export type JavdbSyncJob =
  | 'censored-week'
  | 'censored-month'
  | 'uncensored-week'
  | 'uncensored-month'
  | 'top250'
  | 'upcoming';

export interface JavdbSyncLogRow {
  id: number;
  job: string;
  status: string;
  started_at: number;
  finished_at: number | null;
  duration_ms: number | null;
  items: number;
  message: string | null;
}

export interface JavdbSyncLogDetail extends JavdbSyncLogRow {
  detail: unknown;
}

export interface JavdbSyncLogPage {
  items: JavdbSyncLogRow[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface JavdbProbeResult {
  status: number;
  bytes: number;
  itemCount: number;
  durationMs: number;
  blocked: boolean;
  error?: string;
}
