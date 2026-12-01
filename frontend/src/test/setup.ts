import '@testing-library/jest-dom';

// jsdom 没有 matchMedia，主题 store 在导入时会读取系统主题
if (typeof window !== 'undefined' && typeof window.matchMedia !== 'function') {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
}

// jsdom 没有 ResizeObserver，TableWrapper 用它判断是否需要横向滚动提示。
// 缺少时整个管理页渲染会直接抛错，而提示条本身在测试里无意义，给个空实现即可。
if (typeof globalThis.ResizeObserver !== 'function') {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  Object.defineProperty(globalThis, 'ResizeObserver', {
    writable: true,
    value: ResizeObserverStub,
  });
}

// 测试断言基于中文文案：先写入 languageStore 的持久化语言再加载 i18n，
// 让初始语言直接落到 bundle 内的 zh-CN，避免按 navigator（通常 en-US）额外加载英文资源
localStorage.setItem('language-storage', JSON.stringify({ state: { language: 'zh-CN' }, version: 0 }));
const { i18nReady } = await import('@/i18n');
await i18nReady;
