/**
 * 周期 ANALYZE 任务回归：7 天闸门、逐表进度落盘、时间预算分批、失败降级与时间戳写回。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { runPeriodicAnalyze } from '../db-maintenance';

interface FakeDbOptions {
  config?: Record<string, string>;
  analyzeError?: string;
  onAnalyze?: (table: string) => void;
}

interface FakeDb {
  db: D1Database;
  statements: string[];
  analyzeStatements: string[];
  configWrites: Array<{ key: string; value: string }>;
  configDeletes: string[];
}

function createDb(opts: FakeDbOptions = {}): FakeDb {
  const statements: string[] = [];
  const analyzeStatements: string[] = [];
  const configWrites: Array<{ key: string; value: string }> = [];
  const configDeletes: string[] = [];
  const config = opts.config ?? {};

  const db = {
    prepare(sql: string) {
      statements.push(sql);
      const run = async () => {
        if (sql.startsWith('ANALYZE ')) {
          const table = sql.slice('ANALYZE '.length);
          analyzeStatements.push(table);
          opts.onAnalyze?.(table);
          if (opts.analyzeError) throw new Error(opts.analyzeError);
        }
        return { meta: { changes: 1 } };
      };
      return {
        run,
        bind(...args: unknown[]) {
          return {
            all: async () => {
              if (!sql.startsWith('SELECT key, value FROM system_config')) return { results: [] };
              const results = args
                .map((arg) => String(arg))
                .filter((key) => Object.prototype.hasOwnProperty.call(config, key))
                .map((key) => ({ key, value: config[key] }));
              return { results };
            },
            run: async () => {
              if (sql.startsWith('INSERT INTO system_config')) {
                configWrites.push({ key: String(args[0]), value: String(args[1]) });
              }
              if (sql.startsWith('DELETE FROM system_config')) {
                configDeletes.push(String(args[0]));
              }
              return run();
            },
          };
        },
      };
    },
  };

  return {
    db: db as unknown as D1Database,
    statements,
    analyzeStatements,
    configWrites,
    configDeletes,
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const ALL_TABLES = [
  'data_records',
  'data_record_sources',
  'data_record_covers',
  'jav_detail_meta',
  'cover_assets',
  'user_search_history',
  'user_search_source_configs',
  'user_actions',
];

afterEach(() => {
  vi.restoreAllMocks();
});

describe('runPeriodicAnalyze', () => {
  it('未到 7 天周期且无残留进度时只读配置就返回', async () => {
    const { db, statements, analyzeStatements, configWrites, configDeletes } = createDb({
      config: { db_analyze_at: String(Date.now() - 6 * DAY_MS) },
    });

    const result = await runPeriodicAnalyze(db);

    expect(result).toEqual({ ran: false, tables: 0 });
    expect(statements).toHaveLength(1);
    expect(statements[0]).toContain('SELECT key, value FROM system_config');
    expect(analyzeStatements).toHaveLength(0);
    expect(configWrites).toHaveLength(0);
    expect(configDeletes).toHaveLength(0);
  });

  it('到期后一次跑完 8 张表，逐表落盘进度并在最后写回完成时间、清除进度', async () => {
    const { db, analyzeStatements, configWrites, configDeletes } = createDb({
      config: { db_analyze_at: String(Date.now() - 8 * DAY_MS) },
    });
    const before = Date.now();

    const result = await runPeriodicAnalyze(db);
    const after = Date.now();

    expect(result.ran).toBe(true);
    expect(result.tables).toBe(8);
    expect(result.remaining).toBeUndefined();
    expect(analyzeStatements).toEqual(ALL_TABLES);
    // 前 7 张表各写一次进度，最后写完成时间
    expect(configWrites.map((w) => [w.key, w.value])).toEqual([
      ['db_analyze_progress', '1'],
      ['db_analyze_progress', '2'],
      ['db_analyze_progress', '3'],
      ['db_analyze_progress', '4'],
      ['db_analyze_progress', '5'],
      ['db_analyze_progress', '6'],
      ['db_analyze_progress', '7'],
      ['db_analyze_at', expect.any(String)],
    ]);
    const written = Number(configWrites[configWrites.length - 1].value);
    expect(written).toBeGreaterThanOrEqual(before);
    expect(written).toBeLessThanOrEqual(after);
    expect(configDeletes).toEqual(['db_analyze_progress']);
  });

  it('存在进度时从下一张表续跑，不重头开始', async () => {
    const { db, analyzeStatements, configWrites, configDeletes } = createDb({
      config: {
        db_analyze_at: String(Date.now() - 8 * DAY_MS),
        db_analyze_progress: '5',
      },
    });

    const result = await runPeriodicAnalyze(db);

    expect(result.ran).toBe(true);
    expect(result.tables).toBe(3);
    expect(analyzeStatements).toEqual(['user_search_history', 'user_search_source_configs', 'user_actions']);
    expect(configWrites.map((w) => [w.key, w.value])).toEqual([
      ['db_analyze_progress', '6'],
      ['db_analyze_progress', '7'],
      ['db_analyze_at', expect.any(String)],
    ]);
    expect(configDeletes).toEqual(['db_analyze_progress']);
  });

  it('时间预算耗尽时提前收尾并保留进度，下一轮从下一张表继续', async () => {
    let clock = 1_700_000_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    const { db, analyzeStatements, configWrites, configDeletes } = createDb({
      config: { db_analyze_at: String(clock - 8 * DAY_MS) },
      onAnalyze: () => {
        // 每张表模拟耗时 12 秒，两张表后超过 20 秒预算
        clock += 12_000;
      },
    });

    const result = await runPeriodicAnalyze(db);

    expect(result.ran).toBe(true);
    expect(result.tables).toBe(2);
    expect(result.remaining).toBe(6);
    expect(analyzeStatements).toEqual(['data_records', 'data_record_sources']);
    expect(configWrites).toEqual([
      { key: 'db_analyze_progress', value: '1' },
      { key: 'db_analyze_progress', value: '2' },
    ]);
    expect(configDeletes).toEqual([]);
  });

  it('ANALYZE 失败时降级 PRAGMA optimize，并结束本周期避免每小时重试', async () => {
    const { db, statements, analyzeStatements, configWrites, configDeletes } = createDb({
      config: { db_analyze_at: String(Date.now() - 8 * DAY_MS) },
      analyzeError: 'ANALYZE not allowed',
    });

    const result = await runPeriodicAnalyze(db);

    expect(result.ran).toBe(true);
    expect(result.tables).toBe(0);
    expect(result.fallback).toContain('ANALYZE not allowed');
    expect(analyzeStatements).toEqual(['data_records']);
    expect(statements).toContain('PRAGMA optimize');
    expect(configWrites).toHaveLength(1);
    expect(configWrites[0].key).toBe('db_analyze_at');
    expect(configDeletes).toEqual(['db_analyze_progress']);
  });

  it('非法进度值按无进度处理，到期时从第 0 张重新开始', async () => {
    const { db, analyzeStatements } = createDb({
      config: {
        db_analyze_at: String(Date.now() - 8 * DAY_MS),
        db_analyze_progress: '999',
      },
    });

    const result = await runPeriodicAnalyze(db);

    expect(result.ran).toBe(true);
    expect(result.tables).toBe(8);
    expect(analyzeStatements).toEqual(ALL_TABLES);
  });
});
