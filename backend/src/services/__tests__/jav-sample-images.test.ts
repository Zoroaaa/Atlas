import { afterEach, describe, expect, it, vi } from 'vitest';
import { ensureJavSampleImages } from '../jav-sample-images';

interface WriteCall {
  sql: string;
  args: unknown[];
}

function normalize(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim();
}

function createFakeDb(row: { content_data: string | null } | null) {
  const writes: WriteCall[] = [];
  const make = (sql: string, args: unknown[] = []) => ({
    sql: normalize(sql),
    args,
    bind: (...next: unknown[]) => make(sql, next),
    first: async () => row,
    all: async () => ({ results: [] }),
    run: async () => {
      writes.push({ sql: normalize(sql), args });
      return { success: true };
    },
  });
  const db = {
    prepare: (sql: string) => make(sql),
  } as unknown as D1Database;
  return { db, writes };
}

const SAMPLE_SECTION = `
<h4>樣品圖像</h4>
<div id="sample-waterfall">
  <a class="sample-box" href="https://awsimgsrc.dmm.co.jp/pics_dig/digital/video/abc00123/abc00123jp-1.jpg">
    <div class="photo-frame"><img src="/pics/sample/abc00123_1.jpg"></div>
  </a>
  <a class="sample-box" href="https://awsimgsrc.dmm.co.jp/pics_dig/digital/video/abc00123/abc00123jp-2.jpg">
    <div class="photo-frame"><img src="/pics/sample/abc00123_2.jpg"></div>
  </a>
</div>`;

function detailHtml(withSamples: boolean): string {
  return `<html><head><title>ABC-123</title></head><body>
    <script>var gid = 1234; var uc = 0;</script>
    <script>var gid = 1234;</script>
    <div>${'x'.repeat(500)}</div>
    ${withSamples ? SAMPLE_SECTION : ''}
  </body></html>`;
}

function stubFetch(html: string, status = 200) {
  const fetchMock = vi.fn(async () => new Response(html, { status }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ensureJavSampleImages 本地库预览图按需回源', () => {
  it('本地已有预览图时直接读本地，不访问 JavBus 也不写库', async () => {
    const row = {
      content_data: JSON.stringify({
        sampleImages: ['https://awsimgsrc.dmm.co.jp/a-1.jpg'],
      }),
    };
    const { db, writes } = createFakeDb(row);
    const fetchMock = stubFetch(detailHtml(true));

    const images = await ensureJavSampleImages(db, 'ABC-123');

    expect(images).toEqual(['https://awsimgsrc.dmm.co.jp/a-1.jpg']);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(writes).toHaveLength(0);
  });

  it('本地已回源确认为空数组时不再重复抓取', async () => {
    const { db, writes } = createFakeDb({ content_data: JSON.stringify({ sampleImages: [] }) });
    const fetchMock = stubFetch(detailHtml(true));

    const images = await ensureJavSampleImages(db, 'ABC-123');

    expect(images).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(writes).toHaveLength(0);
  });

  it('本地缺字段时抓取 JavBus 详情并只回写 sampleImages', async () => {
    const { db, writes } = createFakeDb({
      content_data: JSON.stringify({ code: 'ABC-123', title: '旧标题' }),
    });
    const fetchMock = stubFetch(detailHtml(true));

    const images = await ensureJavSampleImages(db, 'ABC-123');

    expect(fetchMock).toHaveBeenCalled();
    expect(images).toEqual([
      'https://awsimgsrc.dmm.co.jp/pics_dig/digital/video/abc00123/abc00123jp-1.jpg',
      'https://awsimgsrc.dmm.co.jp/pics_dig/digital/video/abc00123/abc00123jp-2.jpg',
    ]);
    expect(writes).toHaveLength(1);
    expect(writes[0].sql).toContain('UPDATE data_records');
    expect(writes[0].sql).toContain('json_set');
    expect(writes[0].args[0]).toBe(JSON.stringify(images));
    expect(writes[0].args[1]).toBe('jav:ABC-123');
  });

  it('源站页面确实没有预览图时写入空数组避免重复抓取', async () => {
    const { db, writes } = createFakeDb({ content_data: JSON.stringify({ code: 'ABC-123' }) });
    stubFetch(detailHtml(false));

    const images = await ensureJavSampleImages(db, 'ABC-123');

    expect(images).toBeUndefined();
    expect(writes).toHaveLength(1);
    expect(writes[0].args[0]).toBe('[]');
  });

  it('回源失败不落库，留待下次重试', async () => {
    const { db, writes } = createFakeDb({ content_data: JSON.stringify({ code: 'XYZ-789' }) });
    stubFetch('not found', 404);

    const images = await ensureJavSampleImages(db, 'XYZ-789');

    expect(images).toBeUndefined();
    expect(writes).toHaveLength(0);
  });

  it('force 刷新时绕过本地已有预览图，重新回源并覆盖写库', async () => {
    const row = {
      content_data: JSON.stringify({
        sampleImages: ['https://www.javbus.com/imgs/loading/old-placeholder.gif'],
      }),
    };
    const { db, writes } = createFakeDb(row);
    const fetchMock = stubFetch(detailHtml(true));

    const images = await ensureJavSampleImages(db, 'ABC-123', { force: true });

    expect(fetchMock).toHaveBeenCalled();
    expect(images).toEqual([
      'https://awsimgsrc.dmm.co.jp/pics_dig/digital/video/abc00123/abc00123jp-1.jpg',
      'https://awsimgsrc.dmm.co.jp/pics_dig/digital/video/abc00123/abc00123jp-2.jpg',
    ]);
    expect(writes).toHaveLength(1);
    expect(writes[0].sql).toContain('json_set');
    expect(writes[0].args[0]).toBe(JSON.stringify(images));
  });

  it('force 刷新失败时返回 undefined 且不覆盖本地已有预览图', async () => {
    const row = {
      content_data: JSON.stringify({ sampleImages: ['https://awsimgsrc.dmm.co.jp/old.jpg'] }),
    };
    const { db, writes } = createFakeDb(row);
    stubFetch('not found', 404);

    const images = await ensureJavSampleImages(db, 'XYZ-789', { force: true });

    expect(images).toBeUndefined();
    expect(writes).toHaveLength(0);
  });
});
