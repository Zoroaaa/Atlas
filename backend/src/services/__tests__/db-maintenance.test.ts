/**
 * 周期 ANALYZE 任务回归：7 天闸门、逐表执行、失败降级与时间戳写回。
 */
import { describe, it, expect } from 'vitest';
import { runPeriodicAnalyze } from '../db-maintenance';

interface FakeDbOptions {
  lastAnalyzeAt?: string | null;
  analyzeError?: string;
}

interface FakeDb {
  db: D1Database;
  statements: string[];
  analyzeStatements: string[];
  configWrites: Array<{ key: string; value: string }>;
}

function createDb(opts: FakeDbOptions = {}): FakeDb {
  const statements: string[] = [];
  const analyzeStatements: string[] = [];
  const configWrites: Array<{ key: string; value: string }> = [];
  const db = {
    prepare(sql: string) {
      statements.push(sql);
      const run = async () => {
        if (sql.startsWith('ANALYZE ')) {
          analyzeStatements.push(sql);
          if (opts.analyzeError) throw new Error(opts.analyzeError);
        }
        return { meta: { changes: 1 } };
      };
      return {
        run,
        bind(...args: unknown[]) {
          const first = async () => {
            if (!sql.startsWith('SELECT value FROM system_config')) return null;
            return { value: opts.lastAnalyzeAt ?? null };
          };
          const boundRun = async () => {
            if (sql.startsWith('INSERT INTO system_config')) {
              configWrites.push({ key: String(args[0]), value: String(args[1]) });
            }
            return run();
          };
          return { first, run: boundRun };
        },
      };
    },
  };
  return {
    db: db as unknown as D1Database,
    statements,
    analyzeStatements,
    configWrites,
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

describe('runPeriodicAnalyze', () => {
  it('未到 7 天周期时只读一次配置就返回', async () => {
    const { db, statements, analyzeStatements, configWrites } = createDb({
      lastAnalyzeAt: String(Date.now() - 6 * DAY_MS),
    });

    const result = await runPeriodicAnalyze(db);

    expect(result).toEqual({ ran: false, tables: 0 });
    expect(statements).toHaveLength(1);
    expect(statements[0]).toContain('SELECT value FROM system_config');
    expect(analyzeStatements).toHaveLength(0);
    expect(configWrites).toHaveLength(0);
  });

  it('到期后逐表 ANALYZE 并写回执行时间', async () => {
    const { db, statements, analyzeStatements, configWrites } = createDb({
      lastAnalyzeAt: String(Date.now() - 8 * DAY_MS),
    });
    const before = Date.now();

    const result = await runPeriodicAnalyze(db);
    const after = Date.now();

    expect(result.ran).toBe(true);
    expect(result.tables).toBe(8);
    expect(analyzeStatements).toEqual([
      'ANALYZE data_records',
      'ANALYZE data_record_sources',
      'ANALYZE data_record_covers',
      'ANALYZE jav_detail_meta',
      'ANALYZE cover_assets',
      'ANALYZE user_search_history',
      'ANALYZE user_search_source_configs',
      'ANALYZE user_actions',
    ]);
    expect(statements).not.toContain('PRAGMA optimize');
    expect(configWrites).toHaveLength(1);
    expect(configWrites[0].key).toBe('db_analyze_at');
    const written = Number(configWrites[0].value);
    expect(written).toBeGreaterThanOrEqual(before);
    expect(written).toBeLessThanOrEqual(after);
  });

  it('首次运行（无历史记录）也会执行并写回时间', async () => {
    const { db, analyzeStatements, configWrites } = createDb({ lastAnalyzeAt: null });

    const result = await runPeriodicAnalyze(db);

    expect(result.ran).toBe(true);
    expect(analyzeStatements).toHaveLength(8);
    expect(configWrites).toHaveLength(1);
  });

  it('ANALYZE 失败时降级 PRAGMA optimize 并照常写回时间', async () => {
    const { db, statements, analyzeStatements, configWrites } = createDb({
      lastAnalyzeAt: String(Date.now() - 8 * DAY_MS),
      analyzeError: 'ANALYZE not allowed',
    });

    const result = await runPeriodicAnalyze(db);

    expect(result.ran).toBe(true);
    expect(result.tables).toBe(0);
    expect(result.fallback).toContain('ANALYZE not allowed');
    expect(analyzeStatements).toHaveLength(1);
    expect(statements).toContain('PRAGMA optimize');
    expect(configWrites).toHaveLength(1);
  });
});
