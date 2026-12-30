import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { ConfigProvider } from '@/contexts';
import { installGlobalErrorListeners } from '@/components/ErrorBoundary';
import { installPreloadErrorReload, stripReloadMarker } from '@/utils/preloadReload';
import { i18nReady } from '@/i18n';
import '@fontsource-variable/plus-jakarta-sans';
import '@fontsource-variable/sora';
import './index.css';

// 自愈跳转携带的一次性版本参数只用于绕过缓存，启动即清理，避免污染路由与分享链接
stripReloadMarker();
// 安装全局错误监听（window.onerror + unhandledrejection）
// ErrorBoundary 组件内部已捕获渲染阶段错误，这里捕获运行时未捕获错误
installGlobalErrorListeners();
// 新版本部署后旧 chunk 找不到会回退成 HTML，捕获加载失败后带缓存破坏参数刷新
installPreloadErrorReload();

// 非默认语言的语言包是动态加载的，必须等初始语言资源就绪再挂载，
// 否则首帧会显示回退语言并在加载完成后跳变
void i18nReady.then(() => {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <ConfigProvider>
        <App />
      </ConfigProvider>
    </React.StrictMode>
  );
});

// Service Worker 注册与更新提示已移至 useServiceWorkerUpdate（components/pwa/PwaPrompts），
// 新版本进入 waiting 后由用户在界面确认，再 skipWaiting + 刷新。
