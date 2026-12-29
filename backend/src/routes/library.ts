/**
 * 本地库只读路由：搜索历史 / 收藏点击后直接展示详情卡片，主体数据来自 data_records。
 *
 * 例外：JAV 记录缺少预览图时会按需回源 JavBus 补齐并写回（仅首次，之后读本地）；
 * 手动刷新预览图走单独的 POST 接口，强制回源覆盖已有结果。
 * 约束：数据本身是全局共享资产（无 user_id），登录要求仅用于防止匿名枚举。
 */
import { Hono } from 'hono';
import { inspectJavCode } from '@codeseek/shared/utils';
import { Env } from '@/types';
import { success, error } from '@/utils';
import { authMiddleware } from '@/middleware';
import { checkIsAdmin } from '@/middleware/auth';
import { checkRateLimitD1 } from '@/utils/rate-limit';
import { getLibraryRecord, searchLibraryRecords } from '@/services/library-record';
import { ensureJavSampleImages } from '@/services/jav-sample-images';
import { invalidatePreviewImages, cachePreviewImages } from '@/services/media-store';

export const libraryRoutes = new Hono<{ Bindings: Env }>();

libraryRoutes.use('*', authMiddleware);

/** 按关键词分页检索本地库已采集记录：GET /api/library/search。 */
libraryRoutes.get('/search', async (c) => {
  const q = c.req.query('q')?.trim() || '';
  if (!q) {
    return c.json(error('VALIDATION_ERROR', '搜索关键词不能为空'), 400);
  }

  const user = c.get('user');
  if (!(await checkIsAdmin(c))) {
    const rl = await checkRateLimitD1(c.env.DB, `library-search:${user.userId}`, 60_000, 60);
    if (!rl.allowed) {
      if (rl.retryAfter) c.header('Retry-After', String(rl.retryAfter));
      return c.json(error('RATE_LIMITED', '本地库查询过于频繁，请稍后再试'), 429);
    }
  }

  const type = c.req.query('type')?.trim() || undefined;
  const page = Number.parseInt(c.req.query('page') || '1', 10) || 1;
  const pageSize = Number.parseInt(c.req.query('pageSize') || '20', 10) || 20;

  try {
    const result = await searchLibraryRecords(c.env.DB, { q, type, page, pageSize });
    return c.json(success(result));
  } catch (err) {
    console.error('[library] search records error:', err);
    return c.json(error('SERVER_ERROR', '检索本地库失败'), 500);
  }
});

/** 按 type / code / url / title 任一条件查本地库记录，四个参数至少传一个。 */
libraryRoutes.get('/record', async (c) => {
  const type = c.req.query('type')?.trim() || undefined;
  const code = c.req.query('code')?.trim() || undefined;
  const url = c.req.query('url')?.trim() || undefined;
  const title = c.req.query('title')?.trim() || undefined;

  if (!type && !code && !url && !title) {
    return c.json(error('VALIDATION_ERROR', '缺少查询条件'), 400);
  }

  try {
    const result = await getLibraryRecord(c.env.DB, { type, code, url, title });
    // 本地库 JAV 记录缺预览图时按需回源一次并写库：已有图片（或已确认无图）直接读本地
    const sampleCode = result.record?.code || code;
    if (
      result.found
      && result.record?.recordType === 'jav'
      && sampleCode
      && !Array.isArray(result.record.contentData.sampleImages)
    ) {
      const images = await ensureJavSampleImages(c.env.DB, sampleCode).catch((err) => {
        console.error('[library] sample images backfill failed:', err);
        return undefined;
      });
      if (images?.length) {
        result.record.contentData = { ...result.record.contentData, sampleImages: images };
        c.executionCtx.waitUntil(
          cachePreviewImages(c.env, images).catch((err) =>
            console.error('[preview-media] warm failed:', err)
          )
        );
      }
    }
    return c.json(success(result));
  } catch (err) {
    console.error('[library] get record error:', err);
    return c.json(error('SERVER_ERROR', '读取本地库失败'), 500);
  }
});

/**
 * 手动刷新 JAV 预览图：即使本地已有 sampleImages（可能是加载占位图或旧图）也强制回源解析，
 * 覆盖写回 content_data，并清掉对应 R2 缓存让页面重新取图。
 */
libraryRoutes.post('/jav/:code/sample-images/refresh', async (c) => {
  const info = inspectJavCode(c.req.param('code'));
  if (!info.recognized) {
    return c.json(error('INVALID_CODE', '无效的番号格式'), 400);
  }

  const user = c.get('user');
  if (!(await checkIsAdmin(c))) {
    // 每次刷新都会回源 JavBus，限制非管理员频率避免放大源站请求
    const rl = await checkRateLimitD1(
      c.env.DB,
      `library-sample-refresh:${user.userId}`,
      60_000,
      10
    );
    if (!rl.allowed) {
      if (rl.retryAfter) c.header('Retry-After', String(rl.retryAfter));
      return c.json(error('RATE_LIMITED', '刷新预览图过于频繁，请稍后再试'), 429);
    }
  }

  try {
    const images = await ensureJavSampleImages(c.env.DB, info.code, { force: true });
    if (images === undefined) {
      return c.json(error('SOURCE_UNAVAILABLE', '刷新预览图失败，请稍后重试'), 503);
    }
    // 清掉旧 R2 对象与失败墓碑：即使重新解析出相同 URL，也要让代理重新回源取图
    await invalidatePreviewImages(c.env, images).catch((err) => {
      console.error('[library] invalidate preview images failed:', err);
    });
    c.header('Cache-Control', 'no-store');
    return c.json(success({ sampleImages: images }));
  } catch (err) {
    console.error('[library] refresh sample images error:', err);
    return c.json(error('SERVER_ERROR', '刷新预览图失败，请稍后重试'), 500);
  }
});
