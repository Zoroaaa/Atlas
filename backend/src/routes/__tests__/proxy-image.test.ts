import { afterEach, describe, expect, it, vi } from 'vitest';
import { javRoutes } from '@/routes/jav';
import { coverObjectRef, previewObjectRef } from '@/services/media-key';

function createMediaMock(overrides: Record<string, unknown> = {}) {
  return {
    head: vi.fn(async (_key: string) => null as unknown),
    get: vi.fn(async (_key: string) => null as unknown),
    put: vi.fn(async (_key: string, _data: unknown, _options?: unknown) => undefined),
    delete: vi.fn(async (_key: string) => undefined),
    list: vi.fn(async () => ({ objects: [] })),
    ...overrides,
  };
}

function envWith(media: unknown) {
  return {
    MEDIA: media,
    APP_ENV: 'production',
    MEDIA_PUBLIC_BASE: '',
  } as never;
}

function proxyUrl(target: string): string {
  return `/proxy-image?url=${encodeURIComponent(target)}`;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('proxy-image 归一化与白名单', () => {
  it('旧代理形态先解包再校验，内层白名单域名可正常取图', async () => {
    const media = createMediaMock();
    const fetchMock = vi.fn(async () => new Response(
      new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
      { status: 200, headers: { 'content-type': 'image/jpeg' } },
    ));
    vi.stubGlobal('fetch', fetchMock);

    const inner = 'https://pics.dmm.co.jp/digital/video/x/xpl.jpg';
    const legacy = `https://old.example.com/api/jav/proxy-image?url=${encodeURIComponent(inner)}`;
    const res = await javRoutes.request(proxyUrl(legacy), undefined, envWith(media));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/jpeg');
  });

  it('解包后的 host 不在白名单时退回占位图，不回源', async () => {
    const media = createMediaMock();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const inner = 'https://evil.example.com/a.jpg';
    const legacy = `https://old.example.com/api/jav/proxy-image?url=${encodeURIComponent(inner)}`;
    const res = await javRoutes.request(proxyUrl(legacy), undefined, envWith(media));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(res.headers.get('content-type')).toBe('image/gif');
  });

  it('命中失败墓碑时不再回源', async () => {
    const media = createMediaMock({
      head: vi.fn(async (key: string) => (
        key.startsWith('covers/v1/miss/') ? { uploaded: new Date(), size: 0 } : null
      )),
    });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const res = await javRoutes.request(
      proxyUrl('https://pics.dmm.co.jp/digital/video/x/xpl.jpg'),
      undefined,
      envWith(media),
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(res.headers.get('content-type')).toBe('image/gif');
    expect(res.headers.get('cache-control')).toBe('public, max-age=300');
  });

  it('刷新版本参数 v 透传到 302 目标地址，避免命中旧图缓存', async () => {
    const media = createMediaMock({
      head: vi.fn(async (key: string) => (
        key.startsWith('covers/v1/orig/') ? { size: 1024 } : null
      )),
    });

    const env = {
      MEDIA: media,
      APP_ENV: 'production',
      MEDIA_PUBLIC_BASE: 'https://img.example.com',
    } as never;
    const target = 'https://pics.dmm.co.jp/digital/video/x/xpl.jpg';
    const res = await javRoutes.request(`${proxyUrl(target)}&v=2`, undefined, env);

    const ref = await coverObjectRef(target);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`https://img.example.com/${ref!.objectKey}?v=2`);
  });

  it('预览图 kind=preview 读取 jav_preview 命名空间对象', async () => {
    const target = 'https://www.javbus.com/imgs/bigsample/22yb_b_1.jpg';
    const ref = await previewObjectRef(target);
    expect(ref).not.toBeNull();

    const media = createMediaMock({
      head: vi.fn(async (key: string) => (key === ref!.objectKey ? { size: 1024 } : null)),
    });
    const env = {
      MEDIA: media,
      APP_ENV: 'production',
      MEDIA_PUBLIC_BASE: 'https://img.example.com',
    } as never;

    const res = await javRoutes.request(`${proxyUrl(target)}&kind=preview`, undefined, env);

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`https://img.example.com/${ref!.objectKey}`);
    expect(ref!.objectKey).toContain('/jav_preview/');
  });

  it('预览图回源后写入 jav_preview 对象 key', async () => {
    const target = 'https://www.javbus.com/imgs/bigsample/22yb_b_2.jpg';
    const ref = await previewObjectRef(target);
    const media = createMediaMock();
    const fetchMock = vi.fn(async () => new Response(
      new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
      { status: 200, headers: { 'content-type': 'image/jpeg' } },
    ));
    vi.stubGlobal('fetch', fetchMock);

    const res = await javRoutes.request(`${proxyUrl(target)}&kind=preview`, undefined, envWith(media));

    expect(res.status).toBe(200);
    expect(media.put).toHaveBeenCalled();
    expect(media.put.mock.calls[0][0]).toBe(ref!.objectKey);
  });
});
