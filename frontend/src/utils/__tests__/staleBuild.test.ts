import { describe, expect, it, vi } from 'vitest';
import { hasNewerBuild } from '../staleBuild';

function jsonResponse(payload: unknown, ok = true): Response {
  return {
    ok,
    json: async () => payload,
  } as Response;
}

describe('hasNewerBuild', () => {
  it('线上构建号与当前页面不一致时返回 true', async () => {
    const fetcher = vi.fn(async () => jsonResponse({ buildId: '200' }));
    await expect(hasNewerBuild('100', fetcher)).resolves.toBe(true);
    expect(fetcher).toHaveBeenCalledWith('/version.json', { cache: 'no-store' });
  });

  it('构建号一致或请求失败时返回 false', async () => {
    await expect(hasNewerBuild('100', vi.fn(async () => jsonResponse({ buildId: '100' })))).resolves.toBe(false);
    await expect(hasNewerBuild('100', vi.fn(async () => jsonResponse({ buildId: '200' }, false)))).resolves.toBe(false);
    await expect(hasNewerBuild('100', vi.fn(async () => { throw new Error('offline'); }))).resolves.toBe(false);
    await expect(hasNewerBuild('100', vi.fn(async () => jsonResponse({})))).resolves.toBe(false);
  });

  it('当前页面没有构建号时不发起请求', async () => {
    const fetcher = vi.fn(async () => jsonResponse({ buildId: '200' }));
    await expect(hasNewerBuild('', fetcher)).resolves.toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
