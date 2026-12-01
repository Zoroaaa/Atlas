/**
 * 数据存储管理路由（管理员专属）
 *
 * 提供数据资产的查阅、统计报表与管理操作。
 * 挂载于 /api/admin/data-storage，复用 adminMiddleware 鉴权。
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { Env } from '@/types';
import { success, error, checkRateLimitD1, escapeLikePattern } from '@/utils';
import { authMiddleware, adminMiddleware, checkIsSuperAdmin } from '@/middleware/auth';
import { CONFIG } from '@/constants';
import { validateBody, schemas } from '@/validation';
import { syncGenreDictionary } from '@/services/genre-dictionary';
import {
  DETAIL_FIELD_BITS,
  missingFieldsFromMask,
  resetJavDetailRetry,
  type JavDetailField,
} from '@/services/jav-detail-meta';
import {
  fetchJavDetailForRecord,
  getJavDetailJobProgress,
  getJavDetailJobView,
  JAV_DETAIL_DEFAULT_BATCH_SIZE,
  getJavDetailStats,
  isJavDetailJobEnabled,
  isJavDetailMissingFilter,
  setJavDetailJobPaused,
  startJavDetailJob,
  stopJavDetailJob,
} from '@/services/jav-detail-job';
import {
  getRankingArchiveMeta,
  listRankingEntries,
  listRankingSnapshots,
  parseArchivePagination,
} from '@/services/ranking-archive';
import { getCoverStats, requeueCoverFailures, setCoverBackfillSettings } from '@/services/cover-backfill';
import {
  getDataStorageOverview,
  listTagFrequencies,
  listDataRecords,
  findDataRecordWithDetail,
  listDataRecordSources,
  dataRecordExists,
  updateDataRecordStatus,
  findDataRecordType,
  deleteDataRecord,
  cleanupHiddenDataRecords,
  listRecentDetailFailures,
} from '@/repositories/data-storage-repository';

/** 看板统计的缓存 TTL（缓存 key 由请求 origin 推导，见 /stats 处理函数） */
const STATS_CACHE_TTL_SECONDS = 300;

/** 封面统计缓存 TTL：5 分钟，与看板 /stats 一致；前端轮询间隔短于此值，避免每次都撞上过期边界 */
const COVER_STATS_CACHE_TTL_SECONDS = 300;

/**
 * 封面统计缓存 key：Cache API 只接受本 zone URL，必须从请求 origin 推导。
 * 统计是全局数据（不含用户维度），管理员共用一份。
 */
function coverStatsCacheKey(url: string): Request | null {
  if (typeof caches === 'undefined') return null;
  const keyUrl = new URL(url);
  keyUrl.pathname = '/__edge-cache/admin-cover-stats-v1';
  keyUrl.search = '';
  return new Request(keyUrl.toString());
}

/** 回填设置与重新入队会改变统计响应，写后必须立即失效，不能等 TTL 自然过期 */
async function invalidateCoverStatsCache(url: string, ctx?: ExecutionContext): Promise<void> {
  if (typeof caches === 'undefined') return;
  const key = coverStatsCacheKey(url);
  if (!key) return;
  const drop = caches.default.delete(key).catch(() => undefined);
  try {
    ctx?.waitUntil(drop);
  } catch {
    // 非 Worker 运行时（测试）没有 waitUntil，直接放弃本次失效
    void drop;
  }
}

export const dataStorageRoutes = new Hono<{ Bindings: Env }>();

dataStorageRoutes.use('*', authMiddleware);
dataStorageRoutes.use('*', adminMiddleware);

const VALID_TYPES = ['jav', 'anime', 'movie', 'manga', 'novel', 'actress'];
const VALID_STATUSES = ['active', 'hidden'];

// ── 统计概览 ─────────────────────────────────────────────

dataStorageRoutes.get('/stats', async (c) => {
  // 看板统计是全量聚合（标签展开、来源分组、时间窗计数），单次约十几万行读取。
  // 这些数字的变化粒度是「天」，5 分钟内重复计算没有意义：结果按固定路径缓存在边缘，
  // 所有管理员共用（数据本身是全局的，不含用户维度）。
  //
  // 注意：Cache API 只接受「本 zone 的 URL」，缓存 key 必须由当前请求 origin 推导；
  // 用非本 zone 的 URL 会让 cache.put 被拒绝，缓存静默失效。
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  let cacheKey: Request | null = null;
  if (cache) {
    const keyUrl = new URL(c.req.url);
    keyUrl.pathname = '/__edge-cache/admin-data-storage-stats-v1';
    keyUrl.search = '';
    cacheKey = new Request(keyUrl.toString());
    const hit = await cache.match(cacheKey);
    if (hit) {
      // 用 c.json 重新输出，保证与未命中路径一致的响应头（缓存副本只存 body）
      return c.json((await hit.json()) as Record<string, unknown>, 200, {
        'X-Stats-Cache': 'HIT',
      });
    }
  }

  try {
    const now = Date.now();
    const dayMs = CONFIG.Stats.DAY_IN_MS;
    const weekMs = CONFIG.Stats.WEEK_IN_MS;
    const monthMs = 30 * dayMs;
    // 趋势图按 +8 时区的自然日聚合（与下面的 SQL 一致）。若用「now - 30 天」做起点，
    // 首日只会包含截止时刻之后的数据，看起来像「第一天莫名很低」；
    // 这里对齐到 +8 时区今天的 0 点，取最近 30 个完整自然日。
    const CST_OFFSET_MS = 8 * 60 * 60 * 1000;
    const todayStartCst = Math.floor((now + CST_OFFSET_MS) / dayMs) * dayMs - CST_OFFSET_MS;
    const trendStart = todayStartCst - 29 * dayMs;

    const overview = await getDataStorageOverview(c.env.DB, {
      now,
      dayMs,
      weekMs,
      monthMs,
      trendStart,
    });

    // 总量与明细完成数复用同一条聚合，避免对 data_records 全表 COUNT 两次
    const detailRow = overview.detailCompleted?.[0];
    const total = detailRow?.total || 0;
    const completed = detailRow?.completed || 0;

    // JAV 字段级完整度（导演/制作商/发行商/磁力），与上面的全局 detail_completed 分开
    const javDetail = await getJavDetailStats(c.env.DB);

    // 标签统计：JSON 数组交给 SQLite JSON1 聚合，避免全表拉到应用层解析
    const { jsonTags, legacyTags } = await listTagFrequencies(c.env.DB);
    const tagCountMap = new Map<string, number>();
    for (const r of jsonTags) {
      tagCountMap.set(r.tag, r.cnt);
    }
    for (const r of legacyTags) {
      String(r.tags)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .forEach((t) => tagCountMap.set(t, (tagCountMap.get(t) || 0) + 1));
    }
    const topTags = Array.from(tagCountMap.entries())
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 15);

    const added = overview.added?.[0];
    const payload = success({
        totalRecords: total,
        byType: overview.byType.map((r) => ({ type: r.type, count: r.cnt })),
        detailCompletionRate: total > 0 ? Math.round((completed / total) * 1000) / 10 : 0,
        addedToday: added?.today ?? 0,
        addedThisWeek: added?.week ?? 0,
        addedThisMonth: added?.month ?? 0,
        recordsOverTime: overview.overTime.map((r) => ({ date: r.d, count: r.cnt })),
        topTags,
        topSources: overview.topSources.map((r) => ({
          source_name: r.source_name,
          count: r.cnt,
        })),
        hiddenCount: overview.hidden?.[0]?.cnt || 0,
        javDetail,
      });

    if (cache && cacheKey) {
      // 只缓存成功结果；缓存副本带 max-age，返回给前端的响应不带客户端缓存头
      const cacheable = new Response(JSON.stringify(payload), {
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': `max-age=${STATS_CACHE_TTL_SECONDS}`,
        },
      });
      // 写入失败（URL 不属于本 zone、缓存不可用）不能影响响应，必须吞掉 rejection
      const put = cache.put(cacheKey, cacheable).catch(() => undefined);
      try {
        c.executionCtx.waitUntil(put);
      } catch {
        // 非 Worker 运行时（测试）没有 executionCtx，直接丢弃本次写入
        void put;
      }
    }

    return c.json(payload, 200, { 'X-Stats-Cache': 'MISS' });
  } catch (err) {
    console.error('[data-storage] stats error:', err);
    return c.json(error('SERVER_ERROR', '获取统计失败'), 500);
  }
});

// ── 趋势数据 ─────────────────────────────────────────────

// ── 记录列表（分页 + 筛选） ──────────────────────────────

dataStorageRoutes.get('/records', async (c) => {
  const page = Math.max(1, parseInt(c.req.query('page') || '1'));
  const pageSize = Math.min(50, Math.max(1, parseInt(c.req.query('pageSize') || '20')));
  const type = c.req.query('type') || '';
  const status = c.req.query('status') || '';
  const search = c.req.query('search') || '';
  const detail = c.req.query('detail') || '';
  const missing = c.req.query('missing') || '';
  // 是否还会重试：no = 重试次数已耗尽；yes = 仍有重试机会
  const retry = c.req.query('retry') || '';

  try {
    // 缺字段筛选：director,maker,publisher,magnets 的并集
    let missingMask = 0;
    const missingFields: JavDetailField[] = [];
    for (const raw of missing.split(',')) {
      const field = raw.trim() as JavDetailField;
      if (field && field in DETAIL_FIELD_BITS) {
        missingMask |= DETAIL_FIELD_BITS[field];
        missingFields.push(field);
      }
    }

    const { rows: resultRows, total } = await listDataRecords(c.env.DB, {
      type: type && VALID_TYPES.includes(type) ? type : undefined,
      status: status && VALID_STATUSES.includes(status) ? status : undefined,
      searchPattern: search ? `%${escapeLikePattern(search)}%` : undefined,
      detail: detail === 'complete' || detail === 'incomplete' || detail === 'error' ? detail : undefined,
      missingMask,
      retry: retry === 'no' || retry === 'yes' ? retry : undefined,
    }, page, pageSize);

    return c.json(
      success({
        items: resultRows.map(mapRecordRow),
        total,
        page,
        pageSize,
        totalPages: Math.ceil(total / pageSize),
        missingFields,
      })
    );
  } catch (err) {
    console.error('[data-storage] list records error:', err);
    return c.json(error('SERVER_ERROR', '获取记录列表失败'), 500);
  }
});

// ── 记录详情（含来源子表） ───────────────────────────────

dataStorageRoutes.get('/records/:id', async (c) => {
  const id = c.req.param('id');

  try {
    const record = await findDataRecordWithDetail(c.env.DB, id);

    if (!record) {
      return c.json(error('NOT_FOUND', '记录不存在'), 404);
    }

    const sources = await listDataRecordSources(c.env.DB, id);

    return c.json(
      success({
        ...mapRecordRow(record),
        sources: sources.map((s) => ({
          id: s.id,
          recordId: s.record_id,
          sourceName: s.source_name,
          sourceType: s.source_type,
          sourceUrl: s.source_url,
          sourceData: s.source_data,
          createdAt: s.created_at,
        })),
      })
    );
  } catch (err) {
    console.error('[data-storage] get record error:', err);
    return c.json(error('SERVER_ERROR', '获取记录详情失败'), 500);
  }
});

// ── 更新状态（显示 / 隐藏） ──────────────────────────────

dataStorageRoutes.put('/records/:id/status', validateBody(schemas.admin.updateDataRecordStatus), async (c) => {
  const id = c.req.param('id');

  try {
    const body = c.get('validatedBody') as z.infer<typeof schemas.admin.updateDataRecordStatus>;
    const { status } = body;
    const existing = await dataRecordExists(c.env.DB, id);
    if (!existing) {
      return c.json(error('NOT_FOUND', '记录不存在'), 404);
    }

    await updateDataRecordStatus(c.env.DB, id, status, Date.now());

    return c.json(success({ id, status }, status === 'hidden' ? '已隐藏' : '已显示'));
  } catch (err) {
    console.error('[data-storage] update status error:', err);
    return c.json(error('SERVER_ERROR', '更新状态失败'), 500);
  }
});

// ── 单条记录：重置重试状态 / 立即补详情 ──────────────────

dataStorageRoutes.post('/records/:id/detail/reset', async (c) => {
  const id = c.req.param('id');

  try {
    const record = await findDataRecordType(c.env.DB, id);
    if (!record) {
      return c.json(error('NOT_FOUND', '记录不存在'), 404);
    }
    if (record.record_type !== 'jav') {
      return c.json(error('INVALID_TYPE', '仅 JAV 记录支持重置重试'), 400);
    }

    const meta = await resetJavDetailRetry(c.env.DB, id);
    return c.json(success({ id, meta }, '已重置源站缺失次数'));
  } catch (err) {
    console.error('[data-storage] reset detail retry error:', err);
    return c.json(error('SERVER_ERROR', '重置重试状态失败'), 500);
  }
});

dataStorageRoutes.post('/records/:id/detail/fetch', async (c) => {
  const id = c.req.param('id');
  const userId = c.get('user')?.userId ?? 'unknown';

  // 单条抓取直接打源站，按记录+管理员限速，避免连点
  const limit = await checkRateLimitD1(
    c.env.DB,
    `jav-single-fetch:${userId}:${id}`,
    5000,
    1
  );
  if (!limit.allowed) {
    if (limit.retryAfter) c.header('Retry-After', String(limit.retryAfter));
    return c.json(error('RATE_LIMITED', '补详情操作过于频繁，请稍后再试'), 429);
  }

  try {
    const record = await findDataRecordType(c.env.DB, id);
    if (!record) {
      return c.json(error('NOT_FOUND', '记录不存在'), 404);
    }
    if (record.record_type !== 'jav') {
      return c.json(error('INVALID_TYPE', '仅 JAV 记录支持单条补详情'), 400);
    }

    const result = await fetchJavDetailForRecord(c.env.DB, id);
    return c.json(
      success(
        { id, ok: result.ok, error: result.error, meta: result.meta },
        result.ok ? '单条补详情完成' : '单条补详情失败'
      )
    );
  } catch (err) {
    console.error('[data-storage] single detail fetch error:', err);
    return c.json(error('SERVER_ERROR', '单条补详情失败'), 500);
  }
});

// ── 删除记录（仅超级管理员，级联删除来源） ───────────────

dataStorageRoutes.delete('/records/:id', async (c) => {
  const id = c.req.param('id');

  if (!(await checkIsSuperAdmin(c))) {
    return c.json(error('FORBIDDEN', '需要超级管理员权限'), 403);
  }

  try {
    const existing = await dataRecordExists(c.env.DB, id);
    if (!existing) {
      return c.json(error('NOT_FOUND', '记录不存在'), 404);
    }

    await deleteDataRecord(c.env.DB, id);

    return c.json(success({ deletedId: id }, '删除成功'));
  } catch (err) {
    console.error('[data-storage] delete record error:', err);
    return c.json(error('SERVER_ERROR', '删除失败'), 500);
  }
});

// ── 清理隐藏数据（仅超级管理员） ─────────────────────────

dataStorageRoutes.post('/cleanup', async (c) => {
  if (!(await checkIsSuperAdmin(c))) {
    return c.json(error('FORBIDDEN', '需要超级管理员权限'), 403);
  }

  try {
    // 删除所有隐藏记录（级联删除来源）
    const deleted = await cleanupHiddenDataRecords(c.env.DB);

    return c.json(success({ deleted }, `已清理 ${deleted} 条隐藏记录`));
  } catch (err) {
    console.error('[data-storage] cleanup error:', err);
    return c.json(error('SERVER_ERROR', '清理失败'), 500);
  }
});

// ── 手动同步 JAV 推荐标签词典 ────────────────────────────

dataStorageRoutes.post('/genre-dict/sync', async (c) => {
  const userId = c.get('user')?.userId ?? 'unknown';

  // 同一管理员 60 秒内只允许触发一次，避免误点造成重复抓取
  const limit = await checkRateLimitD1(
    c.env.DB,
    `genre-dict-sync:${userId}`,
    60 * 1000,
    1
  );
  if (!limit.allowed) {
    if (limit.retryAfter) c.header('Retry-After', String(limit.retryAfter));
    return c.json(error('RATE_LIMITED', '同步操作过于频繁，请稍后再试'), 429);
  }

  try {
    // 内部按 7 天到期判断：未到期时不发起外部请求，直接返回 skipped
    const result = await syncGenreDictionary(c.env.DB);
    return c.json(success(
      result,
      result.updated > 0 ? '词典已同步' : '词典未到期，已跳过'
    ));
  } catch (err) {
    console.error('[data-storage] genre dict sync error:', err);
    return c.json(error('SERVER_ERROR', '同步失败'), 500);
  }
});

// ── JAV 详情批量补全任务 ─────────────────────────────────

dataStorageRoutes.get('/detail-jobs/current', async (c) => {
  // 运行中的面板每 15 秒轮询一次。完整视图带字段统计与失败列表（全表聚合），
  // 只有打开页面/任务结束时才需要；轮询走 scope=progress，只读任务行与开关。
  if (c.req.query('scope') === 'progress') {
    try {
      return c.json(success(await getJavDetailJobProgress(c.env.DB)));
    } catch (err) {
      console.error('[data-storage] detail job progress error:', err);
      return c.json(error('SERVER_ERROR', '获取批量任务进度失败'), 500);
    }
  }

  try {
    const view = await getJavDetailJobView(c.env.DB);
    const stats = await getJavDetailStats(c.env.DB);

    // 先在子查询里按 updated_at 索引取最近 20 条，再回表补记录字段。
    // 直接 JOIN 会被优化器选中「扫 data_records 再逐行回查 meta + 临时排序」，
    // 取 20 行要读整张表；子查询形式让它走 idx_jav_meta_recent 提前收敛。
    const failures = await listRecentDetailFailures(c.env.DB);

    return c.json(
      success({
        ...view,
        stats,
        recentFailures: failures.map((row) => ({
          id: row.id,
          code: row.code,
          title: row.title,
          status: row.status,
          missing: missingFieldsFromMask(Number(row.missing_mask ?? 0)),
          lastError: row.last_error ?? null,
          nextRetryAt: Number(row.next_retry_at ?? 0),
          attempts: Number(row.attempts ?? 0),
          transientFailures: Number(row.transient_failures ?? 0),
          retryExhausted: !!row.retry_exhausted,
        })),
      })
    );
  } catch (err) {
    console.error('[data-storage] detail job view error:', err);
    return c.json(error('SERVER_ERROR', '获取批量任务状态失败'), 500);
  }
});

dataStorageRoutes.post('/detail-jobs', async (c) => {
  const userId = c.get('user')?.userId ?? 'unknown';

  // 防误点：同一管理员 10 秒内只允许触发一次
  const limit = await checkRateLimitD1(c.env.DB, `jav-detail-job:${userId}`, 10 * 1000, 1);
  if (!limit.allowed) {
    if (limit.retryAfter) c.header('Retry-After', String(limit.retryAfter));
    return c.json(error('RATE_LIMITED', '任务启动过于频繁，请稍后再试'), 429);
  }

  let body: { batchSize?: unknown; missing?: unknown } = {};
  try {
    body = (await c.req.json()) as typeof body;
  } catch {
    // 允许空 body，使用默认参数
  }

  const batchSize = Math.min(
    50,
    Math.max(1, Number(body.batchSize) || JAV_DETAIL_DEFAULT_BATCH_SIZE)
  );

  // 筛选只决定选哪些记录，抓取内容不变；不传表示不限
  if (body.missing != null && !isJavDetailMissingFilter(body.missing)) {
    return c.json(
      error('INVALID_PARAM', 'missing 仅支持 director / maker / publisher / magnets / transient / absent / pending'),
      400
    );
  }
  const missing = isJavDetailMissingFilter(body.missing) ? body.missing : null;

  // 开关关闭时不允许新建任务：否则会留下一个永不推进的 running 行
  if (!(await isJavDetailJobEnabled(c.env.DB))) {
    return c.json(error('FORBIDDEN', 'JAV 详情补全已在功能开关中关闭'), 403);
  }

  try {
    const view = await startJavDetailJob(c.env.DB, {
      batchSize,
      createdBy: userId,
      missing,
    });
    return c.json(
      success(view, view.job?.status === 'running' ? '批量任务已启动' : '没有符合条件的记录')
    );
  } catch (err) {
    console.error('[data-storage] start detail job error:', err);
    return c.json(error('SERVER_ERROR', '启动批量任务失败'), 500);
  }
});

dataStorageRoutes.post('/detail-jobs/stop', async (c) => {
  try {
    const view = await stopJavDetailJob(c.env.DB);
    return c.json(success(view, '批量任务已停止'));
  } catch (err) {
    console.error('[data-storage] stop detail job error:', err);
    return c.json(error('SERVER_ERROR', '停止批量任务失败'), 500);
  }
});

// 暂停/继续：写 system_config.jav_detail_job_enabled，与系统配置页是同一行
dataStorageRoutes.post('/detail-jobs/pause', async (c) => {
  try {
    const view = await setJavDetailJobPaused(c.env.DB, true);
    return c.json(success(view, '批量任务已暂停'));
  } catch (err) {
    console.error('[data-storage] pause detail job error:', err);
    return c.json(error('SERVER_ERROR', '暂停批量任务失败'), 500);
  }
});

dataStorageRoutes.post('/detail-jobs/resume', async (c) => {
  try {
    const view = await setJavDetailJobPaused(c.env.DB, false);
    return c.json(success(view, '批量任务已继续'));
  } catch (err) {
    console.error('[data-storage] resume detail job error:', err);
    return c.json(error('SERVER_ERROR', '继续批量任务失败'), 500);
  }
});

// ── 封面管理：覆盖率统计 + 回填开关 ──────────────────────

dataStorageRoutes.get('/covers/stats', async (c) => {
  // 统计要对 data_records 与两张封面表做全表 join（单次约 4.6 万行读取），
  // 而封面页在回填开启时按固定间隔静默轮询；缓存后一轮内只需算一次。
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const cacheKey = cache ? coverStatsCacheKey(c.req.url) : null;
  if (cache && cacheKey) {
    const hit = await cache.match(cacheKey);
    if (hit) {
      return c.json((await hit.json()) as Record<string, unknown>, 200, {
        'X-Cover-Stats-Cache': 'HIT',
      });
    }
  }

  try {
    const payload = success(await getCoverStats(c.env));
    if (cache && cacheKey) {
      const cacheable = new Response(JSON.stringify(payload), {
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': `max-age=${COVER_STATS_CACHE_TTL_SECONDS}`,
        },
      });
      const put = cache.put(cacheKey, cacheable).catch(() => undefined);
      try {
        c.executionCtx.waitUntil(put);
      } catch {
        // 非 Worker 运行时（测试）没有 waitUntil，直接丢弃本次写入
        void put;
      }
    }
    return c.json(payload, 200, { 'X-Cover-Stats-Cache': 'MISS' });
  } catch (err) {
    console.error('[data-storage] cover stats error:', err);
    return c.json(error('SERVER_ERROR', '获取封面统计失败'), 500);
  }
});

dataStorageRoutes.put('/covers/settings', validateBody(schemas.dataStorage.updateCoverBackfill), async (c) => {
  try {
    const body = c.get('validatedBody') as z.infer<typeof schemas.dataStorage.updateCoverBackfill>;
    await setCoverBackfillSettings(c.env.DB, {
      enabled: body.enabled,
      hourlyEnabled: body.hourlyEnabled,
      batchSize: body.batchSize,
    });
    await invalidateCoverStatsCache(c.req.url, c.executionCtx);
    return c.json(success(await getCoverStats(c.env), '封面回填设置已更新'));
  } catch (err) {
    console.error('[data-storage] cover settings error:', err);
    return c.json(error('SERVER_ERROR', '更新封面回填设置失败'), 500);
  }
});

dataStorageRoutes.post('/covers/requeue', async (c) => {
  try {
    const result = await requeueCoverFailures(c.env.DB);
    await invalidateCoverStatsCache(c.req.url, c.executionCtx);
    return c.json(success(await getCoverStats(c.env), `已重新入队 ${result.requeued} 个失败封面`));
  } catch (err) {
    console.error('[data-storage] cover requeue error:', err);
    return c.json(error('SERVER_ERROR', '重新入队失败封面失败'), 500);
  }
});

// ── 榜单归档（周榜 / 月榜 / 年度榜 / TOP250 历史名次） ────

dataStorageRoutes.get('/rankings/meta', async (c) => {
  try {
    return c.json(success(await getRankingArchiveMeta(c.env.DB)));
  } catch (err) {
    console.error('[data-storage] ranking meta error:', err);
    return c.json(error('SERVER_ERROR', '获取榜单归档概览失败'), 500);
  }
});

dataStorageRoutes.get('/rankings/snapshots', async (c) => {
  const pagination = parseArchivePagination({
    page: c.req.query('page'),
    pageSize: c.req.query('pageSize'),
  });

  try {
    const result = await listRankingSnapshots(
      c.env.DB,
      {
        listType: c.req.query('listType'),
        section: c.req.query('section'),
        year: c.req.query('year'),
        cycleKey: c.req.query('cycleKey'),
      },
      pagination
    );
    return c.json(success({
      ...result,
      page: pagination.page,
      pageSize: pagination.pageSize,
      totalPages: Math.ceil(result.total / pagination.pageSize),
    }));
  } catch (err) {
    console.error('[data-storage] ranking snapshots error:', err);
    return c.json(error('SERVER_ERROR', '获取榜单快照失败'), 500);
  }
});

dataStorageRoutes.get('/rankings/entries', async (c) => {
  const pagination = parseArchivePagination({
    page: c.req.query('page'),
    pageSize: c.req.query('pageSize'),
  });

  try {
    const result = await listRankingEntries(
      c.env.DB,
      {
        listType: c.req.query('listType'),
        section: c.req.query('section'),
        year: c.req.query('year'),
        snapshotKey: c.req.query('snapshotKey'),
        cycleKey: c.req.query('cycleKey'),
        search: c.req.query('search'),
      },
      pagination
    );
    return c.json(success({
      ...result,
      page: pagination.page,
      pageSize: pagination.pageSize,
      totalPages: Math.ceil(result.total / pagination.pageSize),
    }));
  } catch (err) {
    console.error('[data-storage] ranking entries error:', err);
    return c.json(error('SERVER_ERROR', '获取榜单名次失败'), 500);
  }
});

// ── 行映射辅助 ───────────────────────────────────────────

function mapRecordRow(r: Record<string, unknown>) {
  const missingMask = Number(r.detail_missing_mask ?? 0);
  return {
    id: r.id,
    recordType: r.record_type,
    dedupKey: r.dedup_key,
    title: r.title,
    cover: r.cover,
    code: r.code,
    actors: r.actors,
    duration: r.duration,
    releaseDate: r.release_date,
    publisher: r.publisher,
    tags: typeof r.tags === 'string' ? safeParseTags(r.tags) : [],
    rating: r.rating,
    contentData: r.content_data,
    detailCompleted: !!r.detail_completed,
    /** JAV 字段级完整度（非 JAV 记录为 null） */
    detailStatus: (r.detail_status as string | null) ?? null,
    detailMissing: missingFieldsFromMask(missingMask),
    detailAttempts: Number(r.detail_attempts ?? 0),
    detailTransientFailures: Number(r.detail_transient_failures ?? 0),
    detailNextRetryAt: Number(r.detail_next_retry_at ?? 0),
    detailRetryExhausted: !!r.detail_retry_exhausted,
    detailLastError: (r.detail_last_error as string | null) ?? null,
    detailFetchedAt: r.detail_fetched_at ? Number(r.detail_fetched_at) : null,
    status: r.status,
    sourceCount: r.source_count,
    firstSeenAt: r.first_seen_at,
    lastUpdatedAt: r.last_updated_at,
  };
}

function safeParseTags(raw: string): string[] {
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    // 兼容逗号分隔的旧数据
    return raw.split(',').map((s) => s.trim()).filter(Boolean);
  }
}
