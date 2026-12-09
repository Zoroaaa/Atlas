/**
 * 在线播放平台路由：读取本人可见平台，并维护本人私有平台。
 *
 * 约束：系统平台只读，用户只能写 owner_id = 自己 的行；系统平台的维护在管理后台路由。
 */
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { Env } from '@/types';
import { success, error } from '@/utils';
import { authMiddleware } from '@/middleware/auth';
import { validateBody, schemas } from '@/validation';
import {
  PlayPlatformError,
  getVisiblePlatforms,
  createUserPlatform,
  updateUserPlatform,
  deleteUserPlatform,
} from '@/services/play-platform-service';

export const playPlatformRoutes = new Hono<{ Bindings: Env }>();

playPlatformRoutes.use('*', authMiddleware);

/** 服务层错误 → 统一响应 */
function respondServiceError(c: Context<{ Bindings: Env }>, err: unknown) {
  if (err instanceof PlayPlatformError) {
    return c.json(error(err.code, err.message), err.status);
  }
  throw err;
}

// ── 读取 ─────────────────────────────────────────────

playPlatformRoutes.get('/', async (c) => {
  const user = c.get('user');
  try {
    const tree = await getVisiblePlatforms(c.env.DB, user.userId);
    return c.json(success(tree));
  } catch (err) {
    console.error('Get play platforms error:', err);
    return c.json(error('SERVER_ERROR', '获取在线播放平台失败'), 500);
  }
});

// ── 用户私有平台 ─────────────────────────────────────

playPlatformRoutes.post('/mine', validateBody(schemas.playPlatforms.create), async (c) => {
  const user = c.get('user');
  const body = c.get('validatedBody') as z.infer<typeof schemas.playPlatforms.create>;
  try {
    const created = await createUserPlatform(c.env.DB, user.userId, body);
    return c.json(success(created, '在线播放平台创建成功'));
  } catch (err) {
    return respondServiceError(c, err);
  }
});

playPlatformRoutes.put('/mine/:id', validateBody(schemas.playPlatforms.update), async (c) => {
  const user = c.get('user');
  const body = c.get('validatedBody') as z.infer<typeof schemas.playPlatforms.update>;
  try {
    const updated = await updateUserPlatform(c.env.DB, user.userId, c.req.param('id'), body);
    return c.json(success(updated, '在线播放平台更新成功'));
  } catch (err) {
    return respondServiceError(c, err);
  }
});

playPlatformRoutes.delete('/mine/:id', async (c) => {
  const user = c.get('user');
  try {
    await deleteUserPlatform(c.env.DB, user.userId, c.req.param('id'));
    return c.json(success(null, '在线播放平台已删除'));
  } catch (err) {
    return respondServiceError(c, err);
  }
});
