/**
 * 管理后台会话子路由：会话统计、会话列表与强制终止。
 */
import { Hono } from 'hono';
import { Env, JwtPayload } from '@/types';
import { success, error, logUserAction } from '@/utils';
import { CONFIG } from '@/constants';
import { checkIsSuperAdmin } from '@/middleware/auth';
import { adminSessionSchema } from '@/utils/validators';
import { getPaginationConfig } from './shared';
import {
  countAllSessions,
  getActiveSessionStats,
  countRecentlyActiveSessions,
  countSessionsSince,
  listDeviceDistribution,
  countSessions,
  listSessions,
  findSessionWithUserAndRole,
  deleteSessionById,
  findUserRolePriority,
} from '@/repositories/admin-repository';

export const adminSessionRoutes = new Hono<{ Bindings: Env }>();

/**
 * 获取会话统计概览
 * GET /api/admin/sessions/stats
 */
adminSessionRoutes.get('/sessions/stats', async (c) => {
  try {
    const now = Date.now();
    const oneDayAgo = now - CONFIG.Stats.DAY_IN_MS;
    const oneHourAgo = now - CONFIG.Stats.HOUR_IN_MS;

    const total = await countAllSessions(c.env.DB);

    const activeStats = await getActiveSessionStats(c.env.DB, now);

    const recentActive = await countRecentlyActiveSessions(c.env.DB, { oneHourAgo, now });

    const todaySessions = await countSessionsSince(c.env.DB, oneDayAgo);

    const topDevices = await listDeviceDistribution(c.env.DB, now);

    return c.json(success({
      total,
      active: activeStats?.active || 0,
      uniqueUsers: activeStats?.unique_users || 0,
      recentlyActive: recentActive,
      todaySessions,
      deviceDistribution: topDevices,
    }));
  } catch (err) {
    console.error('Get sessions stats error:', err);
    return c.json(error('SERVER_ERROR', '获取会话统计失败'), 500);
  }
});

/**
 * 获取所有会话列表
 * GET /api/admin/sessions
 */
adminSessionRoutes.get('/sessions', async (c) => {
  const page = Math.max(1, parseInt(c.req.query('page') || '1', 10) || 1);
  const { defaultPageSize, maxPageSize } = getPaginationConfig();
  const pageSize = Math.min(Math.max(1, parseInt(c.req.query('pageSize') || String(defaultPageSize), 10) || defaultPageSize), maxPageSize);
  const userId = c.req.query('userId');
  const status = c.req.query('status');

  try {
    const filterNow = Date.now();

    const total = await countSessions(c.env.DB, { userId, status, now: filterNow });

    const sessions = await listSessions(c.env.DB, {
      userId,
      status,
      now: filterNow,
      limit: pageSize,
      offset: (page - 1) * pageSize,
    });

    const now = Date.now();

    return c.json(success({
      sessions: sessions.map((s) => {
        const result = adminSessionSchema.safeParse(s);
        const session = result.success ? result.data : s as { id: string; user_id: string; ip_address?: string; user_agent?: string; created_at: number; last_activity: number; expires_at: number };
        return {
          id: session.id,
          userId: session.user_id,
          username: (s as Record<string, unknown>).username as string,
          email: (s as Record<string, unknown>).email as string,
          ipAddress: session.ip_address,
          userAgent: session.user_agent,
          createdAt: session.created_at,
          lastActivity: session.last_activity,
          expiresAt: session.expires_at,
          isActive: session.expires_at > now,
          expiresInSeconds: Math.max(0, Math.floor((session.expires_at - now) / 1000)),
        };
      }),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    }));
  } catch (err) {
    console.error('Get sessions error:', err);
    return c.json(error('SERVER_ERROR', '获取会话列表失败'), 500);
  }
});

/**
 * 强制终止会话
 * DELETE /api/admin/sessions/:id
 *
 * 权限规则：
 * - 超级管理员：可以终止任意用户的会话
 * - 管理员：只能终止普通用户的会话，不能终止管理员或超级管理员的会话
 */
adminSessionRoutes.delete('/sessions/:id', async (c) => {
  const sessionId = c.req.param('id');
  const adminUser = c.get('user') as JwtPayload;

  try {
    // 获取会话信息和用户角色
    const session = await findSessionWithUserAndRole(c.env.DB, sessionId);

    if (!session) {
      return c.json(error('NOT_FOUND', '会话不存在'), 404);
    }

    // 仓储返回通用行，这里只取权限判断与审计用到的字段
    const sessionInfo = session as {
      user_id?: string;
      username?: string;
      role_name?: string;
      priority?: number;
    };

    // 优先级低于自己的用户可直接操作；同级或更高只有超级管理员才能操作
    const adminRole = await findUserRolePriority(c.env.DB, adminUser.userId);
    const adminPriority = adminRole?.priority || 10;
    const targetPriority = sessionInfo.priority || 10;

    // 权限隔离：管理员只能终止优先级低于自己的用户的会话
    if (targetPriority >= adminPriority) {
      const isSuperAdmin = await checkIsSuperAdmin(c);
      if (!isSuperAdmin) {
        return c.json(error('FORBIDDEN', '无法终止同级或更高级别用户的会话'), 403);
      }
    }

    // 不能终止自己的会话（防止误操作）
    if (sessionInfo.user_id === adminUser.userId) {
      return c.json(error('FORBIDDEN', '不能终止自己的会话'), 403);
    }

    await deleteSessionById(c.env.DB, sessionId);

    await logUserAction(c.env, adminUser.userId, 'admin_terminate_session', {
      sessionId,
      targetUserId: sessionInfo.user_id,
      targetUsername: sessionInfo.username,
      targetRole: sessionInfo.role_name,
    }, c);

    return c.json(success(null, '会话已终止'));
  } catch (err) {
    console.error('Terminate session error:', err);
    return c.json(error('SERVER_ERROR', '终止会话失败'), 500);
  }
});
