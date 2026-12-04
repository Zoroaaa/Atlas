/**
 * 站内代理会话 API：用 Bearer token 换取 /proxy 可用的 HttpOnly Cookie。
 *
 * 约束：顶层导航无法携带 Authorization，必须在打开代理链接前签发 Cookie；
 * 未登录时返回 401，由调用方提示先登录。
 */
import { getApiBaseUrl } from '@/constants';
import { useAuthStore } from '@/stores/authStore';

const PROXY_SESSION_PATH = '/proxy/session';

export interface ProxySessionResult {
  success: boolean;
  status: number;
  /** status=401 时标记为登录缺失，调用方据此给出「请先登录」提示 */
  loginRequired?: boolean;
  error?: string;
}

/** 签发/续期代理 Cookie；超时或网络错误都按失败返回。 */
export async function ensureProxySession(timeoutMs = 10_000): Promise<ProxySessionResult> {
  const token = useAuthStore.getState().token;
  if (!token) return { success: false, status: 401, loginRequired: true };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${getApiBaseUrl()}${PROXY_SESSION_PATH}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      credentials: 'same-origin',
      cache: 'no-cache',
      signal: controller.signal,
    });
    return {
      success: response.ok,
      status: response.status,
      loginRequired: response.status === 401,
    };
  } catch (error) {
    return {
      success: false,
      status: 0,
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  } finally {
    clearTimeout(timer);
  }
}

/** 清除代理 Cookie；失败不阻断调用方的退出/关闭流程。 */
export async function clearProxySession(): Promise<void> {
  try {
    await fetch(`${getApiBaseUrl()}${PROXY_SESSION_PATH}`, {
      method: 'DELETE',
      credentials: 'same-origin',
      cache: 'no-store',
    });
  } catch {
    // Cookie 会在有效期后自动过期，清理失败不视为致命错误
  }
}
