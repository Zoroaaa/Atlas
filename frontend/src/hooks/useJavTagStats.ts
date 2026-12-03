/**
 * 全部 JAV 标签：服务端按本地库作品数聚合，前端只按页取。
 */
import { useQuery } from '@tanstack/react-query';
import { javApi } from '@/services/api';
import type { JavTagListResult } from '@/types';
import { JAV_TAGS_PAGE_SIZE } from '@/types';

export function useJavTagStats(page: number, enabled = true) {
  return useQuery<JavTagListResult>({
    queryKey: ['javTagStats', page],
    queryFn: async () => {
      const response = await javApi.genreList(page, JAV_TAGS_PAGE_SIZE);
      if (!response.success || !response.data) {
        throw new Error(response.error?.message || response.message || '获取标签列表失败');
      }
      return response.data;
    },
    enabled,
    staleTime: 10 * 60_000,
    retry: 1,
  });
}
