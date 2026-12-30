import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { recoverMock } = vi.hoisted(() => ({ recoverMock: vi.fn() }));

vi.mock('@/utils/preloadReload', () => ({
  recoverFromStaleAsset: recoverMock,
}));

import { getRunningBuildId } from '@/utils/staleBuild';
import { useStaleBuildWatch } from '../useStaleBuildWatch';

function mockVersionFetch(buildId: string): void {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok: true,
    json: async () => ({ buildId }),
  } as Response);
}

describe('useStaleBuildWatch', () => {
  beforeEach(() => {
    recoverMock.mockReset();
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('回到前台发现线上有新构建时触发刷新', async () => {
    mockVersionFetch('remote-build');
    renderHook(() => useStaleBuildWatch(true));

    window.dispatchEvent(new Event('focus'));

    await waitFor(() => expect(recoverMock).toHaveBeenCalledTimes(1));
  });

  it('构建号一致时不刷新，且节流期内不重复请求', async () => {
    // 模拟线上 version.json 返回与当前构建一致
    mockVersionFetch(getRunningBuildId());
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    renderHook(() => useStaleBuildWatch(true));

    window.dispatchEvent(new Event('focus'));
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    window.dispatchEvent(new Event('focus'));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(recoverMock).not.toHaveBeenCalled();
  });

  it('未启用（浏览器环境）时不请求 version.json', async () => {
    mockVersionFetch('remote-build');
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    renderHook(() => useStaleBuildWatch(false));

    window.dispatchEvent(new Event('focus'));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(recoverMock).not.toHaveBeenCalled();
  });
});
