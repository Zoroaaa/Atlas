/**
 * 部署后旧页面引用旧 chunk 时的自愈刷新。
 *
 * 约束：服务端对已不存在的 /assets/*.js 会按 SPA 回退返回 index.html，
 * 浏览器按脚本解析报 Unexpected token '<'；短时间只刷新一次避免死循环。
 */

const RELOAD_GUARD_KEY = 'atlas:preload-reload-at';
const RELOAD_COOLDOWN_MS = 15_000;

/** 监听 Vite 动态导入预加载失败事件，首次触发时刷新页面拿新入口；返回移除监听的函数。 */
export function installPreloadErrorReload(
  reload: () => void = () => window.location.reload()
): () => void {
  const handler = (event: Event): void => {
    let allowed = false;
    try {
      const last = Number(sessionStorage.getItem(RELOAD_GUARD_KEY) || '0');
      if (Date.now() - last >= RELOAD_COOLDOWN_MS) {
        sessionStorage.setItem(RELOAD_GUARD_KEY, String(Date.now()));
        allowed = true;
      }
    } catch {
      allowed = false;
    }
    // 冷却期内不再刷新也不吞掉错误，交给 ErrorBoundary 展示并提供手动重试
    if (!allowed) return;
    event.preventDefault();
    reload();
  };
  window.addEventListener('vite:preloadError', handler);
  return () => window.removeEventListener('vite:preloadError', handler);
}
