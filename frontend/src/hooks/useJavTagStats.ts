/**
 * 全部 JAV 标签：服务端按本地库作品数聚合，前端只按页取。
 */
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { javApi } from '@/services/api';
import type { JavTagListResult } from '@/types';
import { JAV_TAGS_PAGE_SIZE } from '@/types';

export function useJavTagStats(page: number, enabled = true) {
  return useQuery<JavTagListResult>({
    queryKey: ['javTagStats', page],
    queryFn: async ({ signal }) => {
      const response = await javApi.genreList(page, JAV_TAGS_PAGE_SIZE, signal);
      if (!response.success || !response.data) {
        throw new Error(response.error?.message || response.message || '获取标签列表失败');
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
