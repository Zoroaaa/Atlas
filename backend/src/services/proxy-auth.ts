/**
 * 站内代理访问凭证：签发与校验 HttpOnly Cookie 中的短期 JWT。
 *
 * 约束：浏览器顶层导航无法携带 Authorization，代理链路只认 Cookie；
 * Cookie 绑定会话 id，登出后下一次页面导航即失效，子资源只校验签名。
 */
import * as jose from 'jose';
import type { Env, JwtPayload } from '@/types';
import { verifyToken } from '@/utils';

export const PROXY_COOKIE_NAME = 'atlas_proxy';

/** 代理会话有效期 1 天；前端每次启动/健康检查会静默续期 */
export const PROXY_SESSION_TTL_SECONDS = 24 * 60 * 60;

const PROXY_TOKEN_PURPOSE = 'atlas-proxy';

export interface ProxyTokenPayload {
  userId: string;
  /** user_sessions.id：用于在顶层导航时校验会话是否仍有效 */
  sessionId: string;
}

interface ProxyJwtPayload extends JwtPayload {
  purpose?: string;
  sid?: string;
}

/** 签发代理专用 JWT；刻意与会话 JWT 区分 purpose，避免凭证混用。 */
export async function signProxyToken(
  userId: string,
  sessionId: string,
  secret: string
): Promise<string> {
  return new jose.SignJWT({
    userId,
    sid: sessionId,
    purpose: PROXY_TOKEN_PURPOSE,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(`${PROXY_SESSION_TTL_SECONDS}s`)
    .sign(new TextEncoder().encode(secret));
}

/** 校验代理 JWT；签名、过期时间或 purpose 任一不匹配都返回 null。 */
export async function verifyProxyToken(
  token: string,
  secret: string
): Promise<ProxyTokenPayload | null> {
  const payload = (await verifyToken(token, secret)) as ProxyJwtPayload | null;
  if (
    !payload ||
    payload.purpose !== PROXY_TOKEN_PURPOSE ||
    typeof payload.userId !== 'string' ||
    typeof payload.sid !== 'string'
  ) {
    return null;
  }
  return { userId: payload.userId, sessionId: payload.sid };
}

/** 从 Cookie 请求头读取指定 cookie；不存在时返回 null。 */
export function readCookie(cookieHeader: string, name: string): string | null {
  if (!cookieHeader) return null;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|;\\s*)${escaped}=([^;]*)`).exec(cookieHeader);
  return match ? match[1] : null;
}

/**
 * 代理 Cookie 的 Domain：生产环境使用 SITE_URL 的父域，让 Cookie 同时下发给代理子域；
 * 本地调试按请求主机判断，localhost 不设置 Domain（浏览器不接受显式 localhost 域）。
 */
export function resolveProxyCookieDomain(env: Env, requestHostname: string): string | undefined {
  const host = requestHostname.toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host.endsWith('.localhost')) {
    return undefined;
  }
  try {
    return new URL(env.SITE_URL || 'https://atlas.wort.uk').hostname;
  } catch {
    return undefined;
  }
}

/** 构造代理 Cookie 的 Set-Cookie 值；本地 http 调试时不加 Secure，否则浏览器拒收。 */
export function buildProxyCookie(token: string, secure: boolean, domain?: string): string {
  return [
    `${PROXY_COOKIE_NAME}=${token}`,
    'Path=/',
    domain ? `Domain=${domain}` : '',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${PROXY_SESSION_TTL_SECONDS}`,
    secure ? 'Secure' : '',
  ]
    .filter(Boolean)
    .join('; ');
}

/** 构造清除代理 Cookie 的 Set-Cookie 值；Domain 必须与签发时一致才能覆盖。 */
export function buildClearProxyCookie(secure: boolean, domain?: string): string {
  return [
    `${PROXY_COOKIE_NAME}=`,
    'Path=/',
    domain ? `Domain=${domain}` : '',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    secure ? 'Secure' : '',
  ]
    .filter(Boolean)
    .join('; ');
}
