/**
 * D1 运维任务：定期刷新查询优化器统计（ANALYZE）。
 *
 * 为什么需要：D1 不会自动 ANALYZE。sqlite_stat1 缺失时，SQLite 对所有等值条件
 * 都按默认常数（约 10 行）估算，会把低选择性列当成高选择性，从而选错索引。
 * 统计信息还会随数据增长失真，所以需要周期性重跑，而不是只依赖一次性手工执行。
 *
 * 这里只做运维语句，不承载业务读写。
 *
 * 约束：单次调用只跑有限工作量，逐表把进度落盘到 system_config（db_analyze_progress）；
 * 即使调用被运行时中断，下一轮也从下一张表继续，不会整轮重来、每个整点重复全量 ANALYZE。
 * 调用方仍应等待返回的 Promise（scheduled 直接返回），给任务留出完整执行窗口。
 */
import type { D1Database } from '@cloudflare/workers-types';

/** 上次完整周期完成时间，存在 system_config 里跨实例共享；Worker 内存态在冷启动后会丢 */
const LAST_ANALYZE_KEY = 'db_analyze_at';
/** 当前周期的下一张待分析表索引；存在即表示周期未完成，需优先续跑 */
const PROGRESS_KEY = 'db_analyze_progress';
/** 7 天一轮：ANALYZE 要扫全表并写 sqlite_stat1，频率再高只是白烧写入额度 */
const ANALYZE_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
/** 单次调用预算：正常 8 张表约 7 秒；D1 争抢时提前收尾，剩余表交给下一个整点 */
const ANALYZE_RUN_BUDGET_MS = 20_000;
/**
 * 逐表执行，避免单条 `ANALYZE`（全库）触发 D1 语句超时。
 * 只覆盖当前有慢查询的表；新增热点表时同步加到这里。
 */
const ANALYZE_TABLES = [
  'data_records',
  'data_record_sources',
  'data_record_covers',
  'jav_detail_meta',
  'cover_assets',
  'user_search_history',
  'user_search_source_configs',
  'user_actions',
];

export interface AnalyzeRunResult {
  ran: boolean;
  tables: number;
  /** 本周期尚未分析的表数；缺省表示本轮已收尾 */
  remaining?: number;
  /** 走降级路径时记录原因，便于从 cron 日志发现 D1 拒绝 ANALYZE */
  fallback?: string;
}

/** 解析进度值；越界或非法值按无进度处理，避免卡死在错误的表上 */
function parseProgress(raw: string | null | undefined): number | null {
  if (raw == null || raw === '') return null;
  const index = Number(raw);
  return Number.isInteger(index) && index >= 0 && index < ANALYZE_TABLES.length ? index : null;
}

async function upsertConfig(
  db: D1Database,
  key: string,
  value: string,
  description: string,
  now: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO system_config
         (key, value, description, config_type, config_group, is_public, is_sensitive, created_at, updated_at)
       VALUES (?, ?, ?, 'integer', 'system', 0, 0, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .bind(key, value, description, now, now)
    .run();
}

/** 收尾：先写完成时间再清进度，避免中途被中断后下一轮又从第 0 张重来 */
async function finishCycle(db: D1Database, now: number): Promise<void> {
  await upsertConfig(db, LAST_ANALYZE_KEY, String(now), '最近一次 ANALYZE 刷新查询优化器统计的时间', now);
  await db.prepare('DELETE FROM system_config WHERE key = ?').bind(PROGRESS_KEY).run();
}

/**
 * 到周期才执行，未到期直接返回。失败不抛出：统计刷新失败不应影响同批次的
 * 业务任务，但要记 fallback 让 cron 日志能定位。
 */
export async function runPeriodicAnalyze(db: D1Database): Promise<AnalyzeRunResult> {
  const now = Date.now();
  const { results } = await db
    .prepare('SELECT key, value FROM system_config WHERE key IN (?, ?)')
    .bind(LAST_ANALYZE_KEY, PROGRESS_KEY)
    .all<{ key: string; value: string | null }>();
  const values = new Map((results ?? []).map((row) => [row.key, row.value]));
  const last = Number(values.get(LAST_ANALYZE_KEY) ?? 0);

  let nextIndex = parseProgress(values.get(PROGRESS_KEY));
  if (nextIndex === null) {
    if (Number.isFinite(last) && last > 0 && now - last < ANALYZE_INTERVAL_MS) {
      return { ran: false, tables: 0 };
    }
    nextIndex = 0;
  }

  let tables = 0;
  let fallback: string | undefined;
  while (nextIndex < ANALYZE_TABLES.length) {
    const table = ANALYZE_TABLES[nextIndex];
    try {
      await db.prepare(`ANALYZE ${table}`).run();
    } catch (err) {
      // 若 D1 对 ANALYZE 的 prepared statement 有限制，退回官方文档支持的 PRAGMA optimize
      fallback = err instanceof Error ? err.message : String(err);
      try {
        await db.prepare('PRAGMA optimize').run();
      } catch (fallbackErr) {
        console.error('[db-maintenance] analyze fallback failed:', fallbackErr);
      }
      // 成功与降级都记录时间：否则失败时每小时重试一次，白白占写额度
      await finishCycle(db, now);
      return { ran: true, tables, fallback };
    }
    tables += 1;
    nextIndex += 1;
    // 每张表成功后立即落盘进度：调用被中断时下一轮从下一张继续，而不是重跑整轮
    if (nextIndex < ANALYZE_TABLES.length) {
      await upsertConfig(db, PROGRESS_KEY, String(nextIndex), 'ANALYZE 周期进度（下一张待分析表索引）', now);
      if (Date.now() - now >= ANALYZE_RUN_BUDGET_MS) {
        return { ran: true, tables, remaining: ANALYZE_TABLES.length - nextIndex };
      }
    }
  }

  await finishCycle(db, now);
  return { ran: true, tables };
}
