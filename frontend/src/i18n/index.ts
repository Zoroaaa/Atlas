/**
 * i18next 初始化入口
 *
 * 资源：默认语言 zh-CN 随主包同步打包；zh-TW / en 通过 import() 按需加载并缓存，
 *       避免三语全量（约 700KB JSON）进入首屏。
 * 检测：localStorage 中 languageStore 的持久化值优先，其次浏览器 navigator。
 * 就绪：i18nReady 在初始语言资源加载完成后 resolve；入口先 await 再挂载 React，
 *       否则非默认语言会先以回退语言渲染再跳变。
 */
import i18next, { type BackendModule, type ResourceKey } from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import zhCN from './locales/zh-CN.json';
import {
  FALLBACK_LANGUAGE,
  LANGUAGE_STORAGE_KEY,
  isSupportedLanguage,
  mapBrowserLanguage,
  type Language,
} from './config';

// 语言 JSON 的顶层键即命名空间；全部列入 ns，changeLanguage 才会把目标语言整包加载完再 resolve
const NAMESPACES = Object.keys(zhCN);

const LOCALE_LOADERS: Record<Language, () => Promise<Record<string, unknown>>> = {
  'zh-CN': () => Promise.resolve(zhCN as Record<string, unknown>),
  'zh-TW': () => import('./locales/zh-TW.json').then((mod) => mod.default as Record<string, unknown>),
  'en': () => import('./locales/en.json').then((mod) => mod.default as Record<string, unknown>),
};

// 一次语言切换会按命名空间并发读取多次，缓存 promise 保证同一份 JSON 只加载解析一次
const localeCache = new Map<Language, Promise<Record<string, unknown>>>();

/** 加载并缓存某语言的整包资源（顶层键即命名空间） */
const loadLocale = (language: Language): Promise<Record<string, unknown>> => {
  const cached = localeCache.get(language);
  if (cached) return cached;
  const pending = LOCALE_LOADERS[language]();
  localeCache.set(language, pending);
  return pending;
};

const lazyLocaleBackend: BackendModule = {
  type: 'backend',
  init() {},
  read(language: string, namespace: string, callback) {
    if (!isSupportedLanguage(language)) {
      callback(new Error(`不支持的界面语言：${language}`), false);
      return;
    }
    loadLocale(language)
      .then((bundle) => callback(null, (bundle[namespace] ?? false) as ResourceKey | false))
      .catch((error: unknown) => callback(error as Error, false));
  },
};

/**
 * 读取 languageStore 写入 localStorage 的语言。
 * zustand persist 的格式是 { state: { language }, version }，这里只取语言字段；
 * 读不到或格式异常时返回 null，交给 navigator 兜底。
 */
const readPersistedLanguage = (): Language | null => {
  try {
    const raw = localStorage.getItem(LANGUAGE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { state?: { language?: unknown } };
    return isSupportedLanguage(parsed?.state?.language) ? parsed.state.language : null;
  } catch {
    return null;
  }
};

// detector 默认只认识内置的 localStorage 探测；languageStore 的持久化值是 zustand JSON，
// 需要自定义 lookup 才能让刷新后的首帧直接用用户选择的语言
const persistedLanguageDetector = new LanguageDetector();
persistedLanguageDetector.addDetector({
  name: 'persistedLanguage',
  lookup: () => readPersistedLanguage() ?? undefined,
});

export const i18nReady = i18next
  .use(initReactI18next)
  .use(persistedLanguageDetector)
  .use(lazyLocaleBackend)
  .init({
    resources: { 'zh-CN': { ...zhCN } },
    fallbackLng: FALLBACK_LANGUAGE,
    supportedLngs: ['zh-CN', 'zh-TW', 'en'],
    // 与默认值保持一致：不带命名空间前缀的 key 仍不在任何资源里，行为不变
    defaultNS: 'translation',
    ns: NAMESPACES,
    // 部分语言随包、部分由 backend 加载
    partialBundledLanguages: true,
    interpolation: {
      // React 已转义，关闭 i18next 自带转义避免双重
      escapeValue: false,
    },
    detection: {
      order: ['persistedLanguage', 'navigator'],
      // 持久化由 languageStore 统一负责，detector 不反向写 localStorage，避免双写冲突
      caches: [],
      // 中文按简/繁映射，其它语言（如 ja）统一为英语，
      // 否则不支持的语言会落到 fallbackLng（中文）
      convertDetectedLanguage: (lng: string) => mapBrowserLanguage(lng),
    },
    returnNull: false,
  });

export default i18next;
