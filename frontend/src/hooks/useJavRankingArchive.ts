/**
 * 历史终榜：期次列表与某期完整条目。
 *
 * 终榜快照生成后不再变化，条目缓存不失效；期次列表 5 分钟内复用。
 */
import { useQuery } from '@tanstack/react-query';
import { javApi } from '@/services/api';
import type {
  JavRankingArchiveCycle,
  JavRankingArchiveEntries,
  JavRankingPeriod,
  JavRankingSection,
} from '@/types';

export function useJavRankingArchive(
  period: JavRankingPeriod,
  section: JavRankingSection,
  enabled: boolean
) {
  return useQuery<JavRankingArchiveCycle[]>({
    queryKey: ['javRankingArchive', period, section],
    queryFn: async () => {
      const response = await javApi.rankingArchive({ listType: period, section });
      if (!response.success || !response.data) {
        throw new Error(response.error?.message || response.message || '获取历史榜单失败');
      }
      return response.data.items;
    },
    enabled,
    staleTime: 5 * 60_000,
    retry: 1,
  });
}

export function useJavRankingArchiveEntries(snapshotKey: string | null) {
  return useQuery<JavRankingArchiveEntries>({
    queryKey: ['javRankingArchiveEntries', snapshotKey ?? ''],
    queryFn: async () => {
      const response = await javApi.rankingArchiveEntries(snapshotKey as string);
      if (!response.success || !response.data) {
        throw new Error(response.error?.message || response.message || '获取历史榜单失败');
      }
      return response.data;
    },
    enabled: Boolean(snapshotKey),
    staleTime: Infinity,
    gcTime: 30 * 60_000,
    retry: 1,
  });
}
