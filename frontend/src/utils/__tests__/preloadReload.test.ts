import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RELOAD_MARKER_PARAM,
  buildReloadUrl,
  installPreloadErrorReload,
  isChunkLoadError,
  stripReloadMarkerFromHref,
} from '../preloadReload';

function dispatchPreloadError(): Event {
  const event = new Event('vite:preloadError', { cancelable: true });
  window.dispatchEvent(event);
  return event;
}

function dispatchChunkRejection(message: string): void {
  const event = new Event('unhandledrejection') as PromiseRejectionEvent;
  Object.defineProperty(event, 'reason', { value: new TypeError(message) });
  window.dispatchEvent(event);
}

describe('isChunkLoadError', () => {
  it('识别各浏览器与 WebView 的 chunk 加载失败文案', () => {
    expect(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: https://a/x.js'))).toBe(true);
    expect(isChunkLoadError(new Error('error loading dynamically imported module'))).toBe(true);
    expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(isChunkLoadError(new Error('Unable to preload CSS for /assets/x.css'))).toBe(true);
    expect(isChunkLoadError('Loading chunk 42 failed.')).toBe(true);
  });

  it('普通业务错误不误判为 chunk 加载失败', () => {
    expect(isChunkLoadError(new Error('Cannot read properties of undefined'))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
    expect(isChunkLoadError({ message: 'boom' })).toBe(false);
  });
});

describe('构建版本参数工具', () => {
  it('附加版本参数时保留原查询参数与 hash', () => {
    const result = buildReloadUrl('https://atlas.wort.uk/main?tab=jav#top', 123);
    const parsed = new URL(result);
    expect(parsed.pathname).toBe('/main');
    expect(parsed.searchParams.get('tab')).toBe('jav');
    expect(parsed.searchParams.get(RELOAD_MARKER_PARAM)).toBe('123');
    expect(parsed.hash).toBe('#top');
  });

  it('移除版本参数时保留其余地址部分', () => {
    const result = stripReloadMarkerFromHref('https://atlas.wort.uk/main?tab=jav&__atlas_v=123#top');
    expect(result.changed).toBe(true);
    expect(result.url).toBe('/main?tab=jav#top');
    expect(stripReloadMarkerFromHref('https://atlas.wort.uk/main?tab=jav').changed).toBe(false);
  });
});

describe('installPreloadErrorReload', () => {
  let cleanup: (() => void) | undefined;

  beforeEach(() => {
    sessionStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    cleanup?.();
    cleanup = undefined;
    vi.restoreAllMocks();
    sessionStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  it('首次预加载失败时带缓存破坏参数刷新并阻止报错', () => {
    const reload = vi.fn();
    cleanup = installPreloadErrorReload(reload);

    const event = dispatchPreloadError();

    expect(reload).toHaveBeenCalledTimes(1);
    const target = new URL(reload.mock.calls[0][0] as string);
    expect(target.searchParams.get(RELOAD_MARKER_PARAM)).toBeTruthy();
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

  it('地址已带恢复参数时不再刷新，避免死循环', () => {
    window.history.replaceState(null, '', '/main?__atlas_v=1');
    const reload = vi.fn();
    cleanup = installPreloadErrorReload(reload);

    const event = dispatchPreloadError();

    expect(reload).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it('离线时不触发刷新', () => {
    vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    const reload = vi.fn();
    cleanup = installPreloadErrorReload(reload);

    dispatchPreloadError();

    expect(reload).not.toHaveBeenCalled();
  });

  it('未处理拒绝中的 chunk 错误同样触发自愈刷新', () => {
    const reload = vi.fn();
    cleanup = installPreloadErrorReload(reload);

    dispatchChunkRejection('Failed to fetch dynamically imported module: https://atlas.wort.uk/assets/x.js');

    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('普通未处理拒绝不会触发刷新', () => {
    const reload = vi.fn();
    cleanup = installPreloadErrorReload(reload);

    dispatchChunkRejection('Cannot read properties of undefined');

    expect(reload).not.toHaveBeenCalled();
  });
});
