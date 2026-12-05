/**
 * 统一 HTTP 客户端：注入鉴权头、401 静默刷新、限流与 5xx 重试，失败统一包装为 ApiError。
 *
 * 约束：并发 401 共享一次刷新；仅幂等 GET 重试；匿名请求不触发刷新与登出。
 */

import { getApiBaseUrl, API_CONFIG } from '@/constants';
import { useAuthStore } from '@/stores/authStore';
import i18next from '@/i18n';

const BASE_URL = getApiBaseUrl();

// 登录/注册/刷新等接口本身返回 401 时不再尝试刷新，避免循环
const SKIP_REFRESH_ENDPOINTS = [
  '/auth/login',
  '/auth/register',
  '/auth/refresh',
  '/auth/send-registration-code',
  '/auth/forgot-password',
  '/auth/reset-password',
  '/auth/verify-code',
  '/auth/oauth/exchange',
];

const shouldRefresh = (endpoint: string): boolean =>
  !SKIP_REFRESH_ENDPOINTS.some((path) => endpoint.startsWith(path));

// 并发 401 共享同一个刷新请求，避免重复轮换 token
let refreshPromise: Promise<string | null> | null = null;

/**
 * 在途 API 请求计数。
 * 用于 PWA 更新提示：用户确认更新时若仍有请求在执行，
 * 先把新 SW 的接管与页面刷新推迟到请求结束，避免打断后端操作。
 */
let inflightRequests = 0;

/** 当前在途请求数；PWA 更新前用它判断是否可以立即接管新版本。 */
export const getInflightRequestCount = (): number => inflightRequests;

/** 等待在途请求清零；超过 maxWaitMs 仍未结束则放行，避免无限等待 */
export const waitForInflightRequests = (maxWaitMs = 60_000, pollMs = 250): Promise<void> =>
  new Promise((resolve) => {
    if (inflightRequests === 0) {
      resolve();
      return;
    }
    const startedAt = Date.now();
    const timer = setInterval(() => {
      if (inflightRequests === 0 || Date.now() - startedAt >= maxWaitMs) {
        clearInterval(timer);
        resolve();
      }
    }, pollMs);
  });

async function refreshAccessToken(baseUrl: string): Promise<string | null> {
  if (!refreshPromise) {
    refreshPromise = (async () => {
      const token = useAuthStore.getState().token;
      if (!token) return null;

      try {
        const response = await fetch(`${baseUrl}/auth/refresh`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          credentials: 'omit',
        });
        if (!response.ok) return null;

        const payload = await response.json().catch(() => null);
        const nextToken = payload?.data?.token || payload?.token;
        if (typeof nextToken !== 'string' || !nextToken) return null;

        // 刷新期间用户可能已登出/切换账号，丢弃过期结果
        if (useAuthStore.getState().token !== token) return null;

        useAuthStore.getState().setToken(nextToken);
        return nextToken;
      } catch {
        return null;
      }
    })().finally(() => {
      refreshPromise = null;
    });
  }
  return refreshPromise;
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  headers?: Record<string, string>;
  body?: unknown;
  signal?: AbortSignal;
  timeout?: number;
}

/** 带鉴权与重试的 HTTP 客户端；baseUrl 在构造时固化，运行时不再变更。 */
export class ApiClient {
  private baseUrl: string;
  private maxRetries = API_CONFIG.MAX_RETRIES;
  private retryDelay = API_CONFIG.RETRY_DELAY;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  getToken(): string | null {
    return useAuthStore.getState().token || null;
  }

  private getHeaders(customHeaders?: Record<string, string>): HeadersInit {
    const headers: HeadersInit = {
      'Content-Type': 'application/json',
      ...customHeaders,
    };

    const token = this.getToken();
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    return headers;
  }

  private delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  async request<T>(endpoint: string, options: RequestOptions = {}): Promise<T> {
    inflightRequests += 1;
    try {
      return await this.executeRequest<T>(endpoint, options);
    } finally {
      inflightRequests = Math.max(0, inflightRequests - 1);
    }
  }

  private async executeRequest<T>(endpoint: string, options: RequestOptions = {}): Promise<T> {
    const { method = 'GET', headers: customHeaders, body, signal, timeout } = options;

    const url = `${this.baseUrl}${endpoint}`;

    const config: RequestInit = {
      method,
      headers: this.getHeaders(customHeaders),
      signal,
      credentials: 'omit',
    };

    if (body && method !== 'GET') {
      config.body = JSON.stringify(body);
    }

    let lastError: Error | null = null;
    let didRefresh = false;
    for (let attempt = 0; attempt < this.maxRetries; attempt++) {
      let timeoutTriggered = false;
      try {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          throw new Error(i18next.t('errors:offline'));
        }

        if (signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }

        // 组合调用方 signal 与内部 timeout，避免 timeout 覆盖外部取消信号
        const timeoutController = timeout ? new AbortController() : null;
        const timeoutTimer = timeoutController && timeout
          ? setTimeout(() => {
              timeoutTriggered = true;
              timeoutController.abort();
            }, timeout)
          : null;

        let requestSignal: AbortSignal | undefined = signal;
        let cleanupAbortListener: (() => void) | undefined;
        if (timeoutController) {
          if (signal) {
            const onCallerAbort = () => timeoutController.abort();
            signal.addEventListener('abort', onCallerAbort, { once: true });
            cleanupAbortListener = () => signal.removeEventListener('abort', onCallerAbort);
          }
          requestSignal = timeoutController.signal;
        }

        let response: Response;
        try {
          // 刷新后重试时重新读取最新 token
          config.headers = this.getHeaders(customHeaders);
          response = await fetch(url, { ...config, signal: requestSignal });
        } finally {
          if (timeoutTimer) clearTimeout(timeoutTimer);
          cleanupAbortListener?.();
        }

        if (response.ok) {
          const contentType = response.headers.get('content-type');
          if (contentType && contentType.includes('application/json')) {
            return response.json();
          }
          return response.text() as unknown as T;
        }

        if (response.status === 401) {
          const errorData = await response.json().catch(() => ({}));
          const message = errorData?.message || errorData?.error?.message;
          const code = errorData?.error?.code || errorData?.code;

          // 持有 token 时先尝试静默刷新一次，刷新失败才登出
          // 匿名请求（如分析埋点）不触发刷新/登出
          if (this.getToken() && !didRefresh && shouldRefresh(endpoint)) {
            didRefresh = true;
            const nextToken = await refreshAccessToken(this.baseUrl);
            if (nextToken) {
              continue;
            }
          }

          if (this.getToken()) {
            useAuthStore.getState().logout();
          }
          throw new ApiError(message || i18next.t('errors:authFailed'), 401, errorData, code || 'AUTH_FAILED');
        }

        if (response.status === 403) {
          const errorData = await response.json().catch(() => ({}));
          const message = errorData?.message || errorData?.error?.message;
          const code = errorData?.error?.code || errorData?.code;
          throw new ApiError(
            message || i18next.t('errors:permissionDenied'),
            403,
            errorData,
            code || 'PERMISSION_DENIED'
          );
        }

        if (response.status === 429) {
          // 仅对幂等 GET 重试 429，避免非幂等写操作重复提交；同时兼容数字秒与 HTTP-date
          if (method === 'GET' && attempt < this.maxRetries - 1) {
            const retryAfter = response.headers.get('Retry-After');
            let waitTime = 2000;
            if (retryAfter) {
              const seconds = Number(retryAfter);
              if (Number.isFinite(seconds) && seconds >= 0) {
                waitTime = Math.min(seconds * 1000, 10_000);
              } else {
                const dateMs = Date.parse(retryAfter);
                if (Number.isFinite(dateMs)) {
                  waitTime = Math.min(Math.max(0, dateMs - Date.now()), 10_000);
                }
              }
            }
            await this.delay(waitTime);
            continue;
          }
          const errorData = await response.json().catch(() => ({}));
          const code = errorData?.error?.code || errorData?.code || 'RATE_LIMITED';
          throw new ApiError(
            errorData?.message || errorData?.error?.message || i18next.t('errors:rateLimited'),
            429,
            errorData,
            code
          );
        }

        // 仅对幂等的 GET 请求做 5xx 重试，避免重复写入
        if (method === 'GET' && response.status >= 500 && attempt < this.maxRetries - 1) {
          await this.delay(this.retryDelay * (attempt + 1));
          continue;
        }

        const errorData = await response.json().catch(() => ({}));
        // 后端 onError 会回传 errorId；拼进用户可见文案，方便反馈时直接复制编号
        const errorId: string | undefined = errorData?.error?.errorId;
        // 后端返回的 message 原样透传给用户（不翻译）；5xx 缺文案时用中文兜底
        const fallbackMessage = response.status >= 500
          ? i18next.t('errors:serverError')
          : i18next.t('errors:requestFailed');
        const baseMessage = errorData.message || errorData.error?.message || fallbackMessage;
        const errorMessage = errorId
          ? `${baseMessage}（${i18next.t('errors:errorIdLabel')}: ${errorId}）`
          : baseMessage;
        // 业务 code 必须透传：调用方要靠它把错误定位到具体字段（如 USERNAME_TAKEN → 用户名输入框）
        throw new ApiError(errorMessage, response.status, errorData, errorData?.error?.code || errorData?.code, errorId);

      } catch (error) {
        lastError = error as Error;

        if ((error as Error).name === 'AbortError') {
          // 调用方主动取消（如组件卸载/切换）原样抛出；否则在配置了 timeout 时按超时处理
          if (!signal?.aborted && (timeoutTriggered || timeout)) {
            throw new ApiError(i18next.t('errors:timeout'), 408, { timeout: true });
          }
          throw error;
        }

        if (method === 'GET' &&
            ((error as Error).name === 'TypeError' || (error as Error).message?.includes('fetch')) &&
            attempt < this.maxRetries - 1) {
          await this.delay(this.retryDelay * (attempt + 1));
          continue;
        }
        break;
      }
    }

    throw lastError || new Error(i18next.t('errors:requestFailed'));
  }

  async get<T>(endpoint: string, signal?: AbortSignal): Promise<T> {
    return this.request<T>(endpoint, { method: 'GET', signal });
  }

  async post<T>(endpoint: string, body: unknown, signal?: AbortSignal): Promise<T> {
    return this.request<T>(endpoint, { method: 'POST', body, signal });
  }

  async put<T>(endpoint: string, body: unknown, signal?: AbortSignal): Promise<T> {
    return this.request<T>(endpoint, { method: 'PUT', body, signal });
  }

  async patch<T>(endpoint: string, body: unknown, signal?: AbortSignal): Promise<T> {
    return this.request<T>(endpoint, { method: 'PATCH', body, signal });
  }

  async delete<T>(endpoint: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    return this.request<T>(endpoint, { method: 'DELETE', body, signal });
  }
}

/** 统一错误类型：status 用于分支判断，data 保留后端原始响应，code 用于区分业务错误。 */
export class ApiError extends Error {
  status: number;
  data: unknown;
  code?: string;
  /** 后端错误编号，用于用户反馈与日志对照 */
  errorId?: string;

  constructor(message: string, status: number, data?: unknown, code?: string, errorId?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
    this.code = code;
    this.errorId = errorId;
  }
}

/** 全局单例：所有 services/api 共用，保证刷新锁与在途计数只有一份。 */
export const apiClient = new ApiClient(BASE_URL);
