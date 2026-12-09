/**
 * 管理后台在线播放平台路由：系统平台的读取与增删改。
 *
 * 约束：只操作 owner_id IS NULL 的系统平台；鉴权由父级 adminRoutes 统一兜底。
 */
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { Env } from '@/types';
import { success, error } from '@/utils';
import { validateBody, schemas } from '@/validation';
import {
  PlayPlatformError,
  listSystemPlatforms,
  createSystemPlatform,
  updateSystemPlatform,
  deleteSystemPlatform,
} from '@/services/play-platform-service';

export const adminPlayPlatformRoutes = new Hono<{ Bindings: Env }>();

/** 服务层错误 → 统一响应 */
function respondServiceError(c: Context<{ Bindings: Env }>, err: unknown) {
  if (err instanceof PlayPlatformError) {
    return c.json(error(err.code, err.message), err.status);
  }
  throw err;
}

adminPlayPlatformRoutes.get('/', async (c) => {
  try {
    const platforms = await listSystemPlatforms(c.env.DB);
    return c.json(success({ platforms }));
  } catch (err) {
    console.error('Admin get play platforms error:', err);
    return c.json(error('SERVER_ERROR', '获取系统在线播放平台失败'), 500);
  }
});

adminPlayPlatformRoutes.post('/', validateBody(schemas.playPlatforms.create), async (c) => {
  const body = c.get('validatedBody') as z.infer<typeof schemas.playPlatforms.create>;
  try {
    const created = await createSystemPlatform(c.env.DB, body);
    return c.json(success(created, '在线播放平台创建成功'));
  } catch (err) {
    return respondServiceError(c, err);
  }
});

adminPlayPlatformRoutes.put('/:id', validateBody(schemas.playPlatforms.update), async (c) => {
  const body = c.get('validatedBody') as z.infer<typeof schemas.playPlatforms.update>;
  try {
    const updated = await updateSystemPlatform(c.env.DB, c.req.param('id'), body);
    return c.json(success(updated, '在线播放平台更新成功'));
  } catch (err) {
    return respondServiceError(c, err);
  }
});

adminPlayPlatformRoutes.delete('/:id', async (c) => {
  try {
    await deleteSystemPlatform(c.env.DB, c.req.param('id'));
    return c.json(success(null, '在线播放平台已删除'));
  } catch (err) {
    return respondServiceError(c, err);
  }
});
