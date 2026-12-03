/**
 * 女优详情展开：第 1 页带资料，后续页只取作品。
 *
 * 服务端会缓存 6 小时并把新作品异步写入本地库，前端不再重复做持久缓存。
 */
import { useQuery } from '@tanstack/react-query';
import { javApi } from '@/services/api';
import type { ActressDetailResult } from '@/types';

export function useActressDetail(name: string | null, page: number) {
  return useQuery<ActressDetailResult>({
    queryKey: ['javActressDetail', name ?? '', page],
    queryFn: async () => {
      const response = await javApi.actressDetail(name as string, page);
      if (!response.success || !response.data) {
        throw new Error(response.error?.message || response.message || '获取女优作品失败');
      }
      return response.data;
    },
    enabled: Boolean(name),
    staleTime: 5 * 60_000,
    retry: 1,
  });
}
