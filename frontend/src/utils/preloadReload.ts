/**
 * 部署后旧页面引用失效 chunk 时的自愈刷新。
 *
 * 约束：服务端对已不存在的 /assets/* 会按 SPA 回退返回 index.html，浏览器按脚本解析失败；
 * App 壳页面常驻远长于浏览器标签页，且 WebView 可能命中旧文档缓存，因此刷新必须带一次性
 * URL 参数绕过各层缓存键，并用参数自身与冷却时间双重防循环。
 */

/** sessionStorage 中记录上次自愈时间，避免同一轮故障里多个错误事件重复刷新 */
export const RELOAD_GUARD_KEY = 'atlas:preload-reload-at';
/** 自愈跳转携带的一次性参数，启动后由 stripReloadMarker 清理 */
export const RELOAD_MARKER_PARAM = '__atlas_v';
/** 同一轮故障的冷却时间：错误事件、未处理拒绝与预加载事件可能连续到达 */
export const RELOAD_COOLDOWN_MS = 15_000;

// 各浏览器/WebView 在动态模块、CSS 预加载失败时的报错文案不一致，统一按特征匹配
const CHUNK_ERROR_PATTERNS: readonly RegExp[] = [
  /Failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /dynamically imported module/i,
  /Importing a module script failed/i,
  /Unable to preload CSS/i,
  /Loading chunk [\w-]+ failed/i,
  /Loading CSS chunk/i,
  /ChunkLoadError/,
];

/** 判断错误是否为部署后 chunk/样式加载失败（覆盖 Safari、Firefox 与 Android WebView 文案）。 */
export function isChunkLoadError(error: unknown): boolean {
  let message = '';
  if (typeof error === 'string') {
    message = error;
  } else if (error instanceof Error) {
    message = error.message;
  } else if (error && typeof error === 'object' && 'message' in error) {
    const candidate = (error as { message?: unknown }).message;
    if (typeof candidate === 'string') message = candidate;
  }
  if (!message) return false;
  return CHUNK_ERROR_PATTERNS.some((pattern) => pattern.test(message));
}

/** 给目标地址附加一次性版本参数，覆盖旧值并保留原 path/search/hash。 */
export function buildReloadUrl(href: string, token: number = Date.now()): string {
  const base = typeof window !== 'undefined' ? window.location.href : 'http://localhost/';
  const url = new URL(href, base);
  url.searchParams.set(RELOAD_MARKER_PARAM, String(token));
  return url.toString();
}

/** 移除自愈参数，返回可直接交给 history.replaceState 的相对地址。 */
export function stripReloadMarkerFromHref(href: string): { url: string; changed: boolean } {
  const url = new URL(href, 'http://localhost/');
  if (!url.searchParams.has(RELOAD_MARKER_PARAM)) {
    return { url: `${url.pathname}${url.search}${url.hash}`, changed: false };
  }
  url.searchParams.delete(RELOAD_MARKER_PARAM);
  return {
    url: `${url.pathname}${url.search}${url.hash}`,
    changed: true,
  };
}

/** 启动时清理自愈参数，避免版本参数留在地址栏或分享链接里。 */
export function stripReloadMarker(): void {
  if (typeof window === 'undefined') return;
  const { url, changed } = stripReloadMarkerFromHref(window.location.href);
  if (!changed) return;
  try {
    window.history.replaceState(window.history.state, '', url);
  } catch {
    // 历史 API 不可用时保留参数不影响功能
  }
}

type Navigate = (url: string) => void;

const defaultNavigate: Navigate = (url) => {
  window.location.replace(url);
};

/**
 * 检测到 chunk 加载失败时刷新到带版本参数的新地址；成功触发返回 true。
 * 地址已带自愈参数（说明刷新过一次仍失败）、离线或处于冷却期时不刷新。
 */
export function recoverFromStaleAsset(navigate: Navigate = defaultNavigate): boolean {
  if (typeof window === 'undefined') return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;

  let current: URL;
  try {
    current = new URL(window.location.href);
  } catch {
    return false;
  }
  // 刷新过仍失败说明不是旧页面问题，继续刷新会死循环，交给错误边界手动重试
  if (current.searchParams.has(RELOAD_MARKER_PARAM)) return false;

  const now = Date.now();
  try {
    const last = Number(sessionStorage.getItem(RELOAD_GUARD_KEY) || '0');
    if (last && now - last < RELOAD_COOLDOWN_MS) return false;
    sessionStorage.setItem(RELOAD_GUARD_KEY, String(now));
  } catch {
    // 存储不可用时仍允许一次自愈，URL 参数会在下一次页面加载时拦截循环
  }

  navigate(buildReloadUrl(current.toString(), now));
  return true;
}

/** 手动重试（错误边界按钮）强制带新参数重载，不受冷却与旧标记限制。 */
export function reloadForFreshAssets(): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.setItem(RELOAD_GUARD_KEY, String(Date.now()));
  } catch {
    // 忽略存储不可写
  }
  window.location.replace(buildReloadUrl(window.location.href));
}

/**
 * 安装全局 chunk 失败自愈：覆盖 Vite 预加载事件与运行时报错/未处理拒绝。
 * 返回移除监听的函数。
 */
export function installPreloadErrorReload(navigate?: Navigate): () => void {
  // Vite 预加载/CSS 失败会派发该事件；阻止默认后错误不再抛出，由刷新接管
  const onPreloadError = (event: Event): void => {
    if (recoverFromStaleAsset(navigate)) {
      event.preventDefault();
    }
  };

  // 部分 WebView 下动态导入失败未必经过 Vite 的预加载包装，补一层文案识别兜底
  const onError = (event: ErrorEvent): void => {
    if (isChunkLoadError(event.error) || isChunkLoadError(event.message)) {
      recoverFromStaleAsset(navigate);
    }
  };
  const onUnhandledRejection = (event: PromiseRejectionEvent): void => {
    if (isChunkLoadError(event.reason)) {
      recoverFromStaleAsset(navigate);
    }
  };

  window.addEventListener('vite:preloadError', onPreloadError);
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onUnhandledRejection);
  return () => {
    window.removeEventListener('vite:preloadError', onPreloadError);
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onUnhandledRejection);
  };
}
