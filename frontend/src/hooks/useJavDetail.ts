/**
 * 单个 JAV 番号详情的请求状态机：idle / loading / success / error / not_found。
 *
 * 约束：请求序号只接受最后一次响应；同番号成功态默认去重，失败后由 retry 重新发起。
 */
import { useState, useCallback, useRef } from 'react';
import { isJavCodeLike, normalizeJavCode } from '@codeseek/shared/utils';
import { apiClient, ApiError } from '@/services/api';
import type { JavDetail } from '@/types';

type Status = 'idle' | 'loading' | 'success' | 'error' | 'not_found';

/** 番号详情请求：去重、丢弃过期响应，并把 NOT_FOUND 与普通失败区分开 */
export function useJavDetail() {
  const [detail, setDetail] = useState<JavDetail | null>(null);
  const [status, setStatus] = useState<Status>('idle');
  const [lastCode, setLastCode] = useState<string>('');
  const lastCodeRef = useRef<string>('');
  const statusRef = useRef<Status>('idle');
  // 请求序号：只接受最后一次请求的响应，避免旧响应覆盖新番号状态
  const requestIdRef = useRef(0);

  const fetch = useCallback(async (code: string) => {
    const normalized = normalizeJavCode(code);
    if (!normalized || !isJavCodeLike(normalized)) return;
    // 同番号已成功则跳过；失败/未找到态仍允许 retry 重新请求
    if (normalized === lastCodeRef.current && statusRef.current === 'success') return;

    const requestId = ++requestIdRef.current;
    statusRef.current = 'loading';
    lastCodeRef.current = normalized;
    setStatus('loading');
    setLastCode(normalized);
    setDetail(null);
    try {
      const res = await apiClient.get(`/jav/detail?code=${encodeURIComponent(normalized)}`) as {
        success: boolean;
        data?: JavDetail;
      };
      if (requestId !== requestIdRef.current) return;
      if (res.success && res.data) {
        statusRef.current = 'success';
        setDetail(res.data);
        setStatus('success');
      } else {
        statusRef.current = 'error';
        setStatus('error');
      }
    } catch (error) {
      if (requestId !== requestIdRef.current) return;
      // client 对非 2xx 会抛 ApiError，错误码在 data.error.code 上
      const code = error instanceof ApiError ? error.code : undefined;
      const nextStatus: Status = code === 'NOT_FOUND' ? 'not_found' : 'error';
      statusRef.current = nextStatus;
      setStatus(nextStatus);
    }
  }, []);

  /** 重试上次请求的番号详情（失败态专用；成功态由 fetch 内部去重拦截） */
  const retry = useCallback(() => {
    if (lastCodeRef.current) void fetch(lastCodeRef.current);
  }, [fetch]);

  const reset = useCallback(() => {
    statusRef.current = 'idle';
    lastCodeRef.current = '';
    setDetail(null);
    setStatus('idle');
    setLastCode('');
  }, []);

  return { detail, status, lastCode, fetch, retry, reset };
}
