/**
 * 收藏 / 历史请求契边界回归：共享 zod schema 是前后端唯一事实来源。
 */
import { describe, it, expect } from 'vitest';
import {
  addFavoriteSchema,
  updateSearchHistorySchema,
  batchDeleteSearchHistorySchema,
} from '@codeseek/shared/schemas';
import { VALIDATION_RULES } from '@codeseek/shared';

const F = VALIDATION_RULES.FAVORITES;

const baseFavorite = {
  title: '示例收藏',
  url: 'https://example.com/item',
};

describe('addFavoriteSchema 边界', () => {
  it('标题恰好达到上限通过，超过 1 个字符失败', () => {
    expect(addFavoriteSchema.safeParse({ ...baseFavorite, title: 'x'.repeat(F.TITLE_MAX_LENGTH) }).success).toBe(true);
    expect(addFavoriteSchema.safeParse({ ...baseFavorite, title: 'x'.repeat(F.TITLE_MAX_LENGTH + 1) }).success).toBe(false);
  });

  it('URL 必须是合法地址', () => {
    expect(addFavoriteSchema.safeParse({ ...baseFavorite, url: 'not-a-url' }).success).toBe(false);
  });

  it('可选长文本超过上限被拒绝', () => {
    expect(
      addFavoriteSchema.safeParse({ ...baseFavorite, subtitle: 'x'.repeat(F.SUBTITLE_MAX_LENGTH + 1) }).success
    ).toBe(false);
  });

  it('可选字段缺省不报错', () => {
    expect(addFavoriteSchema.safeParse(baseFavorite).success).toBe(true);
  });
});

describe('updateSearchHistorySchema 边界', () => {
  it('全字段可选，空对象通过', () => {
    expect(updateSearchHistorySchema.safeParse({}).success).toBe(true);
  });

  it('字段允许显式 null', () => {
    expect(updateSearchHistorySchema.safeParse({ title: null, keyword: null }).success).toBe(true);
  });
});

describe('batchDeleteSearchHistorySchema 边界', () => {
  it('空列表被拒绝', () => {
    expect(batchDeleteSearchHistorySchema.safeParse({ ids: [] }).success).toBe(false);
  });

  it('100 条通过，101 条被拒绝', () => {
    const ids100 = Array.from({ length: 100 }, (_, i) => `id-${i}`);
    const ids101 = Array.from({ length: 101 }, (_, i) => `id-${i}`);
    expect(batchDeleteSearchHistorySchema.safeParse({ ids: ids100 }).success).toBe(true);
    expect(batchDeleteSearchHistorySchema.safeParse({ ids: ids101 }).success).toBe(false);
  });
});
