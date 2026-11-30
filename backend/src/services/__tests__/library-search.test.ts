import { describe, expect, it } from 'vitest';
import { searchLibraryRecords } from '../library-record';

interface QueryCall {
  sql: string;
  args: unknown[];
}

function createFakeDb(
  total: number,
  rows: Array<Record<string, unknown>>,
  options?: { ftsTotal?: number; ftsThrows?: boolean }
) {
  const queries: QueryCall[] = [];

  const make = (sql: string, args: unknown[] = []) => {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    const isFts = normalized.includes('data_records_fts');
    return {
      bind: (...next: unknown[]) => make(sql, next),
      first: async () => {
        queries.push({ sql: normalized, args });
        if (isFts && options?.ftsThrows) {
          throw new Error('no such table: data_records_fts');
        }
        return { total: isFts ? (options?.ftsTotal ?? 0) : total };
      },
      all: async () => {
        queries.push({ sql: normalized, args });
        return { results: rows };
      },
    };
  };

  const db = {
    prepare: (sql: string) => make(sql),
  } as unknown as D1Database;

  return { db, queries };
}

describe('searchLibraryRecords 本地库关键词检索', () => {
  it('空关键词直接返回空结果且不查询数据库', async () => {
    const { db, queries } = createFakeDb(0, []);
    const result = await searchLibraryRecords(db, { q: '   ' });

    expect(result).toEqual({
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
      hasMore: false,
    });
    expect(queries).toHaveLength(0);
  });

  it('FTS5 命中时直接返回全文索引结果，不再回退 LIKE', async () => {
    const { db, queries } = createFakeDb(
      0,
      [
        {
          id: 'rec-fts',
          record_type: 'anime',
          title: 'Steins Gate',
          cover: null,
          code: 'bgm:3227',
          actors: null,
          release_date: '2011-04-06',
          publisher: 'White Fox',
          tags: JSON.stringify(['科幻']),
          rating: '9.1',
          detail_completed: 1,
          last_updated_at: 1700000000000,
        },
      ],
      { ftsTotal: 1 }
    );

    const result = await searchLibraryRecords(db, { q: 'Steins Gate', type: 'anime' });

    expect(queries).toHaveLength(2);
    expect(queries[0].sql).toContain('data_records_fts MATCH ?');
    expect(queries[0].args).toEqual(['"Steins"* AND "Gate"*', 'anime']);
    expect(result.total).toBe(1);
    expect(result.items[0].id).toBe('rec-fts');
  });

  it('FTS5 不可用或未命中时正确转义 LIKE 通配符并回退查询', async () => {
    const { db, queries } = createFakeDb(
      25,
      [
        {
          id: 'rec-1',
          record_type: 'jav',
          title: '100% 示例_作品',
          cover: 'https://img.example.com/1.jpg',
          code: 'ABC-123',
          actors: JSON.stringify(['演员A']),
          release_date: '2025-01-01',
          publisher: '厂商X',
          tags: JSON.stringify(['标签1', '标签2']),
          rating: '9.0',
          detail_completed: 1,
          last_updated_at: 1700000000000,
        },
      ],
      { ftsThrows: true }
    );

    const result = await searchLibraryRecords(db, {
      q: '100%_a\\b',
      type: 'jav',
      page: 2,
      pageSize: 10,
    });

    expect(queries).toHaveLength(3);
    expect(queries[1].args[0]).toBe('%100\\%\\_a\\\\b%');
    expect(queries[1].args[5]).toBe('jav');
    expect(queries[2].args.slice(-2)).toEqual([10, 10]);

    expect(result.total).toBe(25);
    expect(result.page).toBe(2);
    expect(result.pageSize).toBe(10);
    expect(result.hasMore).toBe(true);
    expect(result.items).toEqual([
      {
        id: 'rec-1',
        recordType: 'jav',
        title: '100% 示例_作品',
        cover: 'https://img.example.com/1.jpg',
        code: 'ABC-123',
        actors: ['演员A'],
        releaseDate: '2025-01-01',
        publisher: '厂商X',
        tags: ['标签1', '标签2'],
        rating: '9.0',
        detailCompleted: true,
        lastUpdatedAt: 1700000000000,
      },
    ]);
  });
});
