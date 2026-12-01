/**
 * 定时任务互斥锁回归：抢不到锁必须跳过本轮，异常必须 fail-open，任务失败仍释放锁。
 */
import { describe, it, expect, vi } from 'vitest';
import { withCronLock } from '../cron-lock';

interface FakeDbOptions {
  acquired?: boolean;
  prepareThrows?: boolean;
}

function createDb(opts: FakeDbOptions = {}) {
  const statements: string[] = [];
  const db = {
    prepare(sql: string) {
      if (opts.prepareThrows) throw new Error('cron_locks missing');
      statements.push(sql);
      return {
        bind: () => ({
          first: async () => (opts.acquired ? { key: 'job' } : null),
          run: async () => ({ meta: { changes: 1 } }),
        }),
      };
    },
  };
  return { db: db as unknown as D1Database, statements };
}

describe('withCronLock', () => {
  it('上一轮仍持锁时跳过本轮，不执行任务', async () => {
    const { db, statements } = createDb({ acquired: false });
    const task = vi.fn(async () => 'done');

    const result = await withCronLock(db, 'job', 60_000, task);

    expect(result).toBeNull();
    expect(task).not.toHaveBeenCalled();
    // 只执行了抢占 UPSERT，没有释放语句
    expect(statements).toHaveLength(1);
  });

  it('抢到锁时执行任务并释放锁', async () => {
    const { db, statements } = createDb({ acquired: true });
    const task = vi.fn(async () => 'result');

    const result = await withCronLock(db, 'job', 60_000, task);

    expect(result).toBe('result');
    expect(task).toHaveBeenCalledTimes(1);
    expect(statements.some(sql => sql.startsWith('DELETE FROM cron_locks'))).toBe(true);
  });

  it('加锁异常时按无锁执行，避免优化项卡死定时任务', async () => {
    const { db } = createDb({ prepareThrows: true });
    const task = vi.fn(async () => 'ran');

    await expect(withCronLock(db, 'job', 60_000, task)).resolves.toBe('ran');
    expect(task).toHaveBeenCalledTimes(1);
  });

  it('任务抛错时仍释放锁并向上抛出', async () => {
    const { db, statements } = createDb({ acquired: true });
    const task = vi.fn(async () => {
      throw new Error('task failed');
    });

    await expect(withCronLock(db, 'job', 60_000, task)).rejects.toThrow('task failed');
    expect(statements.some(sql => sql.startsWith('DELETE FROM cron_locks'))).toBe(true);
  });
});
