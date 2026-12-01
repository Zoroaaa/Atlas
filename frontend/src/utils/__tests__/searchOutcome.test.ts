import { describe, it, expect } from 'vitest';
import {
  summarizeSearchOutcome,
  chooseFailureNotice,
  collectSourceErrors,
  type SearchErrorKind,
} from '../searchOutcome';

describe('summarizeSearchOutcome', () => {
  it('部分源失败且有结果时标记为部分成功，不选全失败提示', () => {
    const outcome = summarizeSearchOutcome(
      { anime: '超时', movie: null, manga: '限流' },
      { anime: 'SOURCE_UNAVAILABLE', manga: 'RATE_LIMITED' } as Record<string, SearchErrorKind>,
      true,
    );
    expect(outcome.failedSourceCount).toBe(2);
    expect(outcome.partial).toBe(true);
    expect(outcome.allFailed).toBe(false);
    expect(chooseFailureNotice(outcome)).toBeNull();
  });

  it('全部源不可用且无结果时提示源故障，而不是无结果', () => {
    const outcome = summarizeSearchOutcome(
      { anime: '超时', movie: '失败' },
      { anime: 'SOURCE_UNAVAILABLE', movie: 'SOURCE_UNAVAILABLE' } as Record<string, SearchErrorKind>,
      false,
    );
    expect(outcome.allFailed).toBe(true);
    expect(outcome.unavailableSourceCount).toBe(2);
    expect(chooseFailureNotice(outcome)).toBe('sourceUnavailable');
  });

  it('全部源限流时优先提示限流', () => {
    const outcome = summarizeSearchOutcome(
      { anime: '429', movie: '429' },
      { anime: 'RATE_LIMITED', movie: 'RATE_LIMITED' } as Record<string, SearchErrorKind>,
      false,
    );
    expect(chooseFailureNotice(outcome)).toBe('rateLimited');
  });

  it('只有 NOT_FOUND 时才提示无结果', () => {
    const outcome = summarizeSearchOutcome(
      { anime: '未找到' },
      { anime: 'NOT_FOUND' } as Record<string, SearchErrorKind>,
      false,
    );
    expect(chooseFailureNotice(outcome)).toBe('notFound');
  });

  it('没有错误且没有结果时不产生失败提示', () => {
    const outcome = summarizeSearchOutcome({}, undefined, false);
    expect(outcome.failedSourceCount).toBe(0);
    expect(chooseFailureNotice(outcome)).toBeNull();
  });

  it('缺失 errorKinds 的错误按源不可用处理', () => {
    const outcome = summarizeSearchOutcome({ anime: '未知错误' }, undefined, false);
    expect(outcome.unavailableSourceCount).toBe(1);
    expect(chooseFailureNotice(outcome)).toBe('sourceUnavailable');
  });
});

describe('collectSourceErrors', () => {
  it('优先读取通用 errors 字段', () => {
    expect(collectSourceErrors({ errors: { anime: 'x', movie: null } })).toEqual({ anime: 'x', movie: null });
  });

  it('影视响应从 tmdbError/tpbError/eztvError 汇总', () => {
    expect(collectSourceErrors({ tmdbError: 'a', tpbError: null, eztvError: 'b' })).toEqual({ tmdb: 'a', eztv: 'b' });
  });

  it('无错误字段时返回空对象', () => {
    expect(collectSourceErrors({ total: 0 })).toEqual({});
    expect(collectSourceErrors(null)).toEqual({});
  });
});
