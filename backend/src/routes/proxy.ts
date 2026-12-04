/**
 * 站内代理会话路由：用 Bearer token 换取 /proxy 可用的 HttpOnly Cookie。
 *
 * 约束：只有浏览器顶层导航无法携带 Authorization，所以代理凭证必须是 Cookie；
 * Cookie 绑定当前 user_sessions.id，登出或会话过期后代理页面立即失效。
 */
import { Hono } from 'hono';
import { Env } from '@/types';
import { authMiddleware } from '@/middleware';
import { success } from '@/utils';
import {
  PROXY_SESSION_TTL_SECONDS,
  buildClearProxyCookie,
  buildProxyCookie,
  resolveProxyCookieDomain,
  signProxyToken,
} from '@/services/proxy-auth';

export const proxyRoutes = new Hono<{ Bindings: Env }>();

/** 签发/续期代理 Cookie；前端开启代理或应用启动时调用。 */
proxyRoutes.post('/session', authMiddleware, async (c) => {
  const user = c.get('user');
  const sessionId = c.get('sessionId');
  const requestUrl = new URL(c.req.url);
  const secure = requestUrl.protocol === 'https:';
  const domain = resolveProxyCookieDomain(c.env, requestUrl.hostname);
  const token = await signProxyToken(user.userId, sessionId, c.env.JWT_SECRET);

  c.header('Set-Cookie', buildProxyCookie(token, secure, domain));
  c.header('Cache-Control', 'no-store');
  return c.json(success({ expiresIn: PROXY_SESSION_TTL_SECONDS }));
});

/** 清除代理 Cookie；关闭代理与退出登录时调用。 */
proxyRoutes.delete('/session', (c) => {
  const requestUrl = new URL(c.req.url);
  const secure = requestUrl.protocol === 'https:';
  c.header(
    'Set-Cookie',
    buildClearProxyCookie(secure, resolveProxyCookieDomain(c.env, requestUrl.hostname))
  );
  c.header('Cache-Control', 'no-store');
  return c.json(success({ cleared: true }));
});
