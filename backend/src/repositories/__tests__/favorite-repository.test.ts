import { describe, expect, it } from 'vitest';
import {
  batchDeleteFavorites,
  deleteFavorite,
  listAllFavorites,
  listFavoritesPaged,
} from '../favorite-repository';

interface Call {
  sql: string;
  args: unknown[];
}

function normalize(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim();
}

/** 最小 D1 桩：分别记录 SELECT 与写语句，按 SQL 内容返回预设结果。 */
function createFakeDb(rows: unknown[] = [], count = 0, batchChanges = 1) {
  const calls: Call[] = [];
  const batches: Call[][] = [];

  const make = (sql: string, args: unknown[] = []) => ({
    sql: normalize(sql),
    args,
    bind: (...next: unknown[]) => make(sql, next),
    all: async () => {
      calls.push({ sql: normalize(sql), args });
      return { results: rows };
    },
    first: async () => {
      calls.push({ sql: normalize(sql), args });
      return { count };
    },
    run: async () => {
      calls.push({ sql: normalize(sql), args });
      return { meta: { changes: 1 } };
    },
  });

  const db = {
    prepare: (sql: string) => make(sql),
    batch: async (statements: Array<{ sql: string; args: unknown[] }>) => {
      batches.push(statements.map((s) => ({ sql: normalize(s.sql), args: s.args })));
      return statements.map((_, index) => ({
        meta: { changes: index === statements.length - 1 ? batchChanges : 0 },
      }));
    },
  } as unknown as D1Database;

  return { db, calls, batches };
}

describe('收藏仓储分组筛选', () => {
  it('指定分组时 SELECT 与 COUNT 都带 join、分组条件与 user_id', async () => {
    const { db, calls } = createFakeDb([{ id: 'fav-1' }], 1);

    const result = await listFavoritesPaged(db, 'user-1', {
      q: '',
      sortKey: 'created_at',
      sortDir: 'DESC',
      limit: 20,
      offset: 20,
      groupId: 'g1',
    });

    expect(result.total).toBe(1);
    const select = calls.find((call) => call.sql.startsWith('SELECT f.*'))!;
    const countCall = calls.find((call) => call.sql.startsWith('SELECT COUNT(*)'))!;

    expect(select.sql).toContain('LEFT JOIN user_favorite_group_items gi');
    expect(select.sql).toContain('gi.group_id = ?');
    expect(select.args).toEqual(['user-1', 'user-1', 'g1', 20, 20]);

    expect(countCall.sql).toContain('gi.group_id = ?');
    // COUNT 不应带分页参数
    expect(countCall.args).toEqual(['user-1', 'user-1', 'g1']);
  });

  it('未分组视图使用 IS NULL，不绑定分组 id', async () => {
    const { db, calls } = createFakeDb();

    await listFavoritesPaged(db, 'user-1', {
      q: '',
      sortKey: 'title',
      sortDir: 'ASC',
      limit: 10,
      offset: 0,
      groupId: 'ungrouped',
    });

    const select = calls.find((call) => call.sql.startsWith('SELECT f.*'))!;
    expect(select.sql).toContain('gi.group_id IS NULL');
    expect(select.args).toEqual(['user-1', 'user-1', 10, 0]);
  });

  it('全部视图不加分组条件，但仍按 user_id 隔离', async () => {
    const { db, calls } = createFakeDb();

    await listFavoritesPaged(db, 'user-1', {
      q: '',
      sortKey: 'created_at',
      sortDir: 'DESC',
      limit: 10,
      offset: 0,
      groupId: 'all',
    });

    const select = calls.find((call) => call.sql.startsWith('SELECT f.*'))!;
    expect(select.sql).not.toContain('gi.group_id =');
    expect(select.sql).not.toContain('gi.group_id IS NULL');
    expect(select.args.slice(0, 2)).toEqual(['user-1', 'user-1']);
  });

  it('标题搜索转义 LIKE 通配符并保留 user_id 条件', async () => {
    const { db, calls } = createFakeDb();

    await listFavoritesPaged(db, 'user-1', {
      q: '100%',
      sortKey: 'created_at',
      sortDir: 'DESC',
      limit: 10,
      offset: 0,
    });

    const select = calls.find((call) => call.sql.startsWith('SELECT f.*'))!;
    expect(select.args).toContain('%100\\%%');
  });

  it('全量导出同样带 group_id 且只查当前用户', async () => {
    const { db, calls } = createFakeDb([]);

    await listAllFavorites(db, 'user-1');

    expect(calls[0].sql).toContain('gi.group_id AS group_id');
    expect(calls[0].args).toEqual(['user-1', 'user-1']);
  });
});

describe('收藏删除与批量删除', () => {
  it('单条删除先清归属再删收藏，均带 user_id', async () => {
    const { db, batches } = createFakeDb([], 0, 1);

    const changes = await deleteFavorite(db, 'fav-1', 'user-1');

    expect(changes).toBe(1);
    expect(batches[0][0].sql).toContain('DELETE FROM user_favorite_group_items');
    expect(batches[0][0].args).toEqual(['fav-1', 'user-1']);
    expect(batches[0][1].sql).toContain('DELETE FROM user_favorites');
    expect(batches[0][1].args).toEqual(['fav-1', 'user-1']);
  });

  it('批量删除的 IN 列表与 user_id 同时绑定，删不到他人记录', async () => {
    const { db, batches } = createFakeDb([], 0, 2);

    const changes = await batchDeleteFavorites(db, 'user-1', ['fav-1', 'fav-2']);

    expect(changes).toBe(2);
    expect(batches[0][0].args).toEqual(['user-1', 'fav-1', 'fav-2']);
    expect(batches[0][1].sql).toContain('WHERE user_id = ? AND id IN (?,?)');
    expect(batches[0][1].args).toEqual(['user-1', 'fav-1', 'fav-2']);
  });
});
