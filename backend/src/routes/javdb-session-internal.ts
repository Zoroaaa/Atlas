/**
 * JavDB 会话内部接口：供 GitHub Actions 拉取 cookie、供本地助手用一次性令牌上传。
 *
 * GET  /api/internal/javdb/session          读取当前登录 cookie（x-rankings-secret）
 * POST /api/internal/javdb/session/upload   本地助手用一次性令牌写入
 *
 * 约束：读取接口只接受 x-rankings-secret；上传接口只认一次性令牌，令牌 24 字节随机、
 * 10 分钟过期且单次使用，避免把长期密钥写进本地命令。
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { Env } from '@/types';
import { success, error } from '@/utils';
import {
  consumeJavdbUploadToken,
  loadJavdbSession,
  saveJavdbSession,
} from '@/services/javdb-session';

export const javdbSessionInternalRoutes = new Hono<{ Bindings: Env }>();

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** 读取当前会话；未配置密钥时关闭，未登录时 404 */
javdbSessionInternalRoutes.get('/session', async (c) => {
  const secret = c.env.RANKINGS_IMPORT_SECRET;
  if (!secret) {
    return c.json(error('SESSION_DISABLED', 'JavDB 会话同步未配置密钥'), 503);
  }
  const provided = c.req.header('x-rankings-secret') || '';
  if (!safeEqual(provided, secret)) {
    return c.json(error('UNAUTHORIZED', 'JavDB 会话密钥不匹配'), 401);
  }

  const session = await loadJavdbSession(c.env.DB, secret);
  if (!session) {
    return c.json(error('SESSION_NOT_CONFIGURED', 'JavDB 尚未登录'), 404);
  }
  return c.json(success(session));
});

const uploadSchema = z.object({
  token: z.string().min(16).max(128),
  cookie: z.string().min(1).max(8192),
  // 允许小数：Chrome 的 cookie 过期时间是浮点秒，调用方可能乘 1000 后带小数
  expiresAt: z.number().positive().nullable().optional(),
});

/** 本地助手上传：一次性令牌校验通过后覆盖旧会话 */
javdbSessionInternalRoutes.post('/session/upload', async (c) => {
  const secret = c.env.RANKINGS_IMPORT_SECRET;
  if (!secret) {
    return c.json(error('SESSION_DISABLED', 'JavDB 会话同步未配置密钥'), 503);
  }

  const parsed = uploadSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    // 带上首个字段错误，便于本地排查（内部接口，仅密钥持有者可调用）
    const issue = parsed.error.issues[0];
    return c.json(
      error('INVALID_BODY', `上传参数不合法：${issue?.path.join('.') || 'body'} ${issue?.message || ''}`),
      400
    );
  }

  const validToken = await consumeJavdbUploadToken(c.env.DB, parsed.data.token);
  if (!validToken) {
    return c.json(error('TOKEN_INVALID', '上传码无效或已过期，请在后台重新生成'), 401);
  }

  await saveJavdbSession(c.env.DB, secret, {
    cookie: parsed.data.cookie,
    expiresAt: parsed.data.expiresAt == null ? null : Math.round(parsed.data.expiresAt),
  });

  return c.json(success({ updatedAt: Date.now() }));
});
