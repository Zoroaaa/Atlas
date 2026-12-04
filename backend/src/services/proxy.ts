/**
 * 站内网页代理：把 /proxy/<目标URL> 转发到白名单站点，并改写页面内外链与 Cookie。
 *
 * 约束：只服务于已登录用户与已收录源站；目标站 Cookie 统一收敛到 /proxy/<origin> 路径，
 * Atlas 自身的鉴权 Cookie 永远不得透传给目标站。
 */
import type { Env } from '@/types';
import { checkRateLimitD1 } from '@/utils';
import { findActiveSessionById } from '@/repositories/user-repository';
import {
  PROXY_COOKIE_NAME,
  buildClearProxyCookie,
  resolveProxyCookieDomain,
  verifyProxyToken,
} from './proxy-auth';
import { isProxyHostAllowed, loadAllowedProxyHosts } from './proxy-allowed-hosts';
import { PROXY_CLIENT_SCRIPT } from './proxy-client-script';

const PROXY_PATH = '/proxy/';
/** 顶层页面导航限流：每用户每分钟 60 次；子资源由页面自然数量约束，不单独计数 */
const NAVIGATION_RATE_LIMIT = { windowMs: 60_000, maxRequests: 60 };

/** 不转发给目标站的请求头：Atlas 凭证、Cloudflare 内部信息与逐跳头 */
const SKIP_REQUEST_HEADERS = new Set([
  'host',
  'authorization',
  'content-length',
  'connection',
  'keep-alive',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'cf-connecting-ip',
  'cf-ipcountry',
  'cf-ray',
  'cf-visitor',
  'cf-worker',
  'true-client-ip',
  'x-forwarded-for',
  'x-real-ip',
  'forwarded',
]);

/** Atlas 自身 Cookie：即使 Path=/ 被浏览器带到 /proxy，也不能转发给目标站 */
const ATLAS_COOKIE_NAMES = new Set([
  'atlas_proxy',
  'gh_oauth_state',
  'g_oauth_state',
  'g_oauth_verifier',
]);

/** 目标站响应里会阻止代理正常工作的头：CSP、框架限制、跨域隔离与长度/编码 */
const STRIP_RESPONSE_HEADERS = [
  'content-security-policy',
  'content-security-policy-report-only',
  'x-frame-options',
  'permissions-policy',
  'permissions-policy-report-only',
  'cross-origin-embedder-policy',
  'cross-origin-embedder-policy-report-only',
  'cross-origin-opener-policy',
  'cross-origin-opener-policy-report-only',
  'cross-origin-resource-policy',
  'report-to',
  'nel',
];

const IPV4_LITERAL_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/** 入口：所有 /proxy 与 /proxy/* 请求在进入 Hono 前交给这里处理。 */
export async function handleProxyRequest(request: Request, env: Env): Promise<Response> {
  try {
    return await proxyRequest(request, env);
  } catch (error) {
    console.error('[proxy] unhandled error:', error);
    return errorPage(502, '代理请求失败', '请稍后重试；如果持续失败，可关闭代理直接访问源站。');
  }
}

async function proxyRequest(request: Request, env: Env): Promise<Response> {
  const requestUrl = new URL(request.url);
  const secure = requestUrl.protocol === 'https:';
  const isNavigation = (request.headers.get('Accept') || '').includes('text/html');
  const cookieHeader = request.headers.get('Cookie') || '';

  // Cookie 可能被目标站同名 Cookie 干扰：逐个候选校验，只认签名有效的那个
  let auth: { userId: string; sessionId: string } | null = null;
  for (const token of readCookieValues(cookieHeader, PROXY_COOKIE_NAME)) {
    auth = await verifyProxyToken(token, env.JWT_SECRET);
    if (auth) break;
  }
  if (!auth) {
    return authRequiredPage(
      secure,
      Boolean(cookieHeader.includes(`${PROXY_COOKIE_NAME}=`)),
      env,
      requestUrl.hostname
    );
  }

  // 顶层导航额外校验会话行：登出/会话过期后立即失去代理能力；
  // 子资源不查库，避免一个页面几十个静态资源放大 D1 读。
  if (isNavigation) {
    const session = await findActiveSessionById(env.DB, auth.sessionId, Date.now());
    if (!session) return authRequiredPage(secure, true, env, requestUrl.hostname);

    const limit = await checkRateLimitD1(
      env.DB,
      `proxy:nav:user:${auth.userId}`,
      NAVIGATION_RATE_LIMIT.windowMs,
      NAVIGATION_RATE_LIMIT.maxRequests
    );
    if (!limit.allowed) {
      return errorPage(
        429,
        '请求过于频繁',
        `页面打开次数已达上限，请在 ${limit.retryAfter ?? 60} 秒后重试。`,
        { 'Retry-After': String(limit.retryAfter ?? 60) }
      );
    }
  }

  const rawTarget = extractProxyTarget(requestUrl);
  if (!rawTarget) {
    return errorPage(
      400,
      '缺少目标地址',
      `用法：在目标网址前加上 ${requestUrl.origin}/proxy/，例如 ${requestUrl.origin}/proxy/https://example.com/。`
    );
  }

  const target = parseProxyTargetUrl(rawTarget);
  if (!target) {
    return errorPage(400, '目标地址无效', '仅支持带完整域名的 http/https 地址，且不能包含账号信息。');
  }

  if (isPrivateProxyHost(target.hostname)) {
    return errorPage(403, '目标地址不允许访问', '代理不支持内网、回环或 IP 直连地址。');
  }

  const allowedHosts = await loadAllowedProxyHosts(env);
  if (!isProxyHostAllowed(target.hostname, allowedHosts)) {
    return errorPage(
      403,
      '该站点不在可代理范围',
      '站内代理只支持已收录的系统来源站点，个人添加的搜索源不会进入代理白名单。'
    );
  }

  let upstream: Response;
  try {
    upstream = await fetch(
      new Request(target.href, {
        method: request.method,
        headers: buildUpstreamHeaders(request, target, requestUrl),
        body: await buildUpstreamBody(request, target, requestUrl),
        redirect: 'manual',
      })
    );
  } catch (error) {
    console.error('[proxy] upstream fetch failed:', target.href, error);
    return errorPage(502, '目标站点暂时无法访问', '请稍后重试，或关闭代理后直接访问源站。');
  }

  return rewriteUpstreamResponse(upstream, target, requestUrl, env, secure, request.method === 'HEAD');
}

// ── 目标 URL 解析 ─────────────────────────────────────────

/** 从 /proxy/<目标URL> 中提取目标地址；容忍 Cloudflare 把 https:// 折叠成 https:/。 */
export function extractProxyTarget(url: URL): string | null {
  const { pathname } = url;
  if (pathname === '/proxy' || pathname === '/proxy/') return null;
  if (!pathname.startsWith(PROXY_PATH)) return null;

  let rest = pathname.slice(PROXY_PATH.length);
  if (!rest) return null;

  rest = rest.replace(/^(https?):\/(?!\/)/i, '$1://');

  if (!/^https?:\/\//i.test(rest)) {
    // 允许省略协议的写法：/proxy/www.example.com/path
    const hostOnly = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9-]+)+(?::\d+)?(?:[/?#]|$)/i;
    if (!hostOnly.test(rest)) return null;
    rest = `https://${rest}`;
  }

  return rest + url.search;
}

/** 解析目标 URL：拒绝非 http(s)、带账号信息、无域名与 IP 直连地址。 */
export function parseProxyTargetUrl(raw: string): URL | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password) return null;
    if (!url.hostname || !url.hostname.includes('.')) return null;
    if (IPV4_LITERAL_RE.test(url.hostname)) return null;
    if (url.hostname.includes(':')) return null;
    return url;
  } catch {
    return null;
  }
}

/** 私网 / 回环 / 内网后缀兜底判断；域名白名单之外的第二道 SSRF 防线。 */
export function isPrivateProxyHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (host === '0.0.0.0') return true;
  const parts = host.split('.');
  if (parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part))) {
    const [a, b] = parts.map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
  }
  return false;
}

// ── 上游请求 ─────────────────────────────────────────────

function buildUpstreamHeaders(request: Request, target: URL, proxyUrl: URL): Headers {
  const headers = new Headers();
  const proxyOrigin = proxyUrl.origin;

  request.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (SKIP_REQUEST_HEADERS.has(lower)) return;

    let next = value;
    if (lower === 'cookie') {
      next = filterAtlasCookies(value);
      if (!next) return;
    } else if (lower === 'origin' || lower === 'referer') {
      next = unwrapProxyUrl(value, proxyOrigin, target);
    } else if (value.includes(proxyOrigin) || value.includes(proxyUrl.host)) {
      next = unwrapProxyUrl(value, proxyOrigin, target);
    }
    headers.set(key, next);
  });

  return headers;
}

/** 去掉 Atlas 自身 Cookie，仅保留目标站自己的 Cookie。 */
function filterAtlasCookies(cookieHeader: string): string {
  return cookieHeader
    .split(';')
    .map((part) => part.trim())
    .filter((part) => {
      if (!part) return false;
      const separator = part.indexOf('=');
      const name = (separator === -1 ? part : part.slice(0, separator)).trim().toLowerCase();
      return !ATLAS_COOKIE_NAMES.has(name) && !name.startsWith('atlas_');
    })
    .join('; ');
}

/** 将请求头里的代理地址还原为目标站地址（Origin / Referer / 参数中的回跳地址）。 */
function unwrapProxyUrl(value: string, proxyOrigin: string, target: URL): string {
  if (value === proxyOrigin || value === `${proxyOrigin}/`) return target.origin;
  const prefix = `${proxyOrigin}${PROXY_PATH}`;
  if (value.startsWith(prefix)) {
    const inner = value.slice(prefix.length);
    if (/^https?:\/\//i.test(inner)) return inner;
    return `${target.origin}/${inner.replace(/^\/+/, '')}`;
  }
  return value.split(proxyOrigin).join(target.origin);
}

async function buildUpstreamBody(
  request: Request,
  target: URL,
  proxyUrl: URL
): Promise<BodyInit | null> {
  if (request.method === 'GET' || request.method === 'HEAD') return null;

  const contentType = request.headers.get('Content-Type') || '';
  const buffer = await request.arrayBuffer();
  if (!isTextualContentType(contentType)) return buffer;

  const text = new TextDecoder('utf-8').decode(buffer);
  // 不含代理地址的请求体原样转发，避免非 UTF-8 表单被错误重编码
  if (!text.includes(proxyUrl.origin) && !text.includes(proxyUrl.host)) return buffer;

  return text
    .split(`${proxyUrl.origin}${PROXY_PATH}`)
    .join('')
    .split(proxyUrl.host)
    .join(target.host);
}

// ── 上游响应 ─────────────────────────────────────────────

async function rewriteUpstreamResponse(
  upstream: Response,
  target: URL,
  proxyUrl: URL,
  env: Env,
  proxyIsHttps: boolean,
  isHeadRequest: boolean
): Promise<Response> {
  const headers = new Headers(upstream.headers);
  const rawSetCookies = getAllSetCookie(headers);
  headers.delete('Set-Cookie');
  for (const cookie of rawSetCookies) {
    headers.append('Set-Cookie', rewriteSetCookie(cookie, target, proxyIsHttps));
  }
  for (const name of STRIP_RESPONSE_HEADERS) {
    headers.delete(name);
  }
  headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');

  const location = upstream.headers.get('Location');
  if (upstream.status >= 300 && upstream.status < 400 && location) {
    const redirectTarget = resolveRedirect(location, target);
    if (!redirectTarget) {
      return errorPage(502, '无法解析目标站跳转', '目标站返回了无效的跳转地址。');
    }
    if (isPrivateProxyHost(redirectTarget.hostname)) {
      return errorPage(403, '目标站跳转被阻止', '跳转地址指向内网或 IP 直连地址。');
    }
    const allowedHosts = await loadAllowedProxyHosts(env);
    if (!isProxyHostAllowed(redirectTarget.hostname, allowedHosts)) {
      return errorPage(
        403,
        '目标站跳转被阻止',
        `跳转目标 ${redirectTarget.hostname} 不在可代理范围内。`
      );
    }
    headers.set('Location', `${proxyUrl.origin}${PROXY_PATH}${redirectTarget.href}`);
    headers.delete('Content-Encoding');
    headers.delete('Content-Length');
    return new Response(null, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers,
    });
  }

  const contentType = upstream.headers.get('Content-Type') || '';
  if (isHeadRequest || !isTextualContentType(contentType)) {
    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers,
    });
  }

  const bytes = new Uint8Array(await upstream.arrayBuffer());
  const encoding = detectCharset(contentType, bytes);
  let text: string;
  try {
    text = new TextDecoder(encoding).decode(bytes);
  } catch {
    // 不认识的 charset 名称统一按 UTF-8 处理，避免整页白屏
    text = new TextDecoder('utf-8').decode(bytes);
  }

  if (contentType.toLowerCase().includes('text/html') && /<html[\s>]/i.test(text)) {
    headers.set('Content-Type', 'text/html; charset=utf-8');
    headers.delete('Content-Encoding');
    headers.delete('Content-Length');
    return new Response(buildBootstrapPage(applyLocationAliases(text)), {
      status: upstream.status,
      statusText: upstream.statusText,
      headers,
    });
  }

  let body = text;
  if (contentType.toLowerCase().includes('html') || contentType.toLowerCase().includes('javascript')) {
    body = applyLocationAliases(body);
  }
  body = rewriteAbsoluteUrls(body, proxyUrl.origin);

  headers.set('Content-Type', withUtf8Charset(contentType));
  headers.delete('Content-Encoding');
  headers.delete('Content-Length');
  return new Response(body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers,
  });
}

function isTextualContentType(contentType: string): boolean {
  const value = contentType.toLowerCase();
  return (
    value.startsWith('text/') ||
    value.includes('application/json') ||
    value.includes('application/javascript') ||
    value.includes('application/x-javascript') ||
    value.includes('application/xml') ||
    value.includes('application/xhtml+xml') ||
    value.includes('image/svg+xml')
  );
}

function resolveRedirect(location: string, target: URL): URL | null {
  try {
    const resolved = new URL(location, target);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null;
    return resolved;
  } catch {
    return null;
  }
}

function getAllSetCookie(headers: Headers): string[] {
  const source = headers as Headers & { getAll?: (name: string) => string[] };
  if (typeof source.getAll === 'function') {
    try {
      return source.getAll('Set-Cookie');
    } catch {
      // 某些运行时只允许对 Set-Cookie 调用 getAll；失败时走单值兜底
    }
  }
  const single = headers.get('Set-Cookie');
  return single ? [single] : [];
}

/** 把目标站 Cookie 收紧到 /proxy/<origin><path>，并去掉 Domain 限制到代理域名。 */
export function rewriteSetCookie(rawCookie: string, target: URL, proxyIsHttps: boolean): string {
  const parts = rawCookie.split(';');
  const head = (parts.shift() || '').trim();
  const kept: string[] = [];
  let rawPath = '/';

  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const separator = trimmed.indexOf('=');
    const name = (separator === -1 ? trimmed : trimmed.slice(0, separator)).trim().toLowerCase();
    if (name === 'path') {
      rawPath = trimmed.slice(separator + 1).trim();
      continue;
    }
    if (name === 'domain' || name === 'secure') continue;
    kept.push(trimmed);
  }

  let cookiePath: string;
  try {
    cookiePath = new URL(rawPath || '/', target).href;
  } catch {
    cookiePath = new URL('/', target).href;
  }
  kept.push(`Path=${PROXY_PATH}${cookiePath}`);
  if (proxyIsHttps) kept.push('Secure');

  return [head, ...kept].join('; ');
}

function detectCharset(contentType: string, bytes: Uint8Array): string {
  const headerMatch = /charset\s*=\s*"?([^\s;"']+)/i.exec(contentType || '');
  if (headerMatch) return headerMatch[1];

  if ((contentType || '').toLowerCase().includes('text/html')) {
    const preview = new TextDecoder('utf-8').decode(bytes.slice(0, 4096));
    const metaMatch = /charset\s*=\s*["']?\s*([^\s"';>]+)/i.exec(preview);
    if (metaMatch) return metaMatch[1];
  }

  return 'utf-8';
}

function withUtf8Charset(contentType: string): string {
  if (!contentType) return 'text/plain; charset=utf-8';
  return /charset\s*=/i.test(contentType)
    ? contentType.replace(/charset\s*=\s*[^\s;]+/i, 'charset=utf-8')
    : `${contentType}; charset=utf-8`;
}

/** 目标页脚本里的 location 关键字统一换成注入的代理 location，再交给客户端执行。 */
function applyLocationAliases(text: string): string {
  return text
    .split('window.location').join('window.__location__yproxy__')
    .split('document.location').join('document.__location__yproxy__')
    .split('location.href').join('__location__yproxy__.href')
    .split('location.replace(').join('__location__yproxy__.replace(')
    .split('location.assign(').join('__location__yproxy__.assign(');
}

/** 非 HTML 文本里的绝对 URL 也改走代理，避免 JS/CSS 直接回源绕过白名单。 */
function rewriteAbsoluteUrls(text: string, proxyOrigin: string): string {
  const prefix = `${proxyOrigin}${PROXY_PATH}`;
  return text.replace(/https?:\/\/[^\s'"]+/g, (match) => {
    if (match.startsWith('http://www.w3.org/') || match.startsWith('https://www.w3.org/')) {
      return match;
    }
    if (match.startsWith(prefix)) return match;
    return `${prefix}${match}`;
  });
}

// ── 响应构造 ─────────────────────────────────────────────

/** 生成只包含引导脚本的页面：原始 HTML 以 base64 内嵌，客户端再 document.write。 */
export function buildBootstrapPage(html: string): string {
  const payload = bytesToBase64(new TextEncoder().encode(html));
  return (
    '<!DOCTYPE html><html><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<script>' +
    PROXY_CLIENT_SCRIPT +
    '\nwindow.__atlasApplyProxyDocument__(' +
    JSON.stringify(payload) +
    ');</script></head><body></body></html>'
  );
}

/** Worker 内分块 btoa，避免 String.fromCharCode 参数过多导致栈溢出。 */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}

function readCookieValues(cookieHeader: string, name: string): string[] {
  if (!cookieHeader) return [];
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(?:^|;\\s*)${escaped}=([^;]*)`, 'g');
  const values: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(cookieHeader)) !== null) {
    values.push(match[1]);
  }
  return values;
}

function authRequiredPage(
  secure: boolean,
  clearCookie: boolean,
  env: Env,
  requestHostname: string
): Response {
  const headers: Record<string, string> = {};
  if (clearCookie) {
    headers['Set-Cookie'] = buildClearProxyCookie(
      secure,
      resolveProxyCookieDomain(env, requestHostname)
    );
  }
  return errorPage(
    401,
    '请先登录 Atlas',
    '站内代理仅对已登录用户开放。登录后重新打开顶栏代理开关即可使用。',
    headers
  );
}

function errorPage(
  status: number,
  title: string,
  detail: string,
  extraHeaders: Record<string, string> = {},
  homeUrl = 'https://atlas.wort.uk'
): Response {
  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} · Atlas 代理</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 24px;
    background: radial-gradient(circle at 20% 0%, #fdf3dd 0%, #f7f2ea 45%, #efe9df 100%);
    color: #292524; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif;
  }
  main {
    width: min(440px, 100%); padding: 32px; border-radius: 20px;
    background: rgba(255,255,255,.88); border: 1px solid rgba(120, 96, 60, .18);
    box-shadow: 0 24px 60px rgba(80, 60, 20, .12); backdrop-filter: blur(10px);
  }
  .badge { margin: 0 0 14px; font-size: 11px; letter-spacing: .16em; font-weight: 700; color: #a16207; }
  h1 { margin: 0 0 10px; font-size: 22px; line-height: 1.3; }
  p { margin: 0 0 22px; font-size: 14px; line-height: 1.7; color: #57534e; }
  a {
    display: inline-flex; align-items: center; justify-content: center; width: 100%;
    padding: 11px 16px; border-radius: 12px; text-decoration: none; font-size: 14px; font-weight: 600;
    color: #1c1917; background: linear-gradient(135deg, #f6c453, #e39a2d);
    box-shadow: 0 10px 24px rgba(227, 154, 45, .28);
  }
</style>
</head>
<body>
<main>
  <p class="badge">ATLAS PROXY · ${status}</p>
  <h1>${escapeHtml(title)}</h1>
  <p>${escapeHtml(detail)}</p>
  <a href="${escapeHtml(homeUrl)}">返回 Atlas 首页</a>
</main>
</body>
</html>`;

  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      ...extraHeaders,
    },
  });
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
