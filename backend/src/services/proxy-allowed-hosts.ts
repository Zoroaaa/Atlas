/**
 * 站内代理的域名白名单：只允许已收录的源站及其静态资源域名。
 *
 * 约束：动态部分只读取系统级搜索源（owner_id IS NULL），避免用户私有源把任意域名
 * 提升为全站可代理；白名单按后缀匹配，父域条目自动覆盖其子域。
 */
import type { Env } from '@/types';
import { listActiveSystemSourceUrls } from '@/repositories/search-source-repository';

/**
 * 代码级补充域名：Provider 直接依赖、但未必出现在 search_sources 里的站点与 CDN。
 * 只放「源站正常渲染所必需」的域名，不做通用代理白名单。
 */
const EXTRA_ALLOWED_HOSTS = [
  // JAV：源站、图床与元数据
  'javbus.com',
  'javdb.com',
  'jdbstatic.com',
  'dmm.co.jp',
  'mgstage.com',
  'minnano-av.com',
  // 动漫：元数据、磁力与封面
  'bgm.tv',
  'bangumi.tv',
  'mikanani.me',
  'mikanime.tv',
  'dmhy.org',
  'nyaa.si',
  'animetosho.org',
  'anidb.net',
  'anilist.co',
  'myanimelist.net',
  'livechart.me',
  // 影视：元数据、评分与备用检索站
  'themoviedb.org',
  'image.tmdb.org',
  'douban.com',
  'imdb.com',
  'letterboxd.com',
  'trakt.tv',
  'yts.mx',
  '1337x.to',
  'lightbt.top',
  // 漫画 / 小说：API、封面与下载
  'mangadex.org',
  'mangaupdates.com',
  'zxcs.zip',
  'qishuxia.com',
  'biqugezwx.com',
  'xqishuta.org',
  // 封面 / 电子书检索
  'annas-archive.org',
  'annas-archive.gl',
  'annas-archive.pk',
  'annas-archive.gd',
  'z-library.sk',
  'z-lib.sk',
  'z-lib.to',
  'z-lib.se',
  'z-lib.org',
];

/** 白名单缓存：避免每个子资源请求都查一次 D1 */
const HOST_CACHE_TTL_MS = 5 * 60_000;

interface HostCache {
  hosts: Set<string>;
  loadedAt: number;
}

let hostCache: HostCache | null = null;

const SOURCE_HOST_RE = /^https?:\/\/([^/?#:]+)/i;

/** www 前缀不参与匹配，保留父域即可覆盖 www 与各子域 */
function normalizeHostSuffix(host: string): string {
  return host.trim().toLowerCase().replace(/^www\./, '');
}

/** 判断 host 是否命中白名单（含子域）。 */
export function isProxyHostAllowed(hostname: string, allowedHosts: Set<string>): boolean {
  const host = hostname.trim().toLowerCase();
  if (!host) return false;
  for (const suffix of allowedHosts) {
    if (host === suffix || host.endsWith(`.${suffix}`)) return true;
  }
  return false;
}

/** 读取系统搜索源的站点域名；数据库异常时只保留代码级白名单（fail-closed）。 */
export async function loadAllowedProxyHosts(env: Env): Promise<Set<string>> {
  const now = Date.now();
  if (hostCache && now - hostCache.loadedAt < HOST_CACHE_TTL_MS) {
    return hostCache.hosts;
  }

  const hosts = new Set(EXTRA_ALLOWED_HOSTS.map(normalizeHostSuffix));
  try {
    const rows = await listActiveSystemSourceUrls(env.DB);
    for (const row of rows) {
      for (const raw of [row.homepage_url, row.url_template]) {
        if (!raw) continue;
        const match = SOURCE_HOST_RE.exec(raw);
        if (match) hosts.add(normalizeHostSuffix(match[1]));
      }
    }
  } catch (error) {
    console.error('[proxy] load allowed hosts failed:', error);
  }

  hostCache = { hosts, loadedAt: now };
  return hosts;
}

/** 测试用：清空模块级缓存，避免用例之间互相污染。 */
export function resetProxyHostCache(): void {
  hostCache = null;
}
