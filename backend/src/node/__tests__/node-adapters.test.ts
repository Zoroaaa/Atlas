/**
 * Node 部署适配层测试：SQLite D1 兼容层、本地媒体存储驱动、Cache API 兜底。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SqliteD1Database } from '../d1';
import { LocalMediaBucket } from '../storage/local';
import { installCachesShim } from '../shims';

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'atlas-node-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('SqliteD1Database', () => {
  it('支持 prepare/bind/first/all/run 与事务 batch', async () => {
    const dir = makeTempDir();
    const db = new SqliteD1Database(path.join(dir, 'test.sqlite3'));
    await db.exec('CREATE TABLE items (id TEXT PRIMARY KEY, name TEXT, count INTEGER)');
    const run = await db.prepare('INSERT INTO items (id, name, count) VALUES (?, ?, ?)').bind('a', 'alpha', 1).run();
    expect(run.meta.changes).toBe(1);
    expect(run.meta.last_row_id).toBeGreaterThan(0);

    const first = await db.prepare('SELECT * FROM items WHERE id = ?').bind('a').first<{ name: string; count: number }>();
    expect(first?.name).toBe('alpha');
    expect(first?.count).toBe(1);

    const all = await db.prepare('SELECT id FROM items ORDER BY id').all<{ id: string }>();
    expect(all.results.map((row) => row.id)).toEqual(['a']);

    await db
      .prepare('UPDATE items SET count = ? WHERE id = ?')
      .bind(5, 'a')
      .run();
    expect(await db.prepare('SELECT count FROM items WHERE id = ?').bind('a').first<{ count: number }>()).toEqual({ count: 5 });

    const batch = await db.batch([
      db.prepare('INSERT INTO items (id, name, count) VALUES (?, ?, ?)').bind('b', 'beta', 2),
      db.prepare('SELECT id FROM items ORDER BY id'),
    ]);
    expect(batch[0]?.meta.changes).toBe(1);
    expect((batch[1]?.results as Array<{ id: string }>).map((row) => row.id)).toEqual(['a', 'b']);

    // batch 第二句主键冲突时整批回滚
    await expect(
      db.batch([
        db.prepare('INSERT INTO items (id, name, count) VALUES (?, ?, ?)').bind('c', 'gamma', 3),
        db.prepare('INSERT INTO items (id, name, count) VALUES (?, ?, ?)').bind('a', 'dup', 4),
      ]),
    ).rejects.toThrow();
    expect(await db.prepare('SELECT id FROM items WHERE id = ?').bind('c').first()).toBeNull();
    db.close();
  });

  it('文件数据库启用 WAL 且支持 FTS5', async () => {
    const dir = makeTempDir();
    const db = new SqliteD1Database(path.join(dir, 'test.sqlite3'));
    const mode = await db.prepare('PRAGMA journal_mode').first<{ journal_mode: string }>();
    expect(mode?.journal_mode).toBe('wal');
    await db.exec("CREATE VIRTUAL TABLE docs USING fts5(body)");
    await db.prepare('INSERT INTO docs (body) VALUES (?)').bind('atlas search').run();
    const hit = await db
      .prepare('SELECT body FROM docs WHERE docs MATCH ?')
      .bind('atlas')
      .first<{ body: string }>();
    expect(hit?.body).toBe('atlas search');
    db.close();
  });
});

describe('LocalMediaBucket', () => {
  it('写入后可 head/get/list/delete，并保存元数据与保持 URL key 不变', async () => {
    const dir = makeTempDir();
    const bucket = new LocalMediaBucket(dir);
    const key = 'covers/v1/orig/jav/ab/abc123';
    await bucket.put(key, new Uint8Array([1, 2, 3]), {
      httpMetadata: { contentType: 'image/jpeg', cacheControl: 'public, max-age=31536000' },
      customMetadata: { srcHost: 'example.com' },
    });
    await bucket.put('covers/v1/miss/jav/ab/abc123', new Uint8Array([4]));
    await bucket.put('other/keep', 'text');

    const head = await bucket.head(key);
    expect(head?.size).toBe(3);
    expect(head?.httpMetadata.contentType).toBe('image/jpeg');
    expect(head?.customMetadata.srcHost).toBe('example.com');

    const body = await bucket.get(key);
    expect(body).not.toBeNull();
    expect(Array.from(new Uint8Array(await body!.arrayBuffer()))).toEqual([1, 2, 3]);
    expect(await body!.text()).toBe('\u0001\u0002\u0003');

    const listed = await bucket.list({ prefix: 'covers/' });
    expect(listed.objects.map((item) => item.key)).toEqual(['covers/v1/miss/jav/ab/abc123', key]);
    // 元数据侧车文件不暴露在列表中
    expect(listed.objects.every((item) => !item.key.startsWith('.meta'))).toBe(true);

    const page1 = await bucket.list({ prefix: 'covers/', limit: 1 });
    expect(page1.objects).toHaveLength(1);
    expect(page1.truncated).toBe(true);
    const page2 = await bucket.list({ prefix: 'covers/', limit: 1, cursor: page1.cursor });
    expect(page2.objects.map((item) => item.key)).toEqual([key]);
    expect(page2.truncated).toBe(false);

    await bucket.delete([key, 'covers/v1/miss/jav/ab/abc123']);
    expect(await bucket.head(key)).toBeNull();
    expect((await bucket.list({ prefix: 'covers/' })).objects).toHaveLength(0);
  });

  it('拒绝越界 key', async () => {
    const dir = makeTempDir();
    const bucket = new LocalMediaBucket(dir);
    await expect(bucket.put('../escape', 'x')).rejects.toThrow();
    await expect(bucket.put('/abs', 'x')).rejects.toThrow();
    await expect(bucket.put('.meta/x', 'x')).rejects.toThrow();
  });
});

describe('Cache API 兜底', () => {
  it('put/match/delete 并按 max-age 缓存响应', async () => {
    installCachesShim();
    const cache = (globalThis as unknown as { caches: { default: { match: (r: Request) => Promise<Response | undefined>; put: (r: Request, res: Response) => Promise<void>; delete: (r: Request) => Promise<boolean> } } }).caches.default;
    const req = new Request('https://atlas.test/cache-test/1');
    if (await cache.match(req)) await cache.delete(req);

    await cache.put(
      req,
      new Response('cached-body', {
        headers: { 'content-type': 'text/plain', 'cache-control': 'public, max-age=60' },
      }),
    );
    const hit = await cache.match(req);
    expect(hit?.status).toBe(200);
    expect(hit?.headers.get('content-type')).toBe('text/plain');
    expect(await hit?.text()).toBe('cached-body');
    expect(await cache.delete(req)).toBe(true);
    expect(await cache.match(req)).toBeUndefined();

    // no-store 不写入缓存
    const noStoreReq = new Request('https://atlas.test/cache-test/no-store');
    await cache.put(noStoreReq, new Response('x', { headers: { 'cache-control': 'no-store' } }));
    expect(await cache.match(noStoreReq)).toBeUndefined();
  });
});
