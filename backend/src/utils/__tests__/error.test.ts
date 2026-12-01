import { describe, it, expect } from 'vitest';
import { classifySearchError, sanitizeError } from '../error';

describe('classifySearchError', () => {
  it('429 / rate limit 归为限流', () => {
    expect(classifySearchError('429 Too Many Requests')).toBe('RATE_LIMITED');
    expect(classifySearchError('rate limit exceeded')).toBe('RATE_LIMITED');
  });

  it('网络、超时、拦截类失败归为源不可用', () => {
    expect(classifySearchError('SEARCH_TIMEOUT')).toBe('SOURCE_UNAVAILABLE');
    expect(classifySearchError('fetch failed')).toBe('SOURCE_UNAVAILABLE');
    expect(classifySearchError('mikan_blocked')).toBe('SOURCE_UNAVAILABLE');
  });

  it('空错误返回 null，避免凭空造出失败语义', () => {
    expect(classifySearchError(null)).toBeNull();
    expect(classifySearchError('')).toBeNull();
  });
});

describe('sanitizeError', () => {
  it('按已知模式脱敏，不泄露原始状态码与站点细节', () => {
    expect(sanitizeError('nyaa_rss_blocked: response is HTML')).toBe('数据源暂时不可用');
    expect(sanitizeError('SEARCH_TIMEOUT')).toBe('搜索超时，请稍后重试');
  });

  it('未知错误只给通用提示', () => {
    expect(sanitizeError('unexpected upstream 418')).toBe('请求失败，请稍后重试');
  });
});
