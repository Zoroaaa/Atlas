import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installPreloadErrorReload } from '../preloadReload';

function dispatchPreloadError(): Event {
  const event = new Event('vite:preloadError', { cancelable: true });
  window.dispatchEvent(event);
  return event;
}

describe('installPreloadErrorReload', () => {
  let cleanup: (() => void) | undefined;

  beforeEach(() => {
    sessionStorage.clear();
  });

  afterEach(() => {
    cleanup?.();
    cleanup = undefined;
    vi.restoreAllMocks();
    sessionStorage.clear();
  });

  it('首次预加载失败时阻止报错并刷新页面', () => {
    const reload = vi.fn();
    cleanup = installPreloadErrorReload(reload);

    const event = dispatchPreloadError();

    expect(reload).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it('冷却期内重复失败不刷新，也不吞掉错误交给 ErrorBoundary', () => {
    const reload = vi.fn();
    cleanup = installPreloadErrorReload(reload);

    dispatchPreloadError();
    const second = dispatchPreloadError();

    expect(reload).toHaveBeenCalledTimes(1);
    expect(second.defaultPrevented).toBe(false);
  });

  it('超过冷却时间后允许再次刷新', () => {
    const reload = vi.fn();
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    cleanup = installPreloadErrorReload(reload);

    dispatchPreloadError();
    vi.spyOn(Date, 'now').mockReturnValue(now + 15_000);
    dispatchPreloadError();

    expect(reload).toHaveBeenCalledTimes(2);
  });
});
