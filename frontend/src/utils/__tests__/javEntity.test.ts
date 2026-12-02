import { describe, expect, it } from 'vitest';
import { buildEntityApiPath, buildEntityPageHref, normalizeEntityKey } from '../javEntity';

describe('javEntity 实体 URL 转换', () => {
  it('去掉类型前缀并兼容历史写法', () => {
    expect(normalizeEntityKey('director', '/director/fh')).toBe('fh');
    expect(normalizeEntityKey('director', 'director/fh')).toBe('fh');
    expect(normalizeEntityKey('director', 'director/director/fh')).toBe('fh');
    expect(normalizeEntityKey('director', '%2Fdirector%2Ffh')).toBe('fh');
    expect(normalizeEntityKey('tag', 'genre/2a')).toBe('2a');
    expect(normalizeEntityKey('studio', 'o7')).toBe('o7');
  });

  it('还原接口与关注使用的完整路径', () => {
    expect(buildEntityApiPath('director', 'fh')).toBe('/director/fh');
    expect(buildEntityApiPath('tag', '2a')).toBe('/genre/2a');
  });

  it('页面链接只输出 slug，重复前缀得到同一结果', () => {
    expect(buildEntityPageHref('director', '/director/fh', 'TAKE-D'))
      .toBe('/discover/entity/director/fh?name=TAKE-D');
    expect(buildEntityPageHref('director', 'director/director/fh'))
      .toBe('/discover/entity/director/fh');
    expect(buildEntityPageHref('director', undefined)).toBeUndefined();
  });
});
