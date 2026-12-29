import { afterEach, describe, expect, it, vi } from 'vitest';
import { cachePreviewImages, coverTombstoneKey, invalidatePreviewImages, readBodyWithLimit } from '@/services/media-store';
import { coverObjectRef } from '@/services/media-key';

describe('media-store 读取上限', () => {
  it('Content-Length 超限时直接拒绝', async () => {
    const resp = new Response('x'.repeat(100), { headers: { 'content-length': '100' } });
    await expect(readBodyWithLimit(resp, 10)).resolves.toBeNull();
  });

  it('边读边计数，超限立即取消', async () => {
    const resp = new Response('x'.repeat(100));
    await expect(readBodyWithLimit(resp, 10)).resolves.toBeNull();
  });

  it('未超限时完整返回字节', async () => {
    const resp = new Response('hello');
    const data = await readBodyWithLimit(resp, 10);
    expect(data).not.toBeNull();
    expect(new TextDecoder().decode(data!)).toBe('hello');
  });
});

describe('media-store 失败墓碑 key', () => {
  it('与封面对象使用同一 hash，仅前缀不同', () => {
    const hash = 'ab'.repeat(32);
    expect(coverTombstoneKey(hash)).toBe(`covers/v1/miss/ab/${hash}`);
  });
});

describe('cachePreviewImages 预览图 R2 预热', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('未缓存时下载预览图并写入与代理一致的对象 key', async () => {
    const media = {
      head: vi.fn(async (_key: string) => null),
      put: vi.fn(async (_key: string, _data: ArrayBuffer) => undefined),
    };
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
    const fetchMock = vi.fn(async () => new Response(bytes, {
      status: 200,
      headers: { 'content-type': 'image/jpeg' },
    }));
    vi.stubGlobal('fetch', fetchMock);

    const url = 'https://www.javbus.com/imgs/bigsample/22yb_b_1.jpg';
    await cachePreviewImages({ MEDIA: media } as never, [url]);

    const ref = await coverObjectRef(url);
    expect(ref).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(media.put).toHaveBeenCalledTimes(1);
    expect(media.put.mock.calls[0][0]).toBe(ref!.objectKey);
  });

  it('R2 已存在对象时跳过回源', async () => {
    const media = {
      head: vi.fn(async (_key: string) => ({ size: 1024 })),
      put: vi.fn(async (_key: string, _data: ArrayBuffer) => undefined),
    };
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await cachePreviewImages({ MEDIA: media } as never, [
      'https://www.javbus.com/imgs/bigsample/22yb_b_1.jpg',
    ]);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(media.put).not.toHaveBeenCalled();
  });
});

describe('invalidatePreviewImages 预览图缓存失效', () => {
  it('删除预览图 R2 对象与对应失败墓碑', async () => {
    const media = {
      delete: vi.fn(async (_key: string) => undefined),
    };
    const url = 'https://www.javbus.com/imgs/bigsample/22yb_b_1.jpg';
    const ref = await coverObjectRef(url);

    await invalidatePreviewImages({ MEDIA: media } as never, [url]);

    expect(ref).not.toBeNull();
    expect(media.delete).toHaveBeenCalledWith(ref!.objectKey);
    expect(media.delete).toHaveBeenCalledWith(coverTombstoneKey(ref!.hash));
  });
});
