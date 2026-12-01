/**
 * 管理后台日志与数据清理子路由：行为日志统计/列表、清理目标预览与手动清理。
 */
import { Hono } from 'hono';
import { Env, JwtPayload } from '@/types';
import { success, error, logUserAction } from '@/utils';
import { CONFIG, DB_CONFIG_KEYS } from '@/constants';
import { ConfigService } from '@/services';
import { checkIsSuperAdmin } from '@/middleware/auth';
import { validateBody, schemas } from '@/validation';
import { getPaginationConfig } from './shared';
import { countCleanupTarget, getCleanupTargets, runCleanupTarget } from '@/services/data-retention';
import {
  countUserActions,
  countUserActionsSince,
  countDistinctUsersSince,
  listActionsByType,
  getLoginActionStats,
  countActionLogs,
  listActionLogs,
} from '@/repositories/admin-repository';

export const adminLogRoutes = new Hono<{ Bindings: Env }>();

/**
 * 获取行为日志统计概览
 * GET /api/admin/logs/stats
 */
adminLogRoutes.get('/logs/stats', async (c) => {
  try {
    const now = Date.now();
    const oneDayAgo = now - CONFIG.Stats.DAY_IN_MS;
    const oneWeekAgo = now - CONFIG.Stats.WEEK_IN_MS;

    const total = await countUserActions(c.env.DB);

    const today = await countUserActionsSince(c.env.DB, oneDayAgo);

    const week = await countUserActionsSince(c.env.DB, oneWeekAgo);

    const uniqueUsersToday = await countDistinctUsersSince(c.env.DB, oneDayAgo);

    const actionsByType = await listActionsByType(c.env.DB, oneWeekAgo);

    const loginStats = await getLoginActionStats(c.env.DB, oneDayAgo);

    return c.json(success({
      total,
      today,
      week,
      uniqueUsersToday,
      actionsByType: actionsByType,
      loginToday: {
        success: loginStats?.success || 0,
        failed: loginStats?.failed || 0,
      },
    }));
  } catch (err) {
    console.error('Get logs stats error:', err);
    return c.json(error('SERVER_ERROR', '获取行为日志统计失败'), 500);
  }
});

/**
 * 获取行为日志
 * GET /api/admin/logs
 */
adminLogRoutes.get('/logs', async (c) => {
  const page = Math.max(1, parseInt(c.req.query('page') || '1', 10) || 1);
  const { defaultPageSize, maxLogPageSize } = getPaginationConfig();
  const pageSize = Math.min(Math.max(1, parseInt(c.req.query('pageSize') || String(defaultPageSize), 10) || defaultPageSize), maxLogPageSize);
  const userId = c.req.query('userId');
  const username = c.req.query('username');
  const action = c.req.query('action');

  try {
    const total = await countActionLogs(c.env.DB, { userId, username, action });

    const logs = await listActionLogs(c.env.DB, {
      userId,
      username,
      action,
      limit: pageSize,
      offset: (page - 1) * pageSize,
    });

    return c.json(success({
      logs: logs,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    }));
  } catch (err) {
    console.error('Get logs error:', err);
    return c.json(error('SERVER_ERROR', '获取日志失败'), 500);
  }
});

/** 读取可动态调整的清理保留期（天），其余目标使用服务内固定保留期 */
async function getCleanupRetentionOverrides(env: Env): Promise<Record<string, number>> {
  const configService = new ConfigService(env);
  const [passwordReset, userActions, securityEvents] = await Promise.all([
    configService.getInt(DB_CONFIG_KEYS.PASSWORD_RESET_LOG_RETENTION_DAYS, 30),
    configService.getInt(DB_CONFIG_KEYS.USER_ACTIONS_RETENTION_DAYS, 90),
    configService.getInt(DB_CONFIG_KEYS.SECURITY_EVENT_RETENTION_DAYS, 90),
  ]);
  return {
    password_reset_logs: passwordReset,
    user_actions: userActions,
    user_security_events: securityEvents,
  };
}

/**
 * GET /api/admin/cleanup/preview
 * 预览各清理目标的保留期与当前可清理数量。
 */
adminLogRoutes.get('/cleanup/preview', async (c) => {
  try {
    const overrides = await getCleanupRetentionOverrides(c.env);
    const targets = getCleanupTargets(overrides);
    const now = Date.now();

    const items = await Promise.all(
      targets.map(async (target) => ({
        key: target.key,
        mode: target.mode,
        retentionDays: target.retentionDays,
        count: await countCleanupTarget(c.env.DB, target, now),
      }))
    );

    return c.json(success({ items, checkedAt: now }));
  } catch (err) {
    console.error('Preview cleanup error:', err);
    return c.json(error('SERVER_ERROR', '获取清理预览失败'), 500);
  }
});

/**
 * POST /api/admin/cleanup
 * 手动清理指定目标（不传 targets 时保持旧行为：只清理三项动态保留期数据）。
 *
 * 权限规则：只有超级管理员可以执行数据清理（高危操作）。
 * 说明：会话、验证码、锁定记录由触发器实时清理；其余自动目标由每小时定时任务处理。
 */
adminLogRoutes.post('/cleanup', validateBody(schemas.admin.cleanup), async (c) => {
  const adminUser = c.get('user') as JwtPayload;

  const isSuperAdmin = await checkIsSuperAdmin(c);
  if (!isSuperAdmin) {
    return c.json(error('FORBIDDEN', '只有超级管理员可以执行数据清理'), 403);
  }

  const body = c.get('validatedBody') as { targets?: string[] };

  try {
    const overrides = await getCleanupRetentionOverrides(c.env);
    const targetMap = new Map(getCleanupTargets(overrides).map((target) => [target.key, target]));

    const requested = body.targets && body.targets.length > 0
      ? [...new Set(body.targets)]
      : ['user_actions', 'password_reset_logs', 'user_security_events'];

    const unknown = requested.filter((key) => !targetMap.has(key));
    if (unknown.length > 0) {
      return c.json(error('VALIDATION_ERROR', `未知的清理目标：${unknown.join(', ')}`), 400);
    }

    const results: Array<{ key: string; deleted: number }> = [];
    for (const key of requested) {
      const target = targetMap.get(key)!;
      results.push({ key, deleted: await runCleanupTarget(c.env.DB, target) });
    }

    const total = results.reduce((sum, item) => sum + item.deleted, 0);
    await logUserAction(c.env, adminUser.userId, 'admin_cleanup', { targets: requested, results, total }, c);

    return c.json(success({ results, total, checkedAt: Date.now() }, '数据清理完成'));
  } catch (err) {
    console.error('Cleanup error:', err);
    return c.json(error('SERVER_ERROR', '清理失败'), 500);
  }
});
