/**
 * 限流边界回归：IP 归一化、单窗口拒绝与 fail-open、多级限流预检不写库。
 */
import { describe, it, expect } from 'vitest';
import {
  normalizeIpForRateLimit,
  registerRateLimitKey,
  checkRateLimitD1,
  checkMultiLevelRateLimit,
} from '../rate-limit';

interface FakeDbOptions {
  rows?: Array<{ id: string; count: number; reset_at: number }>;
  runChanges?: number;
  batchChanges?: number[];
  firstRow?: { reset_at: number } | null;
  prepareThrows?: boolean;
}

/** 构造只覆盖限流所需调用的 D1 替身，并记录执行过的 SQL */
function createDb(opts: FakeDbOptions = {}) {
  const calls: string[] = [];
  const db = {
    prepare(sql: string) {
      if (opts.prepareThrows) throw new Error('d1 unavailable');
      calls.push(sql);
      return {
        bind: () => ({
          run: async () => ({ meta: { changes: opts.runChanges ?? 1 } }),
          all: async () => ({ results: opts.rows ?? [] }),
          first: async () => opts.firstRow ?? null,
        }),
      };
    },
    batch: async (writes: unknown[]) => {
      const changes = opts.batchChanges ?? writes.map(() => 1);
      return changes.map((count) => ({ meta: { changes: count } }));
    },
  };
  return { db: db as unknown as D1Database, calls };
}

describe('normalizeIpForRateLimit', () => {
  it('空值归为 unknown', () => {
    expect(normalizeIpForRateLimit('')).toBe('unknown');
    expect(normalizeIpForRateLimit('   ')).toBe('unknown');
  });

  it('IPv4 保留完整地址并去除首尾空格', () => {
    expect(normalizeIpForRateLimit(' 1.2.3.4 ')).toBe('1.2.3.4');
  });

  it('IPv6 按 /64 前缀聚合，忽略主机位', () => {
    expect(normalizeIpForRateLimit('2001:db8:abcd:1234:5678:9abc:def0:1111')).toBe('2001:db8:abcd:1234');
    // :: 缩写展开后同样只取前 4 组
    expect(normalizeIpForRateLimit('2001:db8::1')).toBe('2001:db8:0:0');
  });

  it('IPv4-mapped IPv6 还原为 IPv4 计数', () => {
    expect(normalizeIpForRateLimit('::ffff:192.168.1.5')).toBe('192.168.1.5');
  });

  it('去除 zone id', () => {
    expect(normalizeIpForRateLimit('fe80::1%eth0')).toBe('fe80:0:0:0');
  });
});

describe('registerRateLimitKey', () => {
  it('邮箱注册与 OAuth 共用同一 IP 前缀', () => {
    expect(registerRateLimitKey('1.2.3.4')).toBe('register:ip:1.2.3.4');
    expect(registerRateLimitKey('2001:db8::1')).toBe('register:ip:2001:db8:0:0');
  });
});

describe('checkRateLimitD1', () => {
  it('窗口未满时放行', async () => {
    const { db } = createDb({ runChanges: 1 });
    await expect(checkRateLimitD1(db, 'k', 60_000, 15)).resolves.toEqual({ allowed: true });
  });

  it('达到上限时拒绝，retryAfter 至少 1 秒', async () => {
    const { db } = createDb({
      runChanges: 0,
      firstRow: { reset_at: Date.now() + 5000 },
    });
    const result = await checkRateLimitD1(db, 'k', 60_000, 1);
    expect(result.allowed).toBe(false);
    expect(result.retryAfter).toBeGreaterThanOrEqual(1);
  });

  it('D1 异常时 fail-open 放行', async () => {
    const { db } = createDb({ prepareThrows: true });
    await expect(checkRateLimitD1(db, 'k')).resolves.toEqual({ allowed: true });
  });
});

describe('checkMultiLevelRateLimit', () => {
  it('无限制层级时直接放行且不访问数据库', async () => {
    const { db, calls } = createDb({ prepareThrows: true });
    const result = await checkMultiLevelRateLimit(db, 'k', []);
    expect(result.allowed).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it('任一层已超限时整体拒绝，且不再写入任何一层', async () => {
    const now = Date.now();
    const { db, calls } = createDb({
      rows: [{ id: 'k:L0', count: 5, reset_at: now + 60_000 }],
    });
    const result = await checkMultiLevelRateLimit(db, 'k', [
      { windowMs: 60_000, maxRequests: 5, label: '每分钟' },
    ]);
    expect(result.allowed).toBe(false);
    expect(result.level).toBe(0);
    expect(result.message).toContain('每分钟');
    // 只执行了预检 SELECT，没有触发写计数
    expect(calls).toHaveLength(1);
  });

  it('所有层未满时放行并写入计数', async () => {
    const { db } = createDb({
      rows: [{ id: 'k:L0', count: 1, reset_at: Date.now() + 60_000 }],
      batchChanges: [1, 1],
    });
    const result = await checkMultiLevelRateLimit(db, 'k', [
      { windowMs: 60_000, maxRequests: 5, label: '每分钟' },
      { windowMs: 3_600_000, maxRequests: 10, label: '每小时' },
    ]);
    expect(result.allowed).toBe(true);
  });

  it('D1 异常时 fail-open 放行', async () => {
    const { db } = createDb({ prepareThrows: true });
    await expect(
      checkMultiLevelRateLimit(db, 'k', [{ windowMs: 60_000, maxRequests: 5, label: '每分钟' }])
    ).resolves.toEqual({ allowed: true });
  });
});
