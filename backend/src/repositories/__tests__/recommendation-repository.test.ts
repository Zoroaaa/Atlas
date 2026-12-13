import { describe, expect, it } from 'vitest';
import { findJavCandidatesBySeeds } from '../recommendation-repository';

interface QueryCall {
  sql: string;
  args: unknown[];
}

function createFakeDb(
  rows: Array<Record<string, unknown>>,
  options?: { ftsThrows?: boolean }
) {
  const queries: QueryCall[] = [];

  const make = (sql: string, args: unknown[] = []) => ({
    bind: (...next: unknown[]) => make(sql, next),
    all: async () => {
      const normalized = sql.replace(/\s+/g, ' ').trim();
      queries.push({ sql: normalized, args });
      if (normalized.includes('data_records_fts') && options?.ftsThrows) {
        throw new Error('no such table: data_records_fts');
      }
      return { results: rows };
    },
  });

  const db = { prepare: (sql: string) => make(sql) } as unknown as D1Database;
  return { db, queries };
}

describe('findJavCandidatesBySeeds 推荐候选召回', () => {
  it('FTS 召回强制走最近更新时间索引并只绑定匹配表达式与条数', async () => {
    const { db, queries } = createFakeDb([{ id: 'r1', code: 'SSIS-001' }]);

    const rows = await findJavCandidatesBySeeds(
      db,
      { actors: ['演员A'], tags: ['标签1', '标签2'], publisher: '厂商X' },
      400
    );

    expect(rows).toEqual([{ id: 'r1', code: 'SSIS-001' }]);
    expect(queries).toHaveLength(1);
    // 索引名与迁移 0019 绑定，改索引名必须同步改这里与查询
    expect(queries[0].sql).toContain('INDEXED BY idx_data_records_jav_recent');
    expect(queries[0].sql).toContain('data_records_fts MATCH ?');
    // content_data 不参与打分，召回阶段不应再取这列，避免放大回表体积
    expect(queries[0].sql).not.toContain('content_data');
    expect(queries[0].args).toEqual([
      'actors : "演员A" OR tags : "标签1" OR tags : "标签2" OR publisher : "厂商X"',
      400,
    ]);
  });

  it('FTS 不可用时回退 LIKE，并保留相同的过滤与排序', async () => {
    const { db, queries } = createFakeDb([], { ftsThrows: true });

    const rows = await findJavCandidatesBySeeds(
      db,
      { actors: ['演员A'], tags: ['标签1'] },
      20
    );

    expect(rows).toEqual([]);
    expect(queries).toHaveLength(2);
    expect(queries[1].sql).toContain('actors LIKE ?');
    expect(queries[1].sql).toContain('ORDER BY last_updated_at DESC');
    expect(queries[1].args).toEqual(['%演员A%', '%标签1%', 20]);
  });

  it('种子为空时不查询数据库', async () => {
    const { db, queries } = createFakeDb([]);

    const rows = await findJavCandidatesBySeeds(db, { actors: [], tags: [] }, 10);

    expect(rows).toEqual([]);
    expect(queries).toHaveLength(0);
  });
});
