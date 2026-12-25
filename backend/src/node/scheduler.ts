/**
 * Node 进程内 Cron 调度：按分钟触发 Worker 的 scheduled handler。
 *
 * 触发规则与 wrangler.toml 一致：每分钟调用 `* * * * *`，每小时第 5 分钟额外调用 `5 * * * *`；
 * 用 cron_locks 表做跨进程租约，保证多 Node 进程部署时同一时刻只有一个进程执行定时任务。
 */
import type { Env } from '@/types';
import { NodeExecutionContext } from './shims';

export interface ScheduledWorker {
  scheduled?: (
    event: { cron: string; scheduledTime: number },
    env: Env,
    ctx: unknown,
  ) => void | Promise<void>;
}

export interface SchedulerOptions {
  worker: ScheduledWorker;
  env: Env;
  enabled: boolean;
}

export interface SchedulerHandle {
  stop(): Promise<void>;
}

const MINUTE_MS = 60_000;
/** 租约 5 分钟：每分钟续租，进程崩溃后最多 5 分钟由其他进程接管，同时避免长任务期间被抢锁 */
const LEASE_TTL_MS = 5 * MINUTE_MS;
const LEASE_KEY = 'node.scheduler';
const SHUTDOWN_DRAIN_TIMEOUT_MS = 20_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function startScheduler(options: SchedulerOptions): SchedulerHandle {
  const { worker, env, enabled } = options;
  if (!enabled) {
    console.log('[scheduler] 已通过 SCHEDULER_ENABLED 关闭');
    return { async stop() {} };
  }
  if (!worker.scheduled) {
    console.warn('[scheduler] worker 没有 scheduled handler，跳过调度');
    return { async stop() {} };
  }

  const owner = crypto.randomUUID();
  const activeContexts = new Set<NodeExecutionContext>();
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;
  let leaseWarned = false;
  let hasLease = false;

  const tryAcquireLease = async (now: number): Promise<boolean> => {
    try {
      const row = await env.DB.prepare(
        `INSERT INTO cron_locks (key, locked_until, owner, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           locked_until = excluded.locked_until,
           owner = excluded.owner,
           updated_at = excluded.updated_at
         WHERE cron_locks.owner = ? OR cron_locks.locked_until <= ?
         RETURNING key`,
      )
        .bind(LEASE_KEY, now + LEASE_TTL_MS, owner, now, owner, now)
        .first<{ key: string }>();
      return Boolean(row);
    } catch (err) {
      // 表尚未建好（迁移未执行）时不阻塞调度，与 withCronLock 的失败策略一致
      if (!leaseWarned) {
        leaseWarned = true;
        console.warn('[scheduler] 获取调度租约失败，按单进程模式执行：', err);
      }
      return true;
    }
  };

  const dispatch = (cron: '* * * * *' | '5 * * * *', scheduledTime: number): void => {
    const ctx = new NodeExecutionContext();
    activeContexts.add(ctx);
    const scheduled = worker.scheduled as NonNullable<ScheduledWorker['scheduled']>;
    Promise.resolve(scheduled({ cron, scheduledTime }, env, ctx))
      .catch((err) => console.error(`[scheduler] cron ${cron} failed:`, err))
      .finally(() => {
        void ctx
          .drain()
          .catch((err) => console.error('[scheduler] drain failed:', err))
          .finally(() => activeContexts.delete(ctx));
      });
  };

  const tick = async (): Promise<void> => {
    if (stopped) return;
    const scheduledTime = Math.floor(Date.now() / MINUTE_MS) * MINUTE_MS;

    // 先续租再派发；抢不到租约说明另一个 Node 进程持有调度权，本轮跳过
    const acquired = await tryAcquireLease(scheduledTime);
    if (hasLease !== acquired) {
      console.log(acquired ? '[scheduler] 已获得定时任务调度权' : '[scheduler] 未获得调度租约，跳过本轮定时任务');
      hasLease = acquired;
    }
    if (acquired) {
      dispatch('* * * * *', scheduledTime);
      if (new Date(scheduledTime).getUTCMinutes() === 5) {
        dispatch('5 * * * *', scheduledTime);
      }
    }

    scheduleNext();
  };

  const scheduleNext = (): void => {
    if (stopped) return;
    const now = Date.now();
    const nextMinute = Math.floor(now / MINUTE_MS) * MINUTE_MS + MINUTE_MS;
    const delay = Math.max(0, nextMinute - now) + 50;
    timer = setTimeout(() => {
      void tick().catch((err) => {
        console.error('[scheduler] tick failed:', err);
        scheduleNext();
      });
    }, delay);
  };

  scheduleNext();

  return {
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      // 给正在执行的后台任务留出收尾时间，超时后直接结束
      const drainAll = Promise.all(Array.from(activeContexts).map((ctx) => ctx.drain().catch(() => undefined)));
      await Promise.race([drainAll, sleep(SHUTDOWN_DRAIN_TIMEOUT_MS)]);
      try {
        await env.DB.prepare('DELETE FROM cron_locks WHERE key = ? AND owner = ?')
          .bind(LEASE_KEY, owner)
          .run();
      } catch {
        // 释放失败由租约到期自动回收
      }
    },
  };
}
