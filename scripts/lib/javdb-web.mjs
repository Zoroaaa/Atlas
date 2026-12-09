/**
 * JavDB 网页抓取公共模块：匿名请求 javdb.com 并解析榜单、实体搜索结果与作品列表。
 *
 * 背景：官方 App API 的登录/设备注册已切到原生签名协议（X-JD-*），旧签名客户端
 * 一律返回 UpgradeRequired；榜单、搜索与实体页均可通过网页访问。
 *
 * 约束：无码榜与 TOP250 需要登录，依赖 JAVDB_COOKIE；未注入时这些页面会落到登录墙。
 */

const WEB_BASE = (process.env.JAVDB_WEB_BASE || 'https://javdb.com').replace(/\/$/, '');
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_RETRIES = 2;
// 站点对高频请求会返回 403，退避时间必须明显大于普通错误
const BLOCKED_BACKOFF_MS = 60_000;
// 无码榜、TOP250 等页面要求登录，会话 cookie 由环境变量注入，缺失时只影响需要登录的页面
const AUTH_COOKIE = (process.env.JAVDB_COOKIE || '').trim();

const HEADERS = {
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
  // 未确认年龄时站点会挡住列表页，直接带上 over18；登录 cookie 追加在后面
  cookie: AUTH_COOKIE ? `over18=1; ${AUTH_COOKIE}` : 'over18=1',
  referer: `${WEB_BASE}/`,
};

/** 是否已注入登录 cookie（无码榜与 TOP250 必需） */
export function hasAuthCookie() {
  return Boolean(AUTH_COOKIE);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function decodeEntities(text) {
  return String(text || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ');
}

/** 请求网页并返回 HTML；403/429 视为限流，长时间退避后重试 */
export async function fetchHtml(path, { retries = MAX_RETRIES } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const response = await fetch(`${WEB_BASE}${path}`, {
        headers: HEADERS,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (response.status === 403 || response.status === 429 || response.status >= 500) {
        const error = new Error(`HTTP ${response.status}`);
        error.blocked = true;
        throw error;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const html = await response.text();
      // 登录墙/风控页通常只有几百字节，这里直接判失败，避免解析出空榜单
      if (html.length < 2000) throw new Error(`unexpected short page (${html.length} bytes)`);
      return html;
    } catch (err) {
      lastError = err;
      if (attempt < retries) {
        const backoff = err.blocked
          ? BLOCKED_BACKOFF_MS * (attempt + 1)
          : 5_000 * (attempt + 1) + Math.random() * 2_000;
        await sleep(backoff);
      }
    }
  }
  throw lastError;
}

/**
 * 解析 `.movie-list` 中的作品条目。榜单页与实体页结构一致。
 * 返回顺序即页面顺序（榜单页顺序就是名次）。
 */
export function parseMovieItems(html) {
  const items = [];
  const chunks = String(html).split('<div class="item">').slice(1);
  for (const chunk of chunks) {
    const box = /<a\b[^>]*href="\/v\/([A-Za-z0-9]+)"[^>]*>/i.exec(chunk);
    if (!box) continue;
    const tag = box[0];
    const titleMatch = /\btitle="([^"]*)"/i.exec(tag);
    const codeMatch = /<strong>([^<]+)<\/strong>/i.exec(chunk);
    const dateMatch = /<div class="meta">\s*([\d-]{8,10})\s*<\/div>/i.exec(chunk);
    const coverMatch = /<img\b[^>]*\bsrc="([^"]+)"[^>]*>/i.exec(chunk);

    const code = decodeEntities(codeMatch?.[1] || '').trim();
    if (!code) continue;
    items.push({
      id: box[1],
      code,
      title: decodeEntities(titleMatch?.[1] || '').trim() || code,
      cover: decodeEntities(coverMatch?.[1] || '').trim(),
      releaseDate: (dateMatch?.[1] || '').trim(),
      url: `https://javdb.com/v/${box[1]}`,
    });
  }
  return items;
}

const SEARCH_CONTAINERS = {
  actor: 'actors',
  maker: 'makers',
  director: 'directors',
  series: 'series',
};

const SEARCH_TYPES = {
  actor: 'actor',
  maker: 'maker',
  director: 'director',
  series: 'series',
};

/**
 * 解析搜索结果页里的实体候选。
 * 站点的实体区块形如 `<div id="actors"> <a href="/actors/xx" title="主名, 别名">`。
 * 返回 [{ id, name, aliases }]，别名用于后续匹配旧艺名/中文名。
 */
export function parseEntitySearch(html, kind) {
  const containerId = SEARCH_CONTAINERS[kind];
  if (!containerId) return [];
  const source = String(html);
  const start = source.indexOf(`<div id="${containerId}"`);
  if (start < 0) return [];
  // 每个搜索结果区块都在自己的 <section> 内，截到最近的 </section> 避免误读其它区块
  const sectionEnd = source.indexOf('</section>', start);
  const chunk = source.slice(start, sectionEnd > start ? sectionEnd : start + 40_000);

  const results = [];
  const seen = new Set();
  const anchorRe = /<a\b[^>]*>/gi;
  let match;
  while ((match = anchorRe.exec(chunk)) !== null) {
    const tag = match[0];
    const hrefMatch = /\bhref="([^"]*)"/i.exec(tag);
    if (!hrefMatch) continue;
    const pathMatch = new RegExp(`^/${containerId}/([A-Za-z0-9]+)`).exec(decodeEntities(hrefMatch[1]));
    if (!pathMatch) continue;
    const id = pathMatch[1];
    if (seen.has(id)) continue;

    const titleMatch = /\btitle="([^"]*)"/i.exec(tag);
    const rawTitle = decodeEntities(titleMatch?.[1] || '');
    const names = rawTitle
      .split(/[,，]/)
      .map((part) => part.trim())
      // 厂商搜索结果的 title 会附带「含 N 部影片」，只保留名称
      .map((part) => part.replace(/^含\s*\d+\s*部影片$/, '').trim())
      .filter(Boolean);
    if (names.length === 0) continue;

    seen.add(id);
    results.push({ id, name: names[0], aliases: names.slice(1) });
  }
  return results;
}

/** 实体类型 → 网页路径段（actors / makers / directors / series） */
export function entityPath(kind, id) {
  const containerId = SEARCH_CONTAINERS[kind];
  if (!containerId) throw new Error(`UNSUPPORTED_TYPE: ${kind}`);
  return `/${containerId}/${id}`;
}

/** 搜索页路径；kind 为空表示全类型搜索 */
export function searchPath(keyword, kind) {
  const params = new URLSearchParams({ q: keyword });
  const type = SEARCH_TYPES[kind];
  if (type) params.set('f', type);
  return `/search?${params}`;
}
