/**
 * 管理后台分析子路由：分析事件统计/列表、看板概览、趋势与用户行为分析。
 */
import { Hono } from 'hono';
import { Env } from '@/types';
import { success, error } from '@/utils';
import { cached } from '@/utils/cache';
import { CONFIG } from '@/constants';
import { adminEventSchema, adminActionSchema } from '@/utils/validators';
import { getPaginationConfig } from './shared';
import {
  countAnalyticsEventsSince,
  listAnalyticsEventsByType,
  listAnalyticsDailyEvents,
  countAnalyticsUniqueUsers,
  countAnalyticsUniqueSessions,
  listAnalyticsTopReferers,
  listAnalyticsHourlyDistribution,
  countAnalyticsEvents,
  listAnalyticsEvents,
  getDashboardOverviewSnapshot,
  listUserRegistrationsByDay,
  listDailyLoginStats,
  listDailySearches,
  listDailyActiveUsers,
  listUserActionTypes,
  listTopActiveUsers,
  listHourlyActivity,
  listWeeklyActivity,
} from '@/repositories/admin-repository';

export const adminAnalyticsRoutes = new Hono<{ Bindings: Env }>();

/**
 * 获取分析事件统计
 * GET /api/admin/analytics/stats
 */
adminAnalyticsRoutes.get('/analytics/stats', async (c) => {
  const days = parseInt(c.req.query('days') || '7');

  try {
    const now = Date.now();
    const startTime = now - days * CONFIG.Stats.DAY_IN_MS;

    const totalEvents = await countAnalyticsEventsSince(c.env.DB, startTime);

    const eventsByType = await listAnalyticsEventsByType(c.env.DB, startTime);

    const dailyEvents = await listAnalyticsDailyEvents(c.env.DB, startTime);

    const uniqueUsers = await countAnalyticsUniqueUsers(c.env.DB, startTime);

    const uniqueSessions = await countAnalyticsUniqueSessions(c.env.DB, startTime);

    const topReferers = await listAnalyticsTopReferers(c.env.DB, startTime);

    const hourlyDistribution = await listAnalyticsHourlyDistribution(c.env.DB, startTime);

    return c.json(success({
      totalEvents,
      uniqueUsers,
      uniqueSessions,
      eventsByType: eventsByType,
      dailyEvents: dailyEvents,
      topReferers: topReferers,
      hourlyDistribution: hourlyDistribution,
      period: { days, startTime },
    }));
  } catch (err) {
    console.error('Get analytics stats error:', err);
    return c.json(error('SERVER_ERROR', '获取分析统计失败'), 500);
  }
});

/**
 * 获取分析事件列表
 * GET /api/admin/analytics/events
 */
adminAnalyticsRoutes.get('/analytics/events', async (c) => {
  const page = Math.max(1, parseInt(c.req.query('page') || '1', 10) || 1);
  const { defaultPageSize, maxPageSize } = getPaginationConfig();
  const pageSize = Math.min(Math.max(1, parseInt(c.req.query('pageSize') || String(defaultPageSize), 10) || defaultPageSize), maxPageSize);
  const eventType = c.req.query('eventType');
  const userId = c.req.query('userId');
  const days = parseInt(c.req.query('days') || '7'); // 默认查询最近7天，避免全表扫描

  try {
    const startTime = Date.now() - days * CONFIG.Stats.DAY_IN_MS;

    const total = await countAnalyticsEvents(c.env.DB, { startTime, eventType, userId });

    const events = await listAnalyticsEvents(c.env.DB, {
      startTime,
      eventType,
      userId,
      limit: pageSize,
      offset: (page - 1) * pageSize,
    });

    return c.json(success({
      events: events.map((e) => {
        // 事件载荷列名是 event_data；schema 校验失败时按行原样兜底，避免整表显示为「-」
        const result = adminEventSchema.safeParse(e);
        const event = result.success
          ? result.data
          : (e as { id: string; user_id?: string; event_type: string; event_data?: string; ip_address?: string; user_agent?: string; session_id?: string; referer?: string; created_at: number });
        const rawData = (event as { event_data?: string | null }).event_data;
        return {
          id: event.id,
          userId: event.user_id,
          username: (e as Record<string, unknown>).username,
          sessionId: event.session_id,
          eventType: event.event_type,
          eventData: rawData ? (() => { try { return JSON.parse(rawData); } catch { return {}; } })() : {},
          ipAddress: event.ip_address,
          userAgent: event.user_agent,
          referer: event.referer,
          createdAt: event.created_at,
        };
      }),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    }));
  } catch (err) {
    console.error('Get analytics events error:', err);
    return c.json(error('SERVER_ERROR', '获取分析事件失败'), 500);
  }
});

/**
 * 获取看板概览数据
 * GET /api/admin/dashboard/overview
 */
adminAnalyticsRoutes.get('/dashboard/overview', async (c) => {
  try {
    const now = Date.now();
    const oneDayAgo = now - CONFIG.Stats.DAY_IN_MS;
    const oneWeekAgo = now - CONFIG.Stats.WEEK_IN_MS;
    const oneMonthAgo = now - CONFIG.Stats.MONTH_IN_MS;

    // 10 条聚合查询合并为 1 个 db.batch 往返，并做 30s 进程内缓存：看板会自动轮询刷新。
    const overview = await cached('admin:dashboard:overview', 30_000, () =>
      getDashboardOverviewSnapshot(c.env.DB, { oneDayAgo, oneWeekAgo, oneMonthAgo, now })
    );
    const {
      userStats,
      sessionStats,
      actionStats,
      analyticsStats,
      sourceStats,
      searchStats,
      loginStats,
      communityStats,
      recentActions,
      activeUsersToday,
    } = overview;

    return c.json(success({
      users: {
        total: userStats?.total || 0,
        active: userStats?.active || 0,
        newToday: userStats?.new_today || 0,
        newWeek: userStats?.new_week || 0,
        newMonth: userStats?.new_month || 0,
        activeToday: activeUsersToday,
      },
      sessions: {
        total: sessionStats?.total || 0,
        active: sessionStats?.active || 0,
        uniqueUsers: sessionStats?.unique_users || 0,
      },
      actions: {
        total: actionStats?.total || 0,
        uniqueUsers: actionStats?.unique_users || 0,
        today: actionStats?.today || 0,
        week: actionStats?.week || 0,
      },
      analytics: {
        total: analyticsStats?.total || 0,
        uniqueUsers: analyticsStats?.unique_users || 0,
        uniqueSessions: analyticsStats?.unique_sessions || 0,
        today: analyticsStats?.today || 0,
        week: analyticsStats?.week || 0,
      },
      sources: {
        total: sourceStats?.total || 0,
        active: sourceStats?.active || 0,
        totalUsage: sourceStats?.total_usage || 0,
      },
      searches: {
        total: searchStats?.total || 0,
        uniqueUsers: searchStats?.unique_users || 0,
        today: searchStats?.today || 0,
        week: searchStats?.week || 0,
      },
      logins: {
        successToday: loginStats?.success || 0,
        failedToday: loginStats?.failed || 0,
      },
      community: {
        posts: communityStats?.posts || 0,
        reviews: communityStats?.reviews || 0,
        pendingReports: communityStats?.pending_reports || 0,
      },
      recentActions: recentActions.map((a) => {
        try {
          const result = adminActionSchema.safeParse(a);
          const action = result.success ? result.data : a as { id: string; user_id?: string; action: string; data?: string; ip_address?: string; user_agent?: string; created_at: number };
          return {
            action: action.action,
            data: action.data ? (() => { try { return JSON.parse(action.data); } catch { return {}; } })() : {},
            createdAt: action.created_at,
            username: (a as Record<string, unknown>).username || '匿名',
          };
        } catch (parseError) {
          console.error('Parse recent action error:', parseError, a);
          return null;
        }
      }).filter(Boolean),
    }));
  } catch (err) {
    console.error('Get dashboard overview error:', err);
    return c.json(error('SERVER_ERROR', '获取看板概览失败'), 500);
  }
});

/**
 * 获取趋势数据
 * GET /api/admin/dashboard/trends
 */
adminAnalyticsRoutes.get('/dashboard/trends', async (c) => {
  const days = parseInt(c.req.query('days') || '7');

  try {
    const now = Date.now();
    const startTime = now - days * CONFIG.Stats.DAY_IN_MS;

    const userRegistrations = await listUserRegistrationsByDay(c.env.DB, startTime);

    const dailyLogins = await listDailyLoginStats(c.env.DB, startTime);

    const dailySearches = await listDailySearches(c.env.DB, startTime);

    const dailyAnalytics = await listAnalyticsDailyEvents(c.env.DB, startTime);

    const dailyActiveUsers = await listDailyActiveUsers(c.env.DB, startTime);

    return c.json(success({
      userRegistrations: userRegistrations,
      dailyLogins: dailyLogins,
      dailySearches: dailySearches,
      dailyAnalytics: dailyAnalytics,
      dailyActiveUsers: dailyActiveUsers,
      period: { days, startTime },
    }));
  } catch (err) {
    console.error('Get trends error:', err);
    return c.json(error('SERVER_ERROR', '获取趋势数据失败'), 500);
  }
});

/**
 * 获取用户行为分析
 * GET /api/admin/dashboard/user-behavior
 */
adminAnalyticsRoutes.get('/dashboard/user-behavior', async (c) => {
  const days = parseInt(c.req.query('days') || '7');

  try {
    const now = Date.now();
    const startTime = now - days * CONFIG.Stats.DAY_IN_MS;

    const actionsByType = await listUserActionTypes(c.env.DB, startTime);

    const topActiveUsers = await listTopActiveUsers(c.env.DB, startTime);

    const hourlyActivity = await listHourlyActivity(c.env.DB, startTime);

    const weeklyActivity = await listWeeklyActivity(c.env.DB, startTime);

    return c.json(success({
      actionsByType: actionsByType,
      topActiveUsers: topActiveUsers,
      hourlyActivity: hourlyActivity,
      weeklyActivity: weeklyActivity,
      period: { days, startTime },
    }));
  } catch (err) {
    console.error('Get user behavior error:', err);
    return c.json(error('SERVER_ERROR', '获取用户行为分析失败'), 500);
  }
});
