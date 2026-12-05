import { useCallback, useMemo, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiClient } from '@/services/api';
import i18next from '@/i18n';
import type { JavRankings } from '@/types';
import { JAV_CACHE_KEY, JAV_CACHE_TTL } from '@/types';

interface CacheEntry {
  data: JavRankings;
  cachedAt: number;
}

function readCacheEntry(): CacheEntry | null {
  try {
    const raw = localStorage.getItem(JAV_CACHE_KEY);
    if (!raw) return null;
    const entry = JSON.parse(raw) as CacheEntry;
    if (Date.now() - entry.cachedAt > JAV_CACHE_TTL) {
      localStorage.removeItem(JAV_CACHE_KEY);
      return null;
    }
    if (!entry.data?.weekly || !entry.data?.monthly) return null;
    return entry;
  } catch {
    return null;
  }
}

function writeCache(data: JavRankings): void {
  try {
    const entry: CacheEntry = { data, cachedAt: Date.now() };
    localStorage.setItem(JAV_CACHE_KEY, JSON.stringify(entry));
  } catch {
    // localStorage 可能已满，忽略
  }
}

function clearCache(): void {
  try {
    localStorage.removeItem(JAV_CACHE_KEY);
  } catch {
    // ignore
  }
}

/** JAV 周榜/月榜（React Query 共享缓存 + 本地持久化兜底） */
export function useJavRankings() {
  const forceRefreshRef = useRef(false);
  const initialEntry = useMemo(() => readCacheEntry(), []);

  const query = useQuery<JavRankings>({
    queryKey: ['javRankings'],
    queryFn: async ({ signal }) => {
      const force = forceRefreshRef.current;
      forceRefreshRef.current = false;
      const resp = await apiClient.get<{ success: boolean; data: JavRankings }>(
        `/jav/rankings${force ? '?refresh=1' : ''}`,
        signal
      );
      if (!resp.success || !resp.data) {
        throw new Error(i18next.t('errors:hooks.javRankings.fetchRankingsFailed'));
      }
      writeCache(resp.data);
      return resp.data;
    },
    staleTime: JAV_CACHE_TTL,
    initialData: initialEntry?.data,
    initialDataUpdatedAt: initialEntry?.cachedAt,
    retry: 1,
  });

  const refresh = useCallback(() => {
    clearCache();
    forceRefreshRef.current = true;
    void query.refetch();
  }, [query]);

  return {
    data: query.data ?? null,
    isLoading: query.isLoading || query.isFetching,
    error: query.error instanceof Error ? query.error.message : null,
    refresh,
  };
}
