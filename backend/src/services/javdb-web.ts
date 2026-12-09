/**
 * JavDB 网页抓取公共部分：带登录 cookie 的请求、作品列表解析、搜索与实体路径。
 *
 * 为何在 Worker 内抓取：GitHub Actions 机房 IP 会被 Cloudflare 拦截（403），
 * Worker 出口实测可直连，因此榜单与关注同步都在 Worker 内完成。
 *
 * 约束：解析依赖站点当前 DOM（`.movie-list > .item`、搜索页 `#actors/#makers/...`），
 * 站点改版时这里会先失效，表现为条目数为 0。
 */
import type { Env } from '@/types';
import { loadJavdbSession, saveJavdbSession } from './javdb-session';

const REQUEST_TIMEOUT_MS = 20_000;
const MAX_RETRIES = 2;
/** 登录态续期间隔：按天续期即可，避免每次抓取都写库 */
const SESSION_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;

const WEB_HEADERS = {
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
  accept: 'text/html,application/xhtml+xml',
  'accept-language': 'zh-CN,zh;q=0.9',
};

const SEARCH_CONTAINERS: Record<string, string> = {
  actor: 'actors',
  maker: 'makers',
  director: 'directors',
  series: 'series',
};

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ');
}

/** 拉取网页；cookie 可为空（有码榜与即将发售匿名可抓）；403/429 视为被拦截 */
export async function fetchJavdbHtml(env: Env, path: string, cookie = ''): Promise<string> {
  const base = (env.JAVDB_WEB_BASE || 'https://javdb.com').replace(/\/$/, '');
  const cookieHeader = cookie ? `over18=1; ${cookie}` : 'over18=1';
  let lastError: unknown;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    if (attempt > 0) await sleep(1_500 * attempt);
    try {
      const response = await fetch(`${base}${path}`, {
        headers: { ...WEB_HEADERS, cookie: cookieHeader },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (response.status === 403 || response.status === 429) {
        throw new Error(`HTTP ${response.status}（被 Cloudflare 拦截）`);
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const html = await response.text();
      // 登录墙与挑战页通常只有几百字节，直接判失败避免解析出空列表
      if (html.length < 2_000) throw new Error(`unexpected short page (${html.length} bytes)`);
      // 登录态顺手按天续期；匿名抓取不处理，避免把游客会话写进库
      await maybeRefreshJavdbSession(env, response, cookie).catch((error) =>
        console.error('[javdb-session] 自动续期失败：', error)
      );
      return html;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export type JavdbLoginState = 'ok' | 'not-logged-in' | 'blocked' | 'error';

export interface JavdbLoginCheck {
  state: JavdbLoginState;
  /** JavDB 在校验请求中重发的 _jdb_session；未重发时为 null */
  refreshedCookie: string | null;
  /** 重发会话的过期时间（毫秒）；Cookie 请求头本身不携带过期时间，只能从这里取 */
  expiresAt: number | null;
}

/**
 * 从响应头读取 JavDB 重发的 _jdb_session 及其过期时间。
 *
 * 登录态下 JavDB 每次响应都会带上新的 _jdb_session（实测有效期 15 天），
 * 用它入库可以保证记录的有效期与实际 cookie 一致，而不是沿用粘贴时那份旧值的剩余寿命。
 */
function readRefreshedSession(headers: Headers): { value: string; expiresAt: number | null } | null {
  const getSetCookie = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  const list = typeof getSetCookie === 'function' ? getSetCookie.call(headers) : [];

  for (const raw of list) {
    const [pair, ...attrs] = raw.split(';');
    const trimmed = pair.trim();
    const eq = trimmed.indexOf('=');
    if (eq <= 0 || trimmed.slice(0, eq) !== '_jdb_session') continue;

    // Set-Cookie 的值可能带引号，入库前去掉
    const value = trimmed.slice(eq + 1).replace(/^"(.*)"$/, '$1');
    let expiresAt: number | null = null;
    for (const attr of attrs) {
      const item = attr.trim();
      // 同时存在时浏览器以 Max-Age 为准
      const maxAge = /^max-age=(\d+)$/i.exec(item);
      if (maxAge) {
        expiresAt = Date.now() + Number(maxAge[1]) * 1000;
        break;
      }
      const expires = /^expires=(.+)$/i.exec(item);
      if (expires) {
        const ts = Date.parse(expires[1]);
        if (!Number.isNaN(ts)) expiresAt = ts;
      }
    }
    return { value, expiresAt };
  }
  return null;
}

/**
 * 校验 cookie 是否处于登录态：TOP250 需要登录，匿名访问会返回登入页（0 条目）。
 *
 * 用于保存 Cookie 前的校验：无效值一旦入库，无码榜与 TOP250 只会表现为静默跳过，
 * 很难定位到是粘贴内容的问题。
 */
export async function checkJavdbLogin(env: Env, cookie: string): Promise<JavdbLoginCheck> {
  const base = (env.JAVDB_WEB_BASE || 'https://javdb.com').replace(/\/$/, '');
  try {
    const response = await fetch(`${base}/rankings/top`, {
      headers: { ...WEB_HEADERS, cookie: `over18=1; ${cookie}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (response.status === 403 || response.status === 429) {
      return { state: 'blocked', refreshedCookie: null, expiresAt: null };
    }
    if (!response.ok) return { state: 'error', refreshedCookie: null, expiresAt: null };

    const html = await response.text();
    if (!/<div class="item">/.test(html)) {
      return { state: 'not-logged-in', refreshedCookie: null, expiresAt: null };
    }
    const refreshed = readRefreshedSession(response.headers);
    return {
      state: 'ok',
      refreshedCookie: refreshed ? `_jdb_session=${refreshed.value}` : null,
      expiresAt: refreshed?.expiresAt ?? null,
    };
  } catch {
    return { state: 'error', refreshedCookie: null, expiresAt: null };
  }
}

/**
 * 按天滚动续期登录会话：抓取成功后把 JavDB 重发的 _jdb_session 写回库。
 *
 * 约束：
 *   - 匿名抓取（cookie 为空）不处理，否则会把游客会话写进库；
 *   - 距上次保存/续期不足 24 小时直接跳过，避免每次抓取都写库；
 *   - 会话已过期时重发的只是游客会话，覆盖会丢失登录态，因此不续期。
 */
async function maybeRefreshJavdbSession(env: Env, response: Response, sentCookie: string): Promise<void> {
  if (!sentCookie) return;
  const secret = env.RANKINGS_IMPORT_SECRET;
  if (!secret) return;
  const refreshed = readRefreshedSession(response.headers);
  if (!refreshed) return;

  const session = await loadJavdbSession(env.DB, secret);
  if (!session) return;
  if (Date.now() - session.updatedAt < SESSION_REFRESH_INTERVAL_MS) return;
  if (!session.expiresAt || session.expiresAt <= Date.now()) return;

  const pairs = session.cookie.split(';').map((item) => item.trim()).filter(Boolean);
  const next = `_jdb_session=${refreshed.value}`;
  const index = pairs.findIndex((item) => item.startsWith('_jdb_session='));
  if (index >= 0) pairs[index] = next;
  else pairs.push(next);

  await saveJavdbSession(env.DB, secret, {
    cookie: pairs.join('; '),
    expiresAt: refreshed.expiresAt,
  });
}

export interface ParsedMovie {
  id: string;
  code: string;
  title: string;
  cover: string;
  releaseDate: string;
}

/** 解析 `.movie-list` 条目；榜单页与实体页结构一致，顺序即页面顺序 */
export function parseMovieItems(html: string): ParsedMovie[] {
  const items: ParsedMovie[] = [];
  for (const chunk of html.split('<div class="item">').slice(1)) {
    const box = /<a\b[^>]*href="\/v\/([A-Za-z0-9]+)"[^>]*>/i.exec(chunk);
    if (!box) continue;
    const codeMatch = /<strong>([^<]+)<\/strong>/.exec(chunk);
    const code = decodeEntities(codeMatch?.[1] ?? '').trim();
    if (!code) continue;
    const titleMatch = /\btitle="([^"]*)"/i.exec(box[0]);
    const coverMatch = /<img\b[^>]*\bsrc="([^"]+)"[^>]*>/i.exec(chunk);
    const dateMatch = /<div class="meta">\s*([\d-]{8,10})\s*<\/div>/.exec(chunk);
    items.push({
      id: box[1],
      code,
      title: decodeEntities(titleMatch?.[1] ?? '').trim() || code,
      cover: decodeEntities(coverMatch?.[1] ?? '').trim(),
      releaseDate: (dateMatch?.[1] ?? '').trim(),
    });
  }
  return items;
}

export interface EntityCandidate {
  id: string;
  name: string;
  aliases: string[];
}

/**
 * 解析搜索结果里的实体候选。
 * 实体区块形如 `<div id="actors"><a href="/actors/xx" title="主名, 别名">`。
 */
export function parseEntitySearch(html: string, kind: string): EntityCandidate[] {
  const containerId = SEARCH_CONTAINERS[kind];
  if (!containerId) return [];
  const start = html.indexOf(`<div id="${containerId}"`);
  if (start < 0) return [];
  // 每个结果区块在自己的 <section> 内，截到最近的 </section> 避免误读其它区块
  const sectionEnd = html.indexOf('</section>', start);
  const chunk = html.slice(start, sectionEnd > start ? sectionEnd : start + 40_000);

  const results: EntityCandidate[] = [];
  const seen = new Set<string>();
  const anchorRe = /<a\b[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorRe.exec(chunk)) !== null) {
    const tag = match[0];
    const hrefMatch = /\bhref="([^"]*)"/i.exec(tag);
    if (!hrefMatch) continue;
    const pathMatch = new RegExp(`^/${containerId}/([A-Za-z0-9]+)`).exec(decodeEntities(hrefMatch[1]));
    if (!pathMatch) continue;
    const id = pathMatch[1];
    if (seen.has(id)) continue;

    const titleMatch = /\btitle="([^"]*)"/i.exec(tag);
    const rawTitle = decodeEntities(titleMatch?.[1] ?? '');
    const names = rawTitle
      .split(/[,，]/)
      .map((part) => part.trim())
      // 厂商结果的 title 会附带「含 N 部影片」，只保留名称
      .map((part) => part.replace(/^含\s*\d+\s*部影片$/, '').trim())
      .filter(Boolean);
    if (names.length === 0) continue;

    seen.add(id);
    results.push({ id, name: names[0], aliases: names.slice(1) });
  }
  return results;
}

/** 实体类型 → 网页路径段（actors / makers / directors / series） */
export function entityPath(kind: string, id: string): string {
  const containerId = SEARCH_CONTAINERS[kind];
  if (!containerId) throw new Error(`UNSUPPORTED_TYPE: ${kind}`);
  return `/${containerId}/${id}`;
}

/** 搜索页路径；kind 为空表示全类型搜索 */
export function searchPath(keyword: string, kind?: string): string {
  const params = new URLSearchParams({ q: keyword });
  if (kind && SEARCH_CONTAINERS[kind]) params.set('f', kind);
  return `/search?${params}`;
}
