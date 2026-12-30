/**
 * JAV 路由：榜单 / TOP250 / 女优、番号详情、实体作品、种子与封面代理。
 *
 * 约束：仅 proxy-image 注册在 authMiddleware 之前（匿名可访问），其余接口均需登录；
 * 抓取与解析逻辑统一在 services/jav-utils.ts，本文件只做编排与缓存。
 */
import { Hono } from 'hono';
import { Env } from '@/types';
import { authMiddleware } from '@/middleware';
import {
  fetchJavbusDetailWithMagnets,
  fetchJavbusDetailHtml,
  describeJavbusFetchError,
  get,
  parseGrid,
  parseJavDetail,
  normalizeJavCode,
  normalizeJavbusEntityPath,
  JAV_HEADERS,
  type JavItem,
} from '@/services/jav-utils';
import { inspectJavCode } from '@codeseek/shared/utils';
import {
  JAV_RANKING,
  JAV_TOP250,
  JAV_TOP250_SECTION_KEYS,
  JAV_TOP250_YEARS,
  GENRE_REC,
  GENRE_WORKS,
  JAV_RANKING_ARCHIVE,
  JAV_TAG_STATS,
  JAV_ACTRESS_LIBRARY,
  type JavTop250SectionKey,
} from '@/constants';
import { getJavRankingSnapshot } from '@/services/ranking-snapshot';
import { getTop250Snapshot } from '@/services/ranking-archive';
import {
  listRankingHistoryCycles,
  getRankingHistoryEntries,
  isRankingHistoryListType,
  isRankingHistorySection,
} from '@/services/ranking-history';
import { getHotActressRanking } from '@/services/actress-ranking';
import { listJavTags } from '@/services/jav-tag-stats';
import { listActressLibrary, persistActressDetail } from '@/services/actress-library';
import { fetchActressDetail } from '@/services/actress-search';
import { resolveActressKeyword } from '@/services/alias-resolver';
import { getCachedJson, putCachedJson } from '@/services/recommendation-utils';
import { enrichDataRecordFromDetail } from '@/services/data-storage';
import { getLibraryJavDetail } from '@/services/library-detail';
import { upsertWorksToLibrary } from '@/services/library-writer';
import { success, error } from '@/utils';
import { checkRateLimitD1 } from '@/utils/rate-limit';
import { checkIsAdmin } from '@/middleware/auth';
import { getGenreByKey } from '@/repositories/genre-repository';
import { listCodeRankingHistory } from '@/repositories/jav-ranking-history-repository';
import { getGenreRecommendations } from '@/services/genre-recommendation';
import { getGenreWorks } from '@/services/genre-works';
import {
  rankingCacheKeyUrl,
  top250CacheKeyUrl,
} from '@/services/ranking-cache';
import {
  coverObjectRef,
  isAllowedCoverHost,
  normalizeCoverUrl,
  previewObjectRef,
} from '@/services/media-key';
import {
  MAX_COVER_BYTES,
  buildCoverFetchHeaders,
  cachePreviewImages,
  clearCoverTombstone,
  coverPublicUrl,
  detectImageMime,
  hasFreshCoverTombstone,
  migrateLegacyPreviewObject,
  putCoverObject,
  putCoverTombstone,
  readBodyWithLimit,
} from '@/services/media-store';

export const javRoutes = new Hono<{ Bindings: Env }>();

/** 拦截私有 / 回环 / 链路本地地址，防止图片代理被当成内网探测跳板（SSRF）。 */
function isPrivateIP(hostname: string): boolean {
  const privatePatterns = [
    /^127\./,
    /^10\./,
    /^172\.(1[6-9]|2\d|3[01])\./,
    /^192\.168\./,
    /^169\.254\./,
    /^::1$/,
    /^fc00:/i,
    /^fe80:/i,
    /^localhost$/i,
  ];
  return privatePatterns.some(pattern => pattern.test(hostname));
}

/** 1x1 透明 GIF（错误时返回，避免 <img> 标签触发 ORB） */
const FALLBACK_GIF = new Uint8Array([71, 73, 70, 56, 57, 97, 1, 0, 1, 0, 0, 0, 0, 44, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 68, 1, 0, 59]);

/** 分页参数：非法值回落默认，pageSize 不超过服务端上限 */
function readPagination(
  query: (key: string) => string | undefined,
  defaultPageSize: number,
  maxPageSize: number
): { page: number; pageSize: number } {
  const rawPage = Number.parseInt(query('page') ?? '', 10);
  const rawSize = Number.parseInt(query('pageSize') ?? '', 10);
  return {
    page: Math.max(1, Number.isFinite(rawPage) ? rawPage : 1),
    pageSize: Math.min(
      maxPageSize,
      Math.max(1, Number.isFinite(rawSize) ? rawSize : defaultPageSize)
    ),
  };
}

/** 返回 1x1 透明 GIF：图片代理任何失败分支都走这里，避免 <img> 收到非图片响应触发 ORB。 */
function fallbackImage(maxAgeSeconds = 0): Response {
  return new Response(FALLBACK_GIF, {
    status: 200,
    headers: {
      'Content-Type': 'image/gif',
      'Cache-Control': maxAgeSeconds > 0 ? `public, max-age=${maxAgeSeconds}` : 'no-store',
      'Cross-Origin-Resource-Policy': 'cross-origin',
    },
  });
}

// 单 IP 每分钟回源上限（isolate 内近似值，硬限流交给 Cloudflare WAF/限流规则）
const UPSTREAM_FETCH_LIMIT = 300;
// 计数表只存在当前 isolate；超过 5000 个 IP 直接整体清空，防止长驻实例内存无限增长
const upstreamFetchWindows = new Map<string, { count: number; resetAt: number }>();

function allowUpstreamFetch(ip: string): boolean {
  const now = Date.now();
  const row = upstreamFetchWindows.get(ip);
  if (!row || row.resetAt <= now) {
    if (upstreamFetchWindows.size > 5000) upstreamFetchWindows.clear();
    upstreamFetchWindows.set(ip, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (row.count >= UPSTREAM_FETCH_LIMIT) return false;
  row.count += 1;
  return true;
}

// 封面图片代理：匿名可访问，必须注册在 authMiddleware 之前
javRoutes.get('/proxy-image', async (c) => {
  const rawUrl = c.req.query('url');
  if (!rawUrl) {
    return c.json({ success: false, error: { code: 'MISSING_URL', message: '缺少url参数' } }, 400);
  }

  let targetUrl: string;
  try {
    targetUrl = decodeURIComponent(rawUrl);
  } catch {
    return fallbackImage();
  }

  // 历史数据可能存的是旧代理地址：先解包再校验内层 host。
  // 回填链路（coverObjectRef）也是先归一化，两条链路必须一致，否则旧数据必 403。
  const normalizedUrl = normalizeCoverUrl(targetUrl);
  if (!normalizedUrl) {
    console.warn('Proxy image invalid url:', targetUrl);
    return fallbackImage();
  }

  let parsed: URL;
  try {
    parsed = new URL(normalizedUrl);
  } catch {
    return fallbackImage();
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return fallbackImage();
  }

  if (isPrivateIP(parsed.hostname)) {
    console.warn('SSRF attempt blocked:', parsed.hostname);
    return fallbackImage();
  }

  // JavDB 封面 CDN 使用 c0/c1/... 子域，按受控后缀放行
  if (!isAllowedCoverHost(parsed.hostname)) {
    console.warn('Proxy image forbidden host:', parsed.hostname);
    return fallbackImage();
  }

  // 预览图走独立命名空间：R2 管理按命名空间把 JAV 封面与预览图分开统计
  const previewKind = c.req.query('kind') === 'preview';
  const objectRef = previewKind
    ? await previewObjectRef(normalizedUrl)
    : await coverObjectRef(normalizedUrl);
  if (!objectRef) return fallbackImage();

  // 边缘缓存：只缓存 302，避免每次请求都做 R2 head；GIF 与直出字节交给浏览器缓存
  const edgeCache = typeof caches === 'undefined' ? null : caches.default;
  const cacheKey = edgeCache ? new Request(c.req.url, { method: 'GET' }) : null;
  if (edgeCache && cacheKey) {
    const cached = await edgeCache.match(cacheKey);
    if (cached) return cached;
  }

  // R2 命中：生产环境 302 到 CDN，本地开发/未配置公网域名时直接从 R2 读字节。
  // key 是 URL 的纯函数，这里不查 D1（旧预览图迁移的账本同步除外）。
  const serveCached = async (objectKey: string): Promise<Response | null> => {
    if (!c.env.MEDIA) return null;
    const publicUrl = coverPublicUrl(c.env, objectKey);
    if (publicUrl) {
      const head = await c.env.MEDIA.head(objectKey);
      if (!head) return null;
      // 预览图刷新请求携带 v 时透传到公开地址：避免浏览器/CDN 继续命中旧对象缓存
      const versionTag = c.req.query('v');
      const location = versionTag
        ? `${publicUrl}${publicUrl.includes('?') ? '&' : '?'}v=${encodeURIComponent(versionTag)}`
        : publicUrl;
      const redirect = new Response(null, {
        status: 302,
        headers: {
          Location: location,
          // 1 小时：对象被回收/替换后，边缘不会持续 24 小时跳到失效地址
          'Cache-Control': 'public, max-age=3600',
          'Cross-Origin-Resource-Policy': 'cross-origin',
        },
      });
      if (edgeCache && cacheKey) {
        try {
          c.executionCtx.waitUntil(edgeCache.put(cacheKey, redirect.clone()));
        } catch {
          // 测试/非 Worker 运行时没有 executionCtx
        }
      }
      return redirect;
    }

    const cached = await c.env.MEDIA.get(objectKey);
    if (!cached) return null;
    return new Response(cached.body, {
      headers: {
        'Content-Type': cached.httpMetadata?.contentType || 'application/octet-stream',
        'Cache-Control': 'public, max-age=31536000, immutable',
        'Cross-Origin-Resource-Policy': 'cross-origin',
      },
    });
  };

  if (c.env.MEDIA) {
    const cachedResponse = await serveCached(objectRef.objectKey);
    if (cachedResponse) return cachedResponse;

    // 升级前的预览图仍缓存在封面命名空间：命中后先搬到 jav_preview 再出图。
    // 迁移失败不影响出图：走下面的回源逻辑，或等下次访问再迁移。
    if (previewKind) {
      const migrated = await migrateLegacyPreviewObject(c.env, normalizedUrl, objectRef).catch(
        (err) => {
          console.error('[proxy-image] preview migrate failed:', err);
          return false;
        }
      );
      if (migrated) {
        const migratedResponse = await serveCached(objectRef.objectKey);
        if (migratedResponse) return migratedResponse;
      }
    }

    // 已知失败墓碑：短时间内不再回源，避免坏图在每次渲染都触发上游请求
    if (await hasFreshCoverTombstone(c.env, objectRef.hash)) {
      return fallbackImage(300);
    }
  }

  // 只限制真正回源的请求；R2/墓碑命中不计数
  if (!allowUpstreamFetch(c.req.header('cf-connecting-ip') || 'unknown')) {
    console.warn('Proxy image rate limited:', parsed.hostname);
    return fallbackImage(30);
  }

  const imageFetchHeaders = buildCoverFetchHeaders(new URL(objectRef.normalizedUrl));
  const fetchUrl = objectRef.normalizedUrl;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const resp = await fetch(fetchUrl, {
        headers: imageFetchHeaders,
        signal: AbortSignal.timeout(10000),
        redirect: 'follow',
      });

      // JavDB CDN 偶发对首包返回 403，间隔 500ms 重试一次；两次都失败才写墓碑，
      // 避免把瞬时拒绝固化成 5 分钟坏图
      if (resp.status === 403 && attempt === 0) {
        await new Promise(resolve => setTimeout(resolve, 500));
        continue;
      }

      if (!resp.ok) {
        console.error('Image fetch failed:', fetchUrl, resp.status);
        await putCoverTombstone(c.env, objectRef.hash, `HTTP_${resp.status}`).catch(() => undefined);
        return fallbackImage(300);
      }

      const data = await readBodyWithLimit(resp, MAX_COVER_BYTES);
      if (!data) {
        console.error('Image too large:', fetchUrl);
        await putCoverTombstone(c.env, objectRef.hash, 'TOO_LARGE').catch(() => undefined);
        return fallbackImage(300);
      }

      const upstreamType = resp.headers.get('content-type')?.split(';')[0].trim() || '';
      let contentType = upstreamType;
      if (!contentType.startsWith('image/')) {
        contentType = detectImageMime(data) || '';
        if (!contentType) {
          console.error('Image returned non-image content:', fetchUrl, upstreamType);
          await putCoverTombstone(c.env, objectRef.hash, `NOT_IMAGE: ${upstreamType || 'unknown'}`).catch(() => undefined);
          return fallbackImage(300);
        }
      }

      // 异步写入 R2，不阻塞本次响应；写入失败不影响出图，下次访问会重试
      if (c.env.MEDIA) {
        const put = putCoverObject(c.env, objectRef.objectKey, data, contentType, new URL(fetchUrl).hostname)
          .then(() => clearCoverTombstone(c.env, objectRef.hash))
          .catch((err) => console.error('Cover R2 put failed:', fetchUrl, err));
        try {
          c.executionCtx.waitUntil(put);
        } catch {
          // 非 Worker 运行时（测试）没有 executionCtx，直接丢弃本次写入
          void put;
        }
      }

      return new Response(data, {
        headers: {
          'Content-Type': contentType,
          'Cache-Control': 'public, max-age=86400',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, OPTIONS',
          'Access-Control-Allow-Headers': '*',
          'Cross-Origin-Resource-Policy': 'cross-origin',
        },
      });
    } catch (err) {
      if (attempt === 0) {
        await new Promise(resolve => setTimeout(resolve, 500));
        continue;
      }
      console.error('Proxy image error:', fetchUrl, err);
      await putCoverTombstone(c.env, objectRef.hash, `NETWORK: ${(err as Error).message || 'fetch failed'}`)
        .catch(() => undefined);
      return fallbackImage(300);
    }
  }

  return fallbackImage(300);
});

// 以下接口均需登录；proxy-image 已在其之前注册，保持匿名可用
javRoutes.use('*', authMiddleware);

// ── 推荐标签（按收藏 / 搜索画像挑选 + 随机补位）──────────
javRoutes.get('/genre-recommendations', async (c) => {
  c.header('Cache-Control', 'no-store');
  const user = c.get('user');

  if (!(await checkIsAdmin(c))) {
    const rl = await checkRateLimitD1(
      c.env.DB, `genre-rec:${user.userId}`, 60_000, GENRE_REC.RATE_LIMIT_PER_MINUTE
    );
    if (!rl.allowed) {
      return c.json(error('RATE_LIMITED', '标签请求过于频繁，请稍后再试'), 429);
    }
  }

  try {
    const data = await getGenreRecommendations(
      c.env.DB,
      user.userId,
      c.req.query('refresh') === '1'
    );
    return c.json(success(data));
  } catch (err) {
    console.error('[genre-rec] get error:', err);
    return c.json(error('SERVER_ERROR', '获取推荐标签失败'), 500);
  }
});

// ── 全部标签：本地库聚合，按作品数倒序分页 ─────────────
javRoutes.get('/genre-list', async (c) => {
  const { page, pageSize } = readPagination(
    (key) => c.req.query(key),
    JAV_TAG_STATS.DEFAULT_PAGE_SIZE,
    JAV_TAG_STATS.MAX_PAGE_SIZE
  );

  try {
    const data = await listJavTags(c.env.DB, page, pageSize);
    // 聚合结果服务端按天缓存，浏览器侧再缓存 10 分钟即可
    c.header('Cache-Control', 'public, max-age=600');
    return c.json(success(data));
  } catch (err) {
    console.error('[genre-list] get error:', err);
    return c.json(error('SERVER_ERROR', '获取标签列表失败'), 500);
  }
});

// ── 标签作品（随机页 + 随机抽样）─────────────────────────
javRoutes.get('/genre-works', async (c) => {
  c.header('Cache-Control', 'no-store');
  const user = c.get('user');

  if (!(await checkIsAdmin(c))) {
    const rl = await checkRateLimitD1(
      c.env.DB, `genre-works:${user.userId}`, 60_000, GENRE_WORKS.RATE_LIMIT_PER_MINUTE
    );
    if (!rl.allowed) {
      return c.json(error('RATE_LIMITED', '作品请求过于频繁，请稍后再试'), 429);
    }
  }

  const genreKey = (c.req.query('genre') ?? '').trim().toLowerCase();
  if (!genreKey) {
    return c.json(error('INVALID_GENRE', '缺少标签参数'), 400);
  }

  const prevRaw = Number.parseInt(c.req.query('prevPage') ?? '', 10);
  const prevPage = Number.isFinite(prevRaw) && prevRaw >= 1 && prevRaw <= GENRE_WORKS.MAX_PAGE
    ? prevRaw
    : undefined;

  try {
    const genre = await getGenreByKey(c.env.DB, genreKey);
    if (!genre) {
      return c.json(error('INVALID_GENRE', '标签不存在'), 400);
    }

    const outcome = await getGenreWorks(c.env.DB, user.userId, genre, {
      refresh: c.req.query('refresh') === '1',
      prevPage,
      waitUntil: (promise) => c.executionCtx.waitUntil(promise),
    });

    if (!outcome.ok) {
      return c.json(error('SOURCE_BLOCKED', '来源暂时不可用，请稍后重试'), 502);
    }

    return c.json(success(outcome.data));
  } catch (err) {
    console.error('[genre-works] get error:', err);
    return c.json(error('SERVER_ERROR', '获取标签作品失败'), 500);
  }
});

// ── 榜单：JavDB 周榜 / 月榜（只读最近快照）──────────────
javRoutes.get('/rankings', async (c) => {
  const forceRefresh = c.req.query('refresh') === '1';

  // Cache API 只接受本 zone 的 URL：用请求 origin + 固定内部路径，导入成功后会主动删除
  const cacheKey = new Request(rankingCacheKeyUrl(new URL(c.req.url).origin));
  const cache = caches.default;

  if (!forceRefresh) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      const headers = new Headers(cached.headers);
      headers.set('X-Cache', 'HIT');
      return new Response(cached.body, { headers });
    }
  }

  try {
    const snapshot = await getJavRankingSnapshot(c.env.DB);
    const responseBody = JSON.stringify({ success: true, data: snapshot });
    const newResponse = new Response(responseBody, {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': `public, max-age=${JAV_RANKING.CACHE_TTL_SECONDS}`,
        'X-Cache': forceRefresh ? 'BYPASS' : 'MISS',
        'X-Fetched-At': new Date().toISOString(),
      },
    });

    c.executionCtx.waitUntil(cache.put(cacheKey, newResponse.clone()));

    return newResponse;
  } catch (err) {
    console.error('JAV rankings error:', err);
    return c.json({ success: false, error: { code: 'FETCH_ERROR', message: '获取榜单失败' } }, 500);
  }
});

// ── 历史终榜：只暴露周榜/月榜的周期终榜快照 ─────────────
javRoutes.get('/rankings/archive', async (c) => {
  const listType = c.req.query('listType');
  const section = c.req.query('section');
  if (!isRankingHistoryListType(listType) || !isRankingHistorySection(section)) {
    return c.json(error('INVALID_PARAMS', '历史榜单参数不合法'), 400);
  }

  try {
    const items = await listRankingHistoryCycles(c.env.DB, listType, section);
    c.header('Cache-Control', `public, max-age=${JAV_RANKING_ARCHIVE.LIST_CACHE_TTL_SECONDS}`);
    return c.json(success({ items, total: items.length }));
  } catch (err) {
    console.error('JAV ranking archive error:', err);
    return c.json(error('FETCH_ERROR', '获取历史榜单失败'), 500);
  }
});

javRoutes.get('/rankings/archive/entries', async (c) => {
  const snapshotKey = (c.req.query('snapshotKey') ?? '').trim();
  if (!snapshotKey) {
    return c.json(error('INVALID_PARAMS', '缺少快照参数'), 400);
  }

  try {
    const data = await getRankingHistoryEntries(c.env.DB, snapshotKey);
    if (!data.snapshot) {
      return c.json(error('NOT_FOUND', '该快照不是周期终榜'), 404);
    }
    c.header('Cache-Control', `public, max-age=${JAV_RANKING_ARCHIVE.ENTRY_CACHE_TTL_SECONDS}`);
    return c.json(success(data));
  } catch (err) {
    console.error('JAV ranking archive entries error:', err);
    return c.json(error('FETCH_ERROR', '获取历史榜单条目失败'), 500);
  }
});

// ── 番号排名趋势：详情页按需查询，单条 code 走索引 ─────
javRoutes.get('/rankings/history', async (c) => {
  const code = (c.req.query('code') ?? '').trim();
  if (!code) {
    return c.json(error('INVALID_CODE', '缺少番号'), 400);
  }
  const rawLimit = Number.parseInt(c.req.query('limit') ?? '8', 10);
  const limit = Math.min(20, Math.max(1, Number.isFinite(rawLimit) ? rawLimit : 8));

  try {
    const history = await listCodeRankingHistory(c.env.DB, code, limit);
    return c.json(success(history));
  } catch (err) {
    console.error('JAV ranking history error:', err);
    return c.json(error('FETCH_ERROR', '获取排名趋势失败'), 500);
  }
});

// ── TOP250：总榜与年度榜均按月同步 ─────────────────────
javRoutes.get('/top250', async (c) => {
  const rawSection = (c.req.query('section') ?? 'all').trim().toLowerCase();
  const rawYear = (c.req.query('year') ?? '').trim();
  const forceRefresh = c.req.query('refresh') === '1';

  const section = JAV_TOP250_SECTION_KEYS.includes(rawSection as JavTop250SectionKey)
    ? rawSection as JavTop250SectionKey
    : 'all';

  let year: number | null = null;
  if (rawYear && rawYear !== 'all') {
    const parsed = Number.parseInt(rawYear, 10);
    if (!JAV_TOP250_YEARS.includes(parsed)) {
      return c.json(error('INVALID_YEAR', `年份仅支持 ${JAV_TOP250.YEAR_START}-${JAV_TOP250.YEAR_END}`), 400);
    }
    year = parsed;
  }

  const ttl = year == null
    ? JAV_TOP250.OVERALL_CACHE_TTL_SECONDS
    : JAV_TOP250.YEAR_CACHE_TTL_SECONDS;
  const cacheKey = new Request(
    top250CacheKeyUrl(new URL(c.req.url).origin, year == null ? section : 'all', year)
  );
  const cache = caches.default;

  if (!forceRefresh) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      const headers = new Headers(cached.headers);
      headers.set('X-Cache', 'HIT');
      return new Response(cached.body, { headers });
    }
  }

  try {
    // 年度榜只有「全部」分类，忽略总榜 tab 的分类选择
    const snapshot = await getTop250Snapshot(c.env.DB, year == null ? section : 'all', year);
    const body = JSON.stringify({
      success: true,
      data: {
        ...snapshot,
        years: JAV_TOP250_YEARS,
      },
    });
    const response = new Response(body, {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': `public, max-age=${ttl}`,
        'X-Cache': forceRefresh ? 'BYPASS' : 'MISS',
        'X-Fetched-At': new Date().toISOString(),
      },
    });

    // 空结果不写长缓存：迁移未执行/瞬时报错时不能让面板 30 天看不到数据
    if (snapshot.items.length > 0) {
      c.executionCtx.waitUntil(cache.put(cacheKey, response.clone()));
    }
    return response;
  } catch (err) {
    console.error('JAV top250 error:', err);
    return c.json(error('FETCH_ERROR', '获取 TOP250 失败'), 500);
  }
});

// ── 番号详情 + 磁力提取 ─────────────────────────────────
// 本地库详情（只读）：收藏分享到社区时用它补齐磁力链接等信息，不访问外部站点
javRoutes.get('/library/:code', async (c) => {
  try {
    const result = await getLibraryJavDetail(c.env.DB, c.req.param('code'));
    return c.json({ success: true, data: result });
  } catch (err) {
    console.error('Get library jav detail error:', err);
    return c.json({ success: false, error: { code: 'SERVER_ERROR', message: '读取本地库失败' } }, 500);
  }
});

javRoutes.get('/detail', async (c) => {
  const rawCode = (c.req.query('code') ?? '').trim();
  const info = inspectJavCode(rawCode);
  if (!info.recognized) {
    return c.json({ success: false, error: { code: 'INVALID_CODE', message: '无效的番号格式' } }, 400);
  }
  const code = info.code;

  // 1 小时：详情内容变化慢，refresh=1 可强制回源并回写本地库
  const DETAIL_CACHE_TTL = 3600;
  // refresh=1：跳过缓存，强制回源 JavBus，并把新数据同步写回本地库
  const forceRefresh = c.req.query('refresh') === '1';
  // key 带版本：字段解析逻辑变更时必须升版，否则仍会命中旧缓存里的空字段
  const cacheKey = new Request(`https://internal/jav-detail-v3/${code}`);
  const cache = caches.default;

  if (!forceRefresh) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      return new Response(cached.body, {
        headers: {
          ...Object.fromEntries(cached.headers),
          'X-Cache': 'HIT',
        },
      });
    }
  }

  try {
    // Step 1-3：抓详情页 + 解析字段 + 抓磁力（统一入口，避免漏抓磁力）
    const fetched = await fetchJavbusDetailWithMagnets(code, 15000);
    if (!fetched.ok) {
      // 404 才是「没有这个番号」；超时/限流/内容异常是源不可用，不能报成未找到
      const isNotFound = fetched.error === 'NOT_FOUND';
      return c.json(
        {
          success: false,
          error: {
            code: isNotFound ? 'NOT_FOUND' : 'SOURCE_UNAVAILABLE',
            message: describeJavbusFetchError(fetched.error, code),
          },
        },
        isNotFound ? 404 : 503
      );
    }

    const { detail, magnets, magnetFetchFailed } = fetched.data;

    const detailResponse = JSON.stringify({ success: true, data: { ...detail, magnets } });
    const newResponse = new Response(detailResponse, {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': `public, max-age=${DETAIL_CACHE_TTL}`,
        'X-Cache': forceRefresh ? 'BYPASS' : 'MISS',
      },
    });

    // 数据存储：补充/更新 JAV 记录的磁力来源
    // 强制刷新时同步等待写库完成，保证随后搜索能立即命中最新本地库数据
    const enrichTask = enrichDataRecordFromDetail(c.env.DB, { detail, magnets, magnetFetchFailed })
      .catch((e) => console.error('[data-storage] enrich error:', e));
    if (forceRefresh) {
      await enrichTask;
    } else {
      c.executionCtx.waitUntil(enrichTask);
    }

    // 预览图预热：与封面共用 R2 对象存储，页面请求时可直接命中或由代理懒加载兜底
    c.executionCtx.waitUntil(
      cachePreviewImages(c.env, detail.sampleImages).catch((err) =>
        console.error('[preview-media] warm failed:', err)
      )
    );

    c.executionCtx.waitUntil(cache.put(cacheKey, newResponse.clone()));
    return newResponse;
  } catch (err) {
    console.error('JAV detail error:', err);
    return c.json({ success: false, error: { code: 'FETCH_ERROR', message: '获取详情失败' } }, 500);
  }
});

// ── 实体作品列表（导演 / 制作商 / 发行商 / 系列）─────────
// 详情卡片上的实体字段点击后，按 JavBus 列表页抓取同类作品并回写本地库。
const JAV_ENTITY_CACHE_TTL = 12 * 60 * 60;
// 实体链接随详情页更新，TTL 比作品列表短，避免长期返回缺失的标签链接
const JAV_ENTITY_LINKS_CACHE_TTL = 60 * 60;

/**
 * 实体作品列表回写本地库：导演/制作商/发行商/系列四条链路共用。
 * 失败只记日志，不影响接口返回；已有记录只补空缺字段，不覆盖标题/封面。
 */
function saveEntityWorks(db: D1Database, items: JavItem[], path: string): Promise<void> {
  const entityKind = path.match(/\/(director|studio|label|series|genre)\/[a-z0-9]+$/i)?.[1]?.toLowerCase()
    ?? 'entity';
  return upsertWorksToLibrary(db, items, {
    sourceName: 'JavBus',
    sourceType: 'entity',
    sourceData: {
      via: 'entity',
      entityKind,
      entityPath: path,
    },
    // 用列表页地址做归属：同一作品从不同实体页被发现时各留一条来源
    attributionUrl: `https://www.javbus.com${path}`,
  }).catch((err) => console.error('[jav-entity] save works to library failed:', err));
}

/**
 * 老记录的 content_data 没有实体链接时，按番号回源解析一次。
 * 只解析详情页字段，不抓磁力，避免为了一个字段放大抓取成本。
 */
javRoutes.get('/entity/resolve', async (c) => {
  const user = c.get('user');
  const rawCode = (c.req.query('code') ?? '').trim();
  const info = inspectJavCode(rawCode);
  if (!info.recognized) {
    return c.json(error('INVALID_CODE', '无效的番号格式'), 400);
  }
  const code = info.code;

  // key 带 v2：返回字段增加 tagLinks，升版可避免命中旧结构缓存
  const cacheKey = new Request(`https://internal/jav-entity-links-v2/${code}`);
  const cache = caches.default;
  const cached = await cache.match(cacheKey);
  if (cached) {
    return new Response(cached.body, {
      headers: { ...Object.fromEntries(cached.headers), 'X-Cache': 'HIT' },
    });
  }

  // 实体链接解析需要回源 JavBus 详情页，按用户限流避免被当成抓取入口
  const rl = await checkRateLimitD1(
    c.env.DB, `jav-entity-links:${user.userId}`, 60_000, 20
  );
  if (!rl.allowed) {
    return c.json(error('RATE_LIMITED', '请求过于频繁，请稍后再试'), 429);
  }

  try {
    const fetched = await fetchJavbusDetailHtml(code, 15000);
    if (!fetched.ok) {
      const isNotFound = fetched.error === 'NOT_FOUND';
      return c.json(
        {
          success: false,
          error: {
            code: isNotFound ? 'NOT_FOUND' : 'SOURCE_UNAVAILABLE',
            message: describeJavbusFetchError(fetched.error, code),
          },
        },
        isNotFound ? 404 : 503
      );
    }

    const detail = parseJavDetail(
      fetched.html,
      normalizeJavCode(code),
      `https://www.javbus.com/${fetched.usedCode}`
    );
    const body = JSON.stringify({
      success: true,
      data: {
        code,
        detailUrl: detail.detailUrl,
        directorLinks: detail.directorLinks ?? [],
        makerLinks: detail.makerLinks ?? [],
        publisherLinks: detail.publisherLinks ?? [],
        seriesLinks: detail.seriesLinks ?? [],
        tagLinks: detail.tagLinks ?? [],
      },
    });
    const response = new Response(body, {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': `public, max-age=${JAV_ENTITY_LINKS_CACHE_TTL}`,
        'X-Cache': 'MISS',
      },
    });
    c.executionCtx.waitUntil(cache.put(cacheKey, response.clone()));
    return response;
  } catch (err) {
    console.error('[jav-entity] resolve failed:', err);
    return c.json(error('FETCH_ERROR', '解析实体链接失败'), 500);
  }
});

/**
 * GET /api/jav/entity?path=/director/o7&refresh=0|1
 * path 必须是 JavBus 实体列表页路径，拒绝任意 URL（防 SSRF）。
 */
javRoutes.get('/entity', async (c) => {
  const user = c.get('user');
  const rawPath = (c.req.query('path') ?? '').trim();
  const path = normalizeJavbusEntityPath(rawPath);
  if (!path) {
    return c.json(error('INVALID_PATH', '无效的实体链接'), 400);
  }

  const forceRefresh = c.req.query('refresh') === '1';
  const cacheKey = new Request(
    `https://internal/javbus-entity-v1/${encodeURIComponent(path)}`
  );
  const cache = caches.default;

  if (!forceRefresh) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      // 缓存命中同样回写：首次抓取时落库失败、或缓存来自旧版本时也能补齐
      const cachedBody = await cached
        .clone()
        .json<{ data?: { items?: JavItem[] } }>()
        .catch(() => null);
      const cachedItems = cachedBody?.data?.items;
      if (Array.isArray(cachedItems) && cachedItems.length > 0) {
        c.executionCtx.waitUntil(saveEntityWorks(c.env.DB, cachedItems, path));
      }
      return new Response(cached.body, {
        headers: { ...Object.fromEntries(cached.headers), 'X-Cache': 'HIT' },
      });
    }
  }

  // 实体列表抓取同样回源，限每用户每分钟 40 次
  const rl = await checkRateLimitD1(
    c.env.DB, `jav-entity:${user.userId}`, 60_000, 40
  );
  if (!rl.allowed) {
    return c.json(error('RATE_LIMITED', '请求过于频繁，请稍后再试'), 429);
  }

  try {
    const externalUrl = `https://www.javbus.com${path}`;
    const result = await get(externalUrl, 15000);
    if (!result.ok) {
      const isNotFound = result.error === 'HTTP_ERROR' && result.status === 404;
      return c.json(
        error(isNotFound ? 'NOT_FOUND' : 'SOURCE_UNAVAILABLE', '来源暂时不可用，请稍后重试'),
        isNotFound ? 404 : 503
      );
    }
    // 年龄验证/维护页没有 waterfall，按源不可用处理，避免缓存异常页
    if (result.html.length < 500 || !result.html.includes('id="waterfall"')) {
      return c.json(error('SOURCE_UNAVAILABLE', '来源返回内容异常，请稍后重试'), 503);
    }

    const items = parseGrid(result.html, 'javbus-entity');
    c.executionCtx.waitUntil(saveEntityWorks(c.env.DB, items, path));

    const body = JSON.stringify({
      success: true,
      data: {
        path,
        externalUrl,
        items,
      },
    });
    const response = new Response(body, {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': `public, max-age=${JAV_ENTITY_CACHE_TTL}`,
        'X-Cache': forceRefresh ? 'BYPASS' : 'MISS',
      },
    });
    c.executionCtx.waitUntil(cache.put(cacheKey, response.clone()));
    return response;
  } catch (err) {
    console.error('[jav-entity] fetch failed:', err);
    return c.json(error('FETCH_ERROR', '获取实体作品失败'), 500);
  }
});

// ── 种子文件代理 ────────────────────────────────────────
// 按 info hash 从公共种子缓存站取 .torrent；需登录，已位于 authMiddleware 之后
javRoutes.get('/torrent/:hash', async (c) => {
  const raw = c.req.param('hash').trim();
  // 支持 40位hex 或 32位base32
  const isHex = /^[a-fA-F0-9]{40}$/.test(raw);
  const isBase32 = /^[a-zA-Z2-7]{32}$/.test(raw);
  if (!isHex && !isBase32) {
    return c.json({ success: false, error: { code: 'INVALID_HASH', message: '无效的 info hash' } }, 400);
  }

  // 上游只认大写 hex，base32 形式（BTIH 的另一种编码）需先转码
  const hash = isHex ? raw.toUpperCase() : base32ToHexPublic(raw).toUpperCase();

  // itorrents.org 是目前最稳定的公共种子缓存服务
  const sources = [
    `https://itorrents.org/torrent/${hash}.torrent`,
    `https://torrage.info/torrent.php?h=${hash}`,
  ];

  for (const url of sources) {
    try {
      const resp = await fetch(url, {
        headers: { 'User-Agent': JAV_HEADERS['User-Agent'] },
        signal: AbortSignal.timeout(10000),
      });
      if (!resp.ok) continue;
      const ct = resp.headers.get('content-type') ?? '';
      // 确认拿到的是种子，不是HTML错误页
      if (!ct.includes('bittorrent') && !ct.includes('octet-stream')) continue;

      const data = await resp.arrayBuffer();
      return new Response(data, {
        headers: {
          'Content-Type': 'application/x-bittorrent',
          'Content-Disposition': `attachment; filename="${hash}.torrent"`,
          'Cache-Control': 'public, max-age=86400',
        },
      });
    } catch {
      continue;
    }
  }

  return c.json({ success: false, error: { code: 'NOT_FOUND', message: '未找到该种子文件，请改用磁力链接' } }, 404);
});

/** BTIH 的 base32 形式转 hex；按 5 bit 对齐取整字节，非字母表字符直接跳过。 */
function base32ToHexPublic(base32: string): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const char of base32.toUpperCase()) {
    const val = alphabet.indexOf(char);
    if (val === -1) continue;
    bits += val.toString(2).padStart(5, '0');
  }
  let hex = '';
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    hex += parseInt(bits.slice(i, i + 8), 2).toString(16).padStart(2, '0');
  }
  return hex;
}

// ── 全部女优：本地库聚合，按作品数倒序分页 ─────────────
javRoutes.get('/actresses/all', async (c) => {
  const { page, pageSize } = readPagination(
    (key) => c.req.query(key),
    JAV_ACTRESS_LIBRARY.DEFAULT_PAGE_SIZE,
    JAV_ACTRESS_LIBRARY.MAX_PAGE_SIZE
  );

  try {
    const data = await listActressLibrary(c.env.DB, page, pageSize);
    c.header('Cache-Control', 'public, max-age=600');
    return c.json(success(data));
  } catch (err) {
    console.error('[actresses-all] get error:', err);
    return c.json(error('SERVER_ERROR', '获取女优列表失败'), 500);
  }
});

// ── 女优详情展开：回源 JavBus，作品按既有判断落库 ───────
javRoutes.get('/actress-detail', async (c) => {
  const user = c.get('user');
  if (!(await checkIsAdmin(c))) {
    const rl = await checkRateLimitD1(
      c.env.DB,
      `jav-actress-detail:${user.userId}`,
      60_000,
      JAV_ACTRESS_LIBRARY.DETAIL_RATE_LIMIT_PER_MINUTE
    );
    if (!rl.allowed) {
      return c.json(error('RATE_LIMITED', '女优作品请求过于频繁，请稍后再试'), 429);
    }
  }

  const name = (c.req.query('name') ?? '').trim();
  if (!name) {
    return c.json(error('INVALID_NAME', '缺少女优名'), 400);
  }
  const rawPage = Number.parseInt(c.req.query('page') ?? '', 10);
  const page = Math.min(
    JAV_ACTRESS_LIBRARY.MAX_WORKS_PAGE,
    Math.max(1, Number.isFinite(rawPage) ? rawPage : 1)
  );

  try {
    const normalized = await resolveActressKeyword(c.env.DB, name);
    // 缓存键用请求原名：归一化名可能把不同原名折叠成同一个错误字形
    const cacheKey = `jav-actress-detail-v3/${encodeURIComponent(name.toLowerCase())}/${page}`;
    const cached = await getCachedJson<Awaited<ReturnType<typeof fetchActressDetail>>>(cacheKey);
    if (cached) {
      c.header('Cache-Control', `public, max-age=${JAV_ACTRESS_LIBRARY.DETAIL_CACHE_TTL_SECONDS}`);
      return c.json(success(cached));
    }

    const data = await fetchActressDetail(name, normalized, page);
    // 落库不阻塞响应：已有作品不覆盖，只补来源归属并标记缺详情
    c.executionCtx.waitUntil(
      persistActressDetail(c.env.DB, data, name).catch((err) =>
        console.error('[actress-detail] persist failed:', err)
      )
    );
    await putCachedJson(cacheKey, data, JAV_ACTRESS_LIBRARY.DETAIL_CACHE_TTL_SECONDS);
    c.header('Cache-Control', `public, max-age=${JAV_ACTRESS_LIBRARY.DETAIL_CACHE_TTL_SECONDS}`);
    return c.json(success(data));
  } catch (err) {
    console.error('[actress-detail] fetch error:', err);
    return c.json(
      error('SOURCE_UNAVAILABLE', err instanceof Error ? err.message : '获取女优作品失败'),
      502
    );
  }
});

// ── 热门女优榜（站内热度 + 周榜 / 月榜上榜作品聚合）──────
javRoutes.get('/actresses', async (c) => {
  const forceRefresh = c.req.query('refresh') === '1';
  // 版本号参与缓存键：聚合口径调整时必须升版，否则旧缓存会继续返回旧榜单
  const cacheKey = new Request('https://internal/jav-hot-actresses-v9');
  const cache = caches.default;

  if (!forceRefresh) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      return new Response(cached.body, {
        headers: { ...Object.fromEntries(cached.headers), 'X-Cache': 'HIT' },
      });
    }
  }

  try {
    const ranking = await getHotActressRanking(c.env.DB);
    const response = JSON.stringify({ success: true, data: ranking });
    const newResponse = new Response(response, {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': `public, max-age=${JAV_RANKING.ACTRESS_CACHE_TTL_SECONDS}`,
        'X-Cache': forceRefresh ? 'BYPASS' : 'MISS',
      },
    });

    c.executionCtx.waitUntil(cache.put(cacheKey, newResponse.clone()));
    return newResponse;
  } catch (err) {
    console.error('JAV actresses error:', err);
    return c.json({ success: false, error: { code: 'FETCH_ERROR', message: '获取热门女优失败' } }, 500);
  }
});
