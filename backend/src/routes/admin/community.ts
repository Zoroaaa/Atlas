/**
 * 管理后台社区举报子路由：举报列表查询与处理（含通知作者、下架帖子）。
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { Env, JwtPayload } from '@/types';
import { success, error, logUserAction } from '@/utils';
import { validateBody, schemas } from '@/validation';
import { getPaginationConfig } from './shared';
import { findPostNotificationTarget } from '@/repositories/community-repository';
import { emitNotification } from '@/services/notification-service';
import {
  countReportsByStatus,
  listReportsByStatus,
  findReportById,
  updateReportHandling,
  hidePost,
} from '@/repositories/admin-repository';

export const adminCommunityRoutes = new Hono<{ Bindings: Env }>();

/**
 * 获取举报列表
 * GET /api/admin/reports
 */
adminCommunityRoutes.get('/reports', async (c) => {
  const page = Math.max(1, parseInt(c.req.query('page') || '1', 10) || 1);
  const { defaultPageSize, maxPageSize } = getPaginationConfig();
  const pageSize = Math.min(Math.max(1, parseInt(c.req.query('pageSize') || String(defaultPageSize), 10) || defaultPageSize), maxPageSize);
  const status = c.req.query('status') || 'pending';

  try {
    const total = await countReportsByStatus(c.env.DB, status);

    const reports = await listReportsByStatus(c.env.DB, { status, limit: pageSize, offset: (page - 1) * pageSize });

    return c.json(success({
      reports: reports,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    }));
  } catch (err) {
    console.error('Get reports error:', err);
    return c.json(error('SERVER_ERROR', '获取举报列表失败'), 500);
  }
});

/**
 * 处理举报
 * PUT /api/admin/reports/:id
 */
adminCommunityRoutes.put('/reports/:id', validateBody(schemas.admin.handleReport), async (c) => {
  const reportId = c.req.param('id');
  const body = c.get('validatedBody') as z.infer<typeof schemas.admin.handleReport>;
  const { status, action, notes } = body;
  const adminUser = c.get('user') as JwtPayload;

  try {
    const report = await findReportById(c.env.DB, reportId);

    if (!report) {
      return c.json(error('NOT_FOUND', '举报不存在'), 404);
    }

    const now = Date.now();

    await updateReportHandling(c.env.DB, {
      reportId,
      status,
      adminUserId: adminUser.userId,
      action: action || null,
      notes: notes || null,
      now,
    });

    if (status === 'resolved' && action === 'remove_source') {
      await hidePost(c.env.DB, { postId: report.post_id, now });
    }

    const target = await findPostNotificationTarget(c.env.DB, report.post_id);
    if (target && target.user_id !== adminUser.userId) {
      // warn_author 必须真正传达给作者，否则作者只会收到一句「举报已处理」，
      // 既不知道被警告也不知道原因。
      const warned = status === 'resolved' && action === 'warn_author';
      const body = warned
        ? `${target.title} · 管理员警告：${report.report_reason}${notes ? `（${notes}）` : ''}`
        : `${target.title} · ${status === 'resolved' ? '已处理' : '已驳回'}`;

      await emitNotification(c.env.DB, {
        env: c.env,
        userId: target.user_id,
        type: 'community.report_resolved',
        title: warned ? '你的帖子被管理员警告' : '你帖子上的举报已处理',
        body,
        payload: {
          postId: report.post_id,
          postTitle: target.title,
          status,
          action: action || '',
          reason: warned ? report.report_reason : '',
        },
        dedupKey: `community_report:${reportId}:${status}:${action || 'none'}`,
      }).catch((err) => console.error('Emit report notification error:', err));
    }

    await logUserAction(c.env, adminUser.userId, 'admin_handle_report', {
      reportId,
      status,
      action,
      notes,
    }, c);

    return c.json(success(null, '举报已处理'));
  } catch (err) {
    console.error('Handle report error:', err);
    return c.json(error('SERVER_ERROR', '处理举报失败'), 500);
  }
});
