/**
 * 管理后台用户与角色子路由：角色列表、用户列表/详情、角色与状态变更、活跃排名。
 *
 * 挂载点：父级 adminRoutes 已套 authMiddleware + adminMiddleware。
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { Env, JwtPayload } from '@/types';
import { success, error, logUserAction } from '@/utils';
import { CONFIG } from '@/constants';
import { checkIsSuperAdmin } from '@/middleware/auth';
import { validateBody, schemas } from '@/validation';
import { getPaginationConfig } from './shared';
import {
  listRoles,
  findRoleById,
  getUserStats,
  countActiveUsersSince,
  listRoleUserDistribution,
  listUsers,
  findUserDetailById,
  listUserRecentSessions,
  countUserFavorites,
  countUserSearchHistory,
  listUserRecentActions,
  findUserRoleRef,
  updateUserRole,
  deleteUserSessions,
  updateUserStatus,
  findUserRolePriority,
  findUserRoleAndPriority,
  queryActivityRanking,
  countFeedbackSince,
} from '@/repositories/admin-repository';

export const adminUserRoutes = new Hono<{ Bindings: Env }>();

/**
 * 获取角色列表
 * GET /api/admin/roles
 */
adminUserRoutes.get('/roles', async (c) => {
  try {
    const roles = await listRoles(c.env.DB);

    return c.json(success({
      roles: roles.map(r => ({
        id: r.id,
        name: r.name,
        displayName: r.display_name,
        description: r.description,
        isSystem: r.is_system === 1,
        priority: r.priority,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      })),
    }));
  } catch (err) {
    console.error('Get roles error:', err);
    return c.json(error('SERVER_ERROR', '获取角色列表失败'), 500);
  }
});

/**
 * 获取用户统计概览
 * GET /api/admin/users/stats
 */
adminUserRoutes.get('/users/stats', async (c) => {
  try {
    const now = Date.now();
    const oneDayAgo = now - CONFIG.Stats.DAY_IN_MS;
    const oneWeekAgo = now - CONFIG.Stats.WEEK_IN_MS;
    const oneMonthAgo = now - CONFIG.Stats.MONTH_IN_MS;

    const userStats = await getUserStats(c.env.DB, { oneDayAgo, oneWeekAgo, oneMonthAgo });

    const activeToday = await countActiveUsersSince(c.env.DB, oneDayAgo);

    const roleDistribution = await listRoleUserDistribution(c.env.DB);

    return c.json(success({
      total: userStats?.total || 0,
      active: userStats?.active || 0,
      inactive: userStats?.inactive || 0,
      verified: userStats?.verified || 0,
      newToday: userStats?.new_today || 0,
      newWeek: userStats?.new_week || 0,
      newMonth: userStats?.new_month || 0,
      activeToday: activeToday,
      roleDistribution: roleDistribution,
    }));
  } catch (err) {
    console.error('Get users stats error:', err);
    return c.json(error('SERVER_ERROR', '获取用户统计失败'), 500);
  }
});

/**
 * 获取用户列表
 * GET /api/admin/users
 */
adminUserRoutes.get('/users', async (c) => {
  const page = Math.max(1, parseInt(c.req.query('page') || '1', 10) || 1);
  const { defaultPageSize, maxPageSize } = getPaginationConfig();
  const pageSize = Math.min(Math.max(1, parseInt(c.req.query('pageSize') || String(defaultPageSize), 10) || defaultPageSize), maxPageSize);
  const search = c.req.query('search');
  const status = c.req.query('status');
  const roleId = c.req.query('roleId');

  try {
    const { total, rows: users } = await listUsers(c.env.DB, {
      search,
      status,
      roleId,
      limit: pageSize,
      offset: (page - 1) * pageSize,
    });

    return c.json(success({
      users: users.map(u => ({
        id: u.id,
        username: u.username,
        email: u.email,
        isActive: u.is_active === 1,
        emailVerified: u.email_verified === 1,
        loginCount: u.login_count,
        createdAt: u.created_at,
        lastLogin: u.last_login,
        role: u.role_name || 'user',
        roleDisplayName: u.role_display_name || '普通用户',
      })),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    }));
  } catch (err) {
    console.error('Get users error:', err);
    return c.json(error('SERVER_ERROR', '获取用户列表失败'), 500);
  }
});

/**
 * 获取用户详情
 * GET /api/admin/users/:id
 */
adminUserRoutes.get('/users/:id', async (c) => {
  const userId = c.req.param('id');

  try {
    const user = await findUserDetailById(c.env.DB, userId);

    if (!user) {
      return c.json(error('NOT_FOUND', '用户不存在'), 404);
    }

    const sessions = await listUserRecentSessions(c.env.DB, userId);

    const favoritesCount = await countUserFavorites(c.env.DB, userId);

    const historyCount = await countUserSearchHistory(c.env.DB, userId);

    const recentActions = await listUserRecentActions(c.env.DB, userId);

    return c.json(success({
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        isActive: user.is_active === 1,
        emailVerified: user.email_verified === 1,
        loginCount: user.login_count,
        createdAt: user.created_at,
        lastLogin: user.last_login,
        settings: (() => { try { return JSON.parse(user.settings || '{}'); } catch { return {}; } })(),
        role: user.role_name || 'user',
        roleDisplayName: user.role_display_name || '普通用户',
      },
      stats: {
        favoritesCount: favoritesCount,
        historyCount: historyCount,
        activeSessions: sessions.length,
        // 累计登录次数读 users.login_count；recentActions 只有最近 20 条，不能用来统计
        totalLoginCount: user.login_count,
        totalSearchCount: historyCount,
      },
      recentSessions: sessions,
      recentActions: recentActions,
    }));
  } catch (err) {
    console.error('Get user detail error:', err);
    return c.json(error('SERVER_ERROR', '获取用户详情失败'), 500);
  }
});

/**
 * 更新用户角色
 * PUT /api/admin/users/:id/role
 *
 * 权限规则：
 * - 只有超级管理员可以修改用户角色
 * - 管理员无权修改任何用户角色
 */
adminUserRoutes.put('/users/:id/role', validateBody(schemas.admin.updateUserRole), async (c) => {
  const userId = c.req.param('id');
  const body = c.get('validatedBody') as z.infer<typeof schemas.admin.updateUserRole>;
  const { roleId } = body;
  const adminUser = c.get('user') as JwtPayload;

  const isSuperAdmin = await checkIsSuperAdmin(c);
  if (!isSuperAdmin) {
    return c.json(error('FORBIDDEN', '只有超级管理员可以修改用户角色'), 403);
  }

  try {
    const role = await findRoleById(c.env.DB, roleId);

    if (!role) {
      return c.json(error('NOT_FOUND', '角色不存在'), 404);
    }

    const user = await findUserRoleRef(c.env.DB, userId);

    if (!user) {
      return c.json(error('NOT_FOUND', '用户不存在'), 404);
    }

    await updateUserRole(c.env.DB, { userId, roleId, now: Date.now() });

    // 旧 token 中的角色声明仍然有效，必须清会话强制重新登录
    await deleteUserSessions(c.env.DB, userId);

    await logUserAction(c.env, adminUser.userId, 'admin_update_user_role', {
      targetUserId: userId,
      targetUsername: user.username,
      oldRole: user.role_id,
      newRole: roleId,
    }, c);

    return c.json(success({ roleId, roleName: role.display_name }, '角色已更新，用户需要重新登录'));
  } catch (err) {
    console.error('Update user role error:', err);
    return c.json(error('SERVER_ERROR', '更新角色失败'), 500);
  }
});

/**
 * 用户活跃度排名
 * GET /api/admin/activity-ranking?period=today|week|month|all&limit=20
 *
 * 数据口径：
 * - 搜索数：user_search_history
 * - 收藏数：user_favorites
 * - 关注数：user_follows（关注女优 / 实体）
 * - 登录数：user_actions 中 action = login
 * - 反馈数：user_feedback，仅作概览展示，不参与计分
 * - 综合活跃分 = 搜索×2 + 收藏×3 + 关注×3 + 登录×1
 * - "当天"按北京时间（UTC+8）自然日计算，其余为滚动窗口
 * - 一次返回 综合/搜索/收藏/关注 四个榜单，前端切换维度无需重复请求
 */
adminUserRoutes.get('/activity-ranking', async (c) => {
  const { defaultPageSize, maxPageSize } = getPaginationConfig();
  const limit = Math.min(Math.max(parseInt(c.req.query('limit') || String(defaultPageSize)), 1), maxPageSize);
  const period = c.req.query('period') || 'week';

  if (!['today', 'week', 'month', 'all'].includes(period)) {
    return c.json(error('VALIDATION_ERROR', '无效的时间范围'), 400);
  }

  // 综合活跃分权重（同步暴露给前端用于展示计算规则）
  const SCORE_WEIGHTS = { search: 2, favorite: 3, follow: 3, login: 1 };

  try {
    const now = Date.now();
    let startTime: number;
    if (period === 'today') {
      // 北京时间（UTC+8）当天 00:00 对应的 UTC 时间戳
      const SH_OFFSET = 8 * CONFIG.Stats.HOUR_IN_MS;
      startTime = Math.floor((now + SH_OFFSET) / CONFIG.Stats.DAY_IN_MS) * CONFIG.Stats.DAY_IN_MS - SH_OFFSET;
    } else if (period === 'week') {
      startTime = now - 7 * CONFIG.Stats.DAY_IN_MS;
    } else if (period === 'month') {
      startTime = now - 30 * CONFIG.Stats.DAY_IN_MS;
    } else {
      startTime = 0;
    }

    const [rows, totalFeedback] = await Promise.all([
      queryActivityRanking(c.env.DB, { startTime }),
      countFeedbackSince(c.env.DB, startTime),
    ]);

    interface Entry {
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

    const entries: Entry[] = rows.map((r) => ({
      rank: 0,
      userId: r.id,
      username: r.username,
      email: r.email,
      roleDisplayName: r.role_display_name || '普通用户',
      isActive: r.is_active === 1,
      searches: r.searches || 0,
      favorites: r.favorites || 0,
      follows: r.follows || 0,
      logins: r.logins || 0,
      score:
        (r.searches || 0) * SCORE_WEIGHTS.search +
        (r.favorites || 0) * SCORE_WEIGHTS.favorite +
        (r.follows || 0) * SCORE_WEIGHTS.follow +
        (r.logins || 0) * SCORE_WEIGHTS.login,
      lastActiveAt: r.last_active_at || 0,
    }));

    const rankBy = (key: 'score' | 'searches' | 'favorites' | 'follows'): Entry[] =>
      [...entries]
        .sort((a, b) => (b[key] as number) - (a[key] as number) || a.username.localeCompare(b.username))
        .slice(0, limit)
        .map((e, i) => ({ ...e, rank: i + 1 }));

    return c.json(success({
      period,
      startTime,
      weights: SCORE_WEIGHTS,
      summary: {
        activeUsers: entries.length,
        totalSearches: entries.reduce((s, e) => s + e.searches, 0),
        totalFavorites: entries.reduce((s, e) => s + e.favorites, 0),
        totalFollows: entries.reduce((s, e) => s + e.follows, 0),
        totalLogins: entries.reduce((s, e) => s + e.logins, 0),
        totalFeedback,
      },
      rankings: {
        overall: rankBy('score'),
        search: rankBy('searches'),
        favorite: rankBy('favorites'),
        follow: rankBy('follows'),
      },
    }));
  } catch (err) {
    console.error('Get activity ranking error:', err);
    return c.json(error('SERVER_ERROR', '获取活跃排名失败'), 500);
  }
});

/**
 * 更新用户状态
 * PUT /api/admin/users/:id/status
 *
 * 权限规则：
 * - 超级管理员：可以禁用/启用任意用户（包括其他超级管理员）
 * - 管理员：只能禁用/启用普通用户，不能操作管理员或超级管理员
 */
adminUserRoutes.put('/users/:id/status', validateBody(schemas.admin.updateUserStatus), async (c) => {
  const userId = c.req.param('id');
  const body = c.get('validatedBody') as z.infer<typeof schemas.admin.updateUserStatus>;
  const { isActive, reason } = body;
  const adminUser = c.get('user') as JwtPayload;

  try {
    // 优先级低于自己的用户可直接操作；同级或更高只有超级管理员才能操作
    const adminRole = await findUserRolePriority(c.env.DB, adminUser.userId);
    const adminPriority = adminRole?.priority || 10;

    const user = await findUserRoleAndPriority(c.env.DB, userId);

    if (!user) {
      return c.json(error('NOT_FOUND', '用户不存在'), 404);
    }

    const targetPriority = user.priority || 10;

    // 权限隔离：管理员只能操作优先级低于自己的用户
    // 超级管理员(priority=100) 可以操作所有人
    // 管理员(priority=50) 只能操作普通用户(priority=10)
    if (targetPriority >= adminPriority) {
      // 目标用户优先级 >= 当前管理员优先级，需要检查是否为超级管理员
      const isSuperAdmin = await checkIsSuperAdmin(c);
      if (!isSuperAdmin) {
        return c.json(error('FORBIDDEN', '无法操作同级或更高级别的用户'), 403);
      }
    }

    // 自我保护：不能禁用自己
    if (userId === adminUser.userId && !isActive) {
      return c.json(error('FORBIDDEN', '不能禁用自己'), 403);
    }

    await updateUserStatus(c.env.DB, { userId, isActive, now: Date.now() });

    if (!isActive) {
      await deleteUserSessions(c.env.DB, userId);
    }

    await logUserAction(c.env, adminUser.userId, 'admin_update_user_status', {
      targetUserId: userId,
      targetUsername: user.username,
      targetRole: user.role_name,
      isActive,
      reason,
    }, c);

    return c.json(success(null, isActive ? '用户已启用' : '用户已禁用'));
  } catch (err) {
    console.error('Update user status error:', err);
    return c.json(error('SERVER_ERROR', '更新用户状态失败'), 500);
  }
});
