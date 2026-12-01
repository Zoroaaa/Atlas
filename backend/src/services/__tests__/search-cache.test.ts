import { describe, it, expect } from 'vitest';
import { buildSearchCacheKey, shouldReadSearchCache, type SearchCacheKeyInput } from '../search-cache';

const baseInput: SearchCacheKeyInput = {
  categoryId: 'anime_sources',
  keyword: '测试',
  page: 1,
  userScoped: false,
  userRevision: 1,
  systemRevision: 2,
  version: 3,
};

describe('buildSearchCacheKey', () => {
  it('公共搜索的键不含用户与禁用源参数', () => {
    const key = buildSearchCacheKey({ ...baseInput, userId: 'u1' });
    expect(key).not.toContain('&u=');
    expect(key).not.toContain('&ds=');
  });

  it('子模式变化会换键，与是否用户态无关', () => {
    const a = buildSearchCacheKey({ ...baseInput, subMode: 'code' });
    const b = buildSearchCacheKey({ ...baseInput, subMode: 'title' });
    expect(a).not.toBe(b);
    expect(a).toContain('&sub=code');
  });

  it('用户态搜索按用户与子模式隔离', () => {
    const a = buildSearchCacheKey({ ...baseInput, userScoped: true, userId: 'u1', subMode: 'code' });
    const b = buildSearchCacheKey({ ...baseInput, userScoped: true, userId: 'u2', subMode: 'code' });
    const c = buildSearchCacheKey({ ...baseInput, userScoped: true, userId: 'u1', subMode: 'title' });
    expect(a).not.toBe(b);
    expect(a).not.toBe(c);
    expect(a).toContain('&u=u1');
    expect(a).toContain('&sub=code');
  });

  it('禁用源集合与顺序无关，但内容变化会换键', () => {
    const a = buildSearchCacheKey({ ...baseInput, userScoped: true, userId: 'u1', disabledSources: new Set(['b', 'a']) });
    const b = buildSearchCacheKey({ ...baseInput, userScoped: true, userId: 'u1', disabledSources: new Set(['a', 'b']) });
    const c = buildSearchCacheKey({ ...baseInput, userScoped: true, userId: 'u1', disabledSources: new Set(['a']) });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it('源版本或结构版本变化会换键，避免旧缓存被复用', () => {
    const key = buildSearchCacheKey(baseInput);
    expect(buildSearchCacheKey({ ...baseInput, userRevision: 9 })).not.toBe(key);
    expect(buildSearchCacheKey({ ...baseInput, systemRevision: 9 })).not.toBe(key);
    expect(buildSearchCacheKey({ ...baseInput, version: 4 })).not.toBe(key);
  });
});

describe('shouldReadSearchCache', () => {
  it('普通请求读取缓存', () => {
    expect(shouldReadSearchCache(undefined)).toBe(true);
    expect(shouldReadSearchCache(false)).toBe(true);
  });

  it('refresh=true 跳过读取，但仍以同一键写回', () => {
    expect(shouldReadSearchCache(true)).toBe(false);
    // 键里没有 refresh 标记，保证刷新结果覆盖旧缓存而不是写入另一个键
    expect(buildSearchCacheKey(baseInput)).not.toContain('refresh');
    expect(buildSearchCacheKey(baseInput)).not.toContain('&r=1');
  });
});
