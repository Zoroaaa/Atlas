/**
 * 管理后台错误监控子路由：错误统计、错误列表/详情与删除。
 */
import { Hono } from 'hono';
import { Env } from '@/types';
import { success, error } from '@/utils';
import { CONFIG, VALIDATION_RULES } from '@/constants';
import {
  getSystemErrorStats,
  listSystemErrorsByType,
  listTopSystemErrors,
  listDailySystemErrors,
  countSystemErrors,
  listSystemErrors,
  listUsernamesByIds,
  findSystemErrorById,
  findUsernameById,
  listRelatedSystemErrors,
  deleteSystemErrorsByFingerprint,
  deleteSystemErrorById,
} from '@/repositories/admin-repository';

export const adminErrorRoutes = new Hono<{ Bindings: Env }>();

/**
 * 错误统计概览
 * GET /api/admin/errors/stats?days=7
 */
adminErrorRoutes.get('/errors/stats', async (c) => {
  const days = parseInt(c.req.query('days') || '7', 10);

  try {
    const now = Date.now();
    const startTime = now - days * CONFIG.Stats.DAY_IN_MS;

    const overall = await getSystemErrorStats(c.env.DB, {
      oneDayAgo: now - CONFIG.Stats.DAY_IN_MS,
      oneWeekAgo: now - CONFIG.Stats.WEEK_IN_MS,
      startTime,
    });

    const byType = await listSystemErrorsByType(c.env.DB, startTime);

    const topErrors = await listTopSystemErrors(c.env.DB, startTime);

    const dailyErrors = await listDailySystemErrors(c.env.DB, startTime);

    return c.json(success({
      total: overall?.total || 0,
      frontend: overall?.frontend || 0,
      backend: overall?.backend || 0,
      today: overall?.today || 0,
      week: overall?.week || 0,
      uniqueErrors: overall?.unique_fingerprints || 0,
      byType: byType,
      topErrors: topErrors,
      dailyErrors: dailyErrors,
      period: { days, startTime },
    }));
  } catch (err) {
    console.error('Get error stats failed:', err);
    return c.json(error('SERVER_ERROR', '获取错误统计失败'), 500);
  }
});

/**
 * 错误列表（分页 + 筛选）
 * GET /api/admin/errors?page=1&pageSize=20&source=frontend&errorType=&fingerprint=
 */
adminErrorRoutes.get('/errors', async (c) => {
  const page = Math.max(1, parseInt(c.req.query('page') || '1', 10));
  const pageSize = Math.min(
    Math.max(1, parseInt(c.req.query('pageSize') || '20', 10)),
    VALIDATION_RULES.PAGINATION.MAX_LOG_PAGE_SIZE,
  );
  const source = c.req.query('source');
  const errorType = c.req.query('errorType');
  const fingerprint = c.req.query('fingerprint');
  const search = c.req.query('search');

  const offset = (page - 1) * pageSize;

  try {
    const total = await countSystemErrors(c.env.DB, { source, errorType, fingerprint, search });

    const items = await listSystemErrors(c.env.DB, {
      source,
      errorType,
      fingerprint,
      search,
      limit: pageSize,
      offset,
    });

    // 关联用户名（一次查询）
    const userIds = [...new Set(items
      .map((e) => e.user_id)
      .filter((v): v is string => Boolean(v)))];

    const userMap: Record<string, string> = {};
    if (userIds.length > 0) {
      const users = await listUsernamesByIds(c.env.DB, userIds);

      for (const u of users) {
        userMap[u.id] = u.username;
      }
    }

    const enriched = items.map((e) => ({
      ...e,
      username: e.user_id ? userMap[e.user_id] || null : null,
    }));

    return c.json(success({
      errors: enriched,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    }));
  } catch (err) {
    console.error('Get error list failed:', err);
    return c.json(error('SERVER_ERROR', '获取错误列表失败'), 500);
  }
});

/**
 * 错误详情
 * GET /api/admin/errors/:id
 */
adminErrorRoutes.get('/errors/:id', async (c) => {
  const errorId = c.req.param('id');

  try {
    const err = await findSystemErrorById(c.env.DB, errorId);

    if (!err) {
      return c.json(error('NOT_FOUND', '错误记录不存在'), 404);
    }

    let username: string | null = null;
    if (err.user_id) {
      username = await findUsernameById(c.env.DB, err.user_id);
    }

    // 同指纹的近期错误（用于看影响范围）
    const related = err.fingerprint
      ? await listRelatedSystemErrors(c.env.DB, { fingerprint: err.fingerprint, excludeId: errorId })
      : [];

    return c.json(success({
      error: { ...err, username },
      related,
    }));
  } catch (err) {
    console.error('Get error detail failed:', err);
    return c.json(error('SERVER_ERROR', '获取错误详情失败'), 500);
  }
});

/**
 * 删除错误记录（清理单个或按指纹批量）
 * DELETE /api/admin/errors/:id?byFingerprint=true
 */
adminErrorRoutes.delete('/errors/:id', async (c) => {
  const errorId = c.req.param('id');
  const byFingerprint = c.req.query('byFingerprint') === 'true';

  try {
    if (byFingerprint) {
      // 按 fingerprint 批量删除（id 参数作为 fingerprint）
      const deleted = await deleteSystemErrorsByFingerprint(c.env.DB, errorId);
      return c.json(success({ deleted }));
    }

    await deleteSystemErrorById(c.env.DB, errorId);
    return c.json(success(null, '已删除'));
  } catch (err) {
    console.error('Delete error failed:', err);
    return c.json(error('SERVER_ERROR', '删除失败'), 500);
  }
});
