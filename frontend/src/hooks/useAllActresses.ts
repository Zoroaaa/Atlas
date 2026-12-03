/**
 * 全部女优：按本地库作品数倒序分页。
 */
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { javApi } from '@/services/api';
import type { ActressLibraryResult } from '@/types';
import { JAV_ACTRESSES_PAGE_SIZE } from '@/types';

export function useAllActresses(page: number, enabled = true) {
  return useQuery<ActressLibraryResult>({
    queryKey: ['javAllActresses', page],
    queryFn: async () => {
      const response = await javApi.actressesAll(page, JAV_ACTRESSES_PAGE_SIZE);
      if (!response.success || !response.data) {
        throw new Error(response.error?.message || response.message || '获取女优列表失败');
      }
      return response.data;
    },
    enabled,
    staleTime: 10 * 60_000,
    // 翻页时保留上一页数据，避免 totalPages 瞬间变 1 把页码打回第一页
    placeholderData: keepPreviousData,
    retry: 1,
  });
}
