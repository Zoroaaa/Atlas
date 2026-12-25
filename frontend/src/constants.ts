/**
 * CodeSeek 前端常量 — Layer 2: 代码固定值
 *
 * 职责边界：
 *   Layer 1 wrangler.toml  → 部署级（后端管理，前端无感知）
 *   Layer 2 constants.ts   → 本文件：纯 UI/架构固定值，改了需要改代码
 *   Layer 3 DB → API      → 通过 ConfigContext 下发的运行期业务配置
 *
 * 判断标准：
 *   放这里  → 改了需要改代码（UI尺寸、动画时长、API地址、正则格式）
 *   放 ConfigContext → 从后端 /api/system/public-config 拉取的业务参数
 */

/* ==================== API 配置 ==================== */

/** API 基础地址 — 同源相对路径（Worker 同时托管前端与 /api），不再与部署域名绑定 */
export const API_BASE_URL = '/api';

/** 获取 API 基础地址（同源，恒为 /api） */
export function getApiBaseUrl(): string {
  return API_BASE_URL;
}

/** 获取后端基础地址（不含 /api）—— 同源部署下为空串，拼接后得到相对路径 */
export function getBackendBaseUrl(): string {
  return '';
}

/** API 请求行为配置 — 纯客户端重试策略 */
export const API_CONFIG = {
  MAX_RETRIES: 2,
  RETRY_DELAY: 1000,
  DEFAULT_TIMEOUT: 15000,
} as const;

/* ==================== UI 配置 ==================== */

/** Toast 通知 — UI 行为，不是业务规则 */
export const TOAST_CONFIG = {
  MAX_TOASTS: 5,
  DEFAULT_DURATION: 5000,
} as const;

/** 侧边栏尺寸 — 纯布局常量 */
export const SIDEBAR_CONFIG = {
  DEFAULT_WIDTH: 280,
  COLLAPSED_WIDTH: 72,
  MOBILE_WIDTH: 288,
} as const;

/* ==================== 代理配置 ==================== */

/**
 * 站内代理地址 — 生产默认走独立子域，隔离被代理页面与主站 localStorage；
 * 自托管构建可通过 VITE_PROXY_SERVER 覆盖（如同一域 /proxy）；
 * 本地开发走同源 /proxy（Vite 转发到 wrangler），仅用于调试。
 */
export const PROXY_CONFIG = {
  PROXY_SERVER: import.meta.env.DEV
    ? '/proxy'
    : (import.meta.env.VITE_PROXY_SERVER || 'https://proxy.atlas.wort.uk/proxy'),
  DEFAULT_ENABLED: true,
  VERSION: '2.2.0',
  BACKEND_VERSION: '2.0.0',
} as const;

export const PROXY_TIMEOUTS = {
  HEALTH_CHECK: 10000,
} as const;

/* ==================== 格式校验（纯正则，不是业务数字）==================== */

/**
 * 表单格式正则 — 代码逻辑依赖，不可热改
 * 注意：这些正则必须与后端 constants.ts 中的定义保持一致
 */
export const VALIDATION_REGEX = {
  USERNAME: /^[a-zA-Z0-9_]+$/,
  EMAIL: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
} as const;

// ==================================================================
// 共享验证规则 - 从 shared/ 单源导入，消除前后端重复维护
// ==================================================================
export { VALIDATION_RULES } from '@codeseek/shared';

/** 验证码固定位数（格式规则，非业务参数）*/
export const VERIFICATION_CODE_LENGTH = 6;

/** 本地搜索历史最大条数（前端 localStorage 限制，非后端 DB 限制）*/
export const MAX_LOCAL_SEARCH_HISTORY = 100;

/* ==================== 应用信息 ==================== */

/** 构建时版本号，来自打包配置 */
export const APP_VERSION = '1.10.0' as const;
