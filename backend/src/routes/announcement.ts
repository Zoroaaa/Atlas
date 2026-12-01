/**
 * 网站公告路由
 * 功能：管理员发布/编辑/删除公告，用户获取有效公告列表
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { Env, JwtPayload } from '@/types';
import { success, error, generateId, logUserAction } from '@/utils';
import { authMiddleware, adminMiddleware } from '@/middleware/auth';
import { validateBody, schemas } from '@/validation';
import { enqueueAnnouncementEmail } from '@/services/notification-service';
import {
  announcementExists,
  deleteAnnouncement,
  insertAnnouncement,
  listPublicAnnouncements,
  listAnnouncementsForAdmin,
  updateAnnouncement,
} from '@/repositories/announcement-repository';

export const announcementRoutes = new Hono<{ Bindings: Env }>();

// -----------------------------------------------------------------------
// GET /api/announcements  — 公开接口：获取当前有效公告（无需登录）
// -----------------------------------------------------------------------
announcementRoutes.get('/', async (c) => {
  try {
    return c.json(success(await listPublicAnnouncements(c.env.DB, Date.now())));
  } catch (err) {
    console.error('Get announcements error:', err);
    return c.json(error('SERVER_ERROR', '获取公告失败'), 500);
  }
});

// -----------------------------------------------------------------------
// GET /api/announcements/admin/list  — 管理员：获取所有公告（含已失效）
// -----------------------------------------------------------------------
announcementRoutes.get('/admin/list', authMiddleware, adminMiddleware, async (c) => {
  const page = parseInt(c.req.query('page') || '1');
  const pageSize = Math.min(parseInt(c.req.query('pageSize') || '20'), 50);

  try {
    const { items, total } = await listAnnouncementsForAdmin(
      c.env.DB,
      pageSize,
      (page - 1) * pageSize
    );

    return c.json(success({
      items,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    }));
  } catch (err) {
    console.error('Admin list announcements error:', err);
    return c.json(error('SERVER_ERROR', '获取公告列表失败'), 500);
  }
});

// -----------------------------------------------------------------------
// POST /api/announcements/admin  — 管理员：发布公告
// -----------------------------------------------------------------------
announcementRoutes.post('/admin', authMiddleware, adminMiddleware, validateBody(schemas.announcement.create), async (c) => {
  const adminUser = c.get('user') as JwtPayload;

  const body = c.get('validatedBody') as z.infer<typeof schemas.announcement.create>;
  const { title, content, type, isPinned, isActive, startTime, endTime } = body;

  try {
    const now = Date.now();
    const id = generateId();

    await insertAnnouncement(c.env.DB, {
      id,
      title: title.trim(),
      content: content.trim(),
      type: type || 'info',
      isPinned: isPinned ? 1 : 0,
      isActive: isActive === false ? 0 : 1,
      startTime: startTime || null,
      endTime: endTime || null,
      adminUserId: adminUser.userId,
      now,
    });

    // 公告邮件默认关闭：只给已自行开启“站点公告 · 邮件”的用户入队
    await enqueueAnnouncementEmail(c.env.DB, {
      announcementId: id,
      title: title.trim(),
      body: content.trim(),
      level: type || 'info',
      createdAt: now,
    }).catch((err) => console.error('Enqueue announcement email error:', err));

    await logUserAction(c.env, adminUser.userId, 'admin_create_announcement', { id, title: title.trim() }, c);

    return c.json(success({ id }, '公告发布成功'));
  } catch (err) {
    console.error('Create announcement error:', err);
    return c.json(error('SERVER_ERROR', '发布失败'), 500);
  }
});

// -----------------------------------------------------------------------
// PUT /api/announcements/admin/:id  — 管理员：编辑公告
// -----------------------------------------------------------------------
announcementRoutes.put('/admin/:id', authMiddleware, adminMiddleware, validateBody(schemas.announcement.update), async (c) => {
  const adminUser = c.get('user') as JwtPayload;
  const id = c.req.param('id') ?? '';

  const body = c.get('validatedBody') as z.infer<typeof schemas.announcement.update>;
  const { title, content, type, isPinned, isActive, startTime, endTime } = body;

  // 校验存在性
  if (!(await announcementExists(c.env.DB, id))) {
    return c.json(error('NOT_FOUND', '公告不存在'), 404);
  }

  try {
    await updateAnnouncement(c.env.DB, id, {
      title: title?.trim() || null,
      content: content?.trim() || null,
      type: type || null,
      isPinned: isPinned !== undefined ? (isPinned ? 1 : 0) : null,
      isActive: isActive !== undefined ? (isActive ? 1 : 0) : null,
      startTime: startTime !== undefined ? startTime : null,
      endTime: endTime !== undefined ? endTime : null,
      now: Date.now(),
    });

    await logUserAction(c.env, adminUser.userId, 'admin_update_announcement', { id }, c);
    return c.json(success(null, '公告更新成功'));
  } catch (err) {
    console.error('Update announcement error:', err);
    return c.json(error('SERVER_ERROR', '更新失败'), 500);
  }
});

// -----------------------------------------------------------------------
// DELETE /api/announcements/admin/:id  — 管理员：删除公告
// -----------------------------------------------------------------------
announcementRoutes.delete('/admin/:id', authMiddleware, adminMiddleware, async (c) => {
  const adminUser = c.get('user') as JwtPayload;
  const id = c.req.param('id') ?? '';

  try {
    if (!(await announcementExists(c.env.DB, id))) {
      return c.json(error('NOT_FOUND', '公告不存在'), 404);
    }

    await deleteAnnouncement(c.env.DB, id);
    await logUserAction(c.env, adminUser.userId, 'admin_delete_announcement', { id }, c);
    return c.json(success(null, '公告已删除'));
  } catch (err) {
    console.error('Delete announcement error:', err);
    return c.json(error('SERVER_ERROR', '删除失败'), 500);
  }
});
