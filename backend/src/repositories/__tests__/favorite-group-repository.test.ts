import { describe, expect, it } from 'vitest';
import {
  assignFavoriteGroup,
  batchAssignFavorites,
  deleteFavoriteGroup,
  findFavoriteGroupByName,
  listFavoriteGroups,
  reorderFavoriteGroups,
} from '../favorite-group-repository';

interface Call {
  sql: string;
  args: unknown[];
}

function normalize(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim();
}

/**
 * 最小 D1 桩：记录每条语句与绑定参数，batch 按传入顺序返回预设 changes。
 * 只验证 SQL 结构与参数（尤其是 user_id 隔离），不模拟真实数据库。
 */
function createFakeDb(opts: {
  allRows?: unknown[];
  firstRow?: unknown;
  batchChanges?: number[];
} = {}) {
  const calls: Call[] = [];
  const batches: Call[][] = [];
  let batchIndex = 0;

  const make = (sql: string, args: unknown[] = []) => ({
    sql: normalize(sql),
    args,
    bind: (...next: unknown[]) => make(sql, next),
    all: async () => ({ results: opts.allRows ?? [] }),
    first: async () => {
      calls.push({ sql: normalize(sql), args });
      return opts.firstRow ?? null;
    },
    run: async () => {
      calls.push({ sql: normalize(sql), args });
      return { meta: { changes: 1 } };
    },
  });

  const db = {
    prepare: (sql: string) => make(sql),
    batch: async (statements: Array<{ sql: string; args: unknown[] }>) => {
      const record = statements.map((statement) => ({ sql: normalize(statement.sql), args: statement.args }));
      batches.push(record);
      const changes = opts.batchChanges?.[batchIndex] ?? 1;
      batchIndex += 1;
      return statements.map((_, index) => ({
        meta: { changes: index === statements.length - 1 ? changes : 0 },
      }));
    },
  } as unknown as D1Database;

  return { db, calls, batches };
}

describe('收藏分组仓储', () => {
  it('分组列表只统计当前用户的分组与归属', async () => {
    const { db } = createFakeDb({
      allRows: [{ id: 'g1', name: '默认', sort_order: 0, favorite_count: 2 }],
    });

    const groups = await listFavoriteGroups(db, 'user-1');

    expect(groups).toHaveLength(1);
    expect(groups[0].favorite_count).toBe(2);
  });

  it('重名检查带 excludeId 时排除自身', async () => {
    const { db, calls } = createFakeDb();

    await findFavoriteGroupByName(db, 'user-1', '合集', 'g2');

    expect(calls[0].sql).toContain('WHERE user_id = ? AND name = ? COLLATE NOCASE AND id != ?');
  });

  it('删除分组先清归属再删分组，且都带 user_id', async () => {
    const { db, batches } = createFakeDb({ batchChanges: [1] });

    const changes = await deleteFavoriteGroup(db, 'user-1', 'g1');

    expect(changes).toBe(1);
    expect(batches).toHaveLength(1);
    expect(batches[0][0].sql).toContain('DELETE FROM user_favorite_group_items');
    expect(batches[0][0].sql).toContain('group_id = ? AND user_id = ?');
    expect(batches[0][0].args).toEqual(['g1', 'user-1']);
    expect(batches[0][1].sql).toContain('DELETE FROM user_favorite_groups');
    expect(batches[0][1].args).toEqual(['g1', 'user-1']);
    // 返回的是删除分组的行数，不是归属行数
    expect(batches[0][1].sql).toContain('WHERE id = ? AND user_id = ?');
  });

  it('单条归组传 null 时只删除归属行', async () => {
    const { db, calls, batches } = createFakeDb();

    await assignFavoriteGroup(db, 'user-1', 'fav-1', null, 1000);

    expect(batches).toHaveLength(0);
    expect(calls[0].sql).toContain('DELETE FROM user_favorite_group_items');
    expect(calls[0].args).toEqual(['fav-1', 'user-1']);
  });

  it('单条归组使用 upsert，同一收藏不会产生多条归属', async () => {
    const { db, calls } = createFakeDb();

    await assignFavoriteGroup(db, 'user-1', 'fav-1', 'g1', 1000);

    expect(calls[0].sql).toContain('INSERT INTO user_favorite_group_items');
    expect(calls[0].sql).toContain('ON CONFLICT(favorite_id) DO UPDATE');
    expect(calls[0].args).toEqual(['fav-1', 'g1', 'user-1', 1000]);
  });

  it('批量归组只从当前用户名下选择收藏，且先清旧归属', async () => {
    const { db, batches } = createFakeDb();

    await batchAssignFavorites(db, 'user-1', ['fav-1', 'fav-2'], 'g1', 1000);

    expect(batches).toHaveLength(1);
    expect(batches[0][0].sql).toContain('DELETE FROM user_favorite_group_items');
    expect(batches[0][0].args).toEqual(['user-1', 'fav-1', 'fav-2']);
    expect(batches[0][1].sql).toContain('FROM user_favorites WHERE user_id = ?');
    expect(batches[0][1].args).toEqual(['g1', 'user-1', 1000, 'user-1', 'fav-1', 'fav-2']);
  });

  it('批量移回未分组时不写入任何新归属', async () => {
    const { db, calls } = createFakeDb();

    await batchAssignFavorites(db, 'user-1', ['fav-1'], null, 1000);

    expect(calls[0].sql).toContain('DELETE FROM user_favorite_group_items');
    expect(calls[0].args).toEqual(['user-1', 'fav-1']);
  });

  it('排序按传入顺序逐条更新，且每条都带 user_id', async () => {
    const { db, batches } = createFakeDb();

    await reorderFavoriteGroups(db, 'user-1', ['g2', 'g1'], 1000);

    expect(batches[0]).toHaveLength(2);
    expect(batches[0][0].args).toEqual([0, 1000, 'g2', 'user-1']);
    expect(batches[0][1].args).toEqual([1, 1000, 'g1', 'user-1']);
  });
});
