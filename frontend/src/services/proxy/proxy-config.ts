/**
 * 代理配置与底层工具：代理地址、状态常量、URL 改写与健康检查请求。
 *
 * 约束：只改写合法绝对 URL；代理地址不参与编码，拼接后原样发起请求。
 */

import { PROXY_CONFIG, PROXY_TIMEOUTS } from '@/constants';
import { ensureProxySession } from '@/services/api/proxy';
import i18next from '@/i18n';

export type ProxyStatus = 'disabled' | 'enabled' | 'error' | 'checking';

export interface ProxyStatusInfo {
  enabled: boolean;
  status: ProxyStatus;
  server: string;
  lastHealthCheck: number | null;
  isHealthy: boolean | null;
  version: string;
}

export const proxyConfig = {
  proxyServer: PROXY_CONFIG.PROXY_SERVER,
  defaultEnabled: PROXY_CONFIG.DEFAULT_ENABLED,
  version: PROXY_CONFIG.VERSION,
  backendVersion: PROXY_CONFIG.BACKEND_VERSION,

  timeouts: {
    healthCheck: PROXY_TIMEOUTS.HEALTH_CHECK,
  },

  storageKeys: {
    proxyEnabled: 'codeseek_proxy_enabled',
  },

  status: {
    DISABLED: 'disabled',
    ENABLED: 'enabled',
    ERROR: 'error',
    CHECKING: 'checking',
  } as const,
};

/** 把绝对 http(s) URL 改写成代理 URL；非法、非 http(s) 或空输入原样返回，避免产生坏链接。 */
export function convertToProxyUrl(originalUrl: string, proxyServer?: string): string {
  const server = proxyServer || proxyConfig.proxyServer;
  if (!originalUrl || typeof originalUrl !== 'string') {
    return originalUrl;
  }

  try {
    const parsed = new URL(originalUrl);
    // magnet、blob 等协议无法也不应经过网页代理，原样保留
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return originalUrl;
    }
    return `${server}/${originalUrl}`;
  } catch {
    return originalUrl;
  }
}

/** 从代理 URL 还原原始地址；不以代理前缀开头时视为原始地址直接返回。 */
export function getOriginalUrl(proxyUrl: string, proxyServer?: string): string {
  if (!proxyUrl || typeof proxyUrl !== 'string') {
    return proxyUrl;
  }

  const server = proxyServer || proxyConfig.proxyServer;

  try {
    const proxyPrefix = `${server}/`;
    if (!proxyUrl.startsWith(proxyPrefix)) {
      return proxyUrl;
    }
    return proxyUrl.substring(proxyPrefix.length);
  } catch {
    return proxyUrl;
  }
}

/** 换取代理 Cookie；同一请求同时完成可用性检查，避免单独维护代理健康接口。 */
export async function testProxyConnectivity(): Promise<{
  success: boolean;
  responseTime?: number;
  error?: string;
}> {
  const startTime = performance.now();
  const result = await ensureProxySession(proxyConfig.timeouts.healthCheck);

  if (result.success) {
    return {
      success: true,
      responseTime: Math.round(performance.now() - startTime),
    };
  }

  if (result.loginRequired) {
    return { success: false, error: i18next.t('errors:proxy.loginRequired') };
  }

  return {
    success: false,
    error: result.error || `HTTP ${result.status}`,
  };
}
