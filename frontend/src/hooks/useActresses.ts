import { useCallback, useMemo, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiClient } from '@/services/api';
import i18next from '@/i18n';
import type { HotActressRanking } from '@/types/jav';
import { ACTRESSES_CACHE_KEY, ACTRESSES_CACHE_TTL } from '@/types/jav';

interface CacheEntry {
  data: HotActressRanking;
  cachedAt: number;
}

function readCacheEntry(): CacheEntry | null {
  try {
    const raw = localStorage.getItem(ACTRESSES_CACHE_KEY);
    if (!raw) return null;
    const entry = JSON.parse(raw) as CacheEntry;
    if (Date.now() - entry.cachedAt > ACTRESSES_CACHE_TTL) {
      localStorage.removeItem(ACTRESSES_CACHE_KEY);
      return null;
    }
    if (!Array.isArray(entry.data?.items)) return null;
    return entry;
  } catch {
    return null;
  }
}

function writeCache(data: HotActressRanking): void {
  try {
    const entry: CacheEntry = { data, cachedAt: Date.now() };
    localStorage.setItem(ACTRESSES_CACHE_KEY, JSON.stringify(entry));
  } catch {
    // ignore
  }
}

function clearCache(): void {
  try {
    localStorage.removeItem(ACTRESSES_CACHE_KEY);
  } catch {
    // ignore
  }
}

/** 热门女优榜（React Query 共享缓存 + 本地持久化兜底） */
export function useActresses() {
  const forceRefreshRef = useRef(false);
  const initialEntry = useMemo(() => readCacheEntry(), []);

  const query = useQuery<HotActressRanking>({
    queryKey: ['actresses'],
    queryFn: async ({ signal }) => {
      const force = forceRefreshRef.current;
      forceRefreshRef.current = false;
      const resp = await apiClient.get<{ success: boolean; data: HotActressRanking }>(
        `/jav/actresses${force ? '?refresh=1' : ''}`,
        signal
      );
      if (!resp.success || !resp.data) {
        throw new Error(i18next.t('errors:hooks.actresses.fetchListFailed'));
      }
      writeCache(resp.data);
      return resp.data;
    },
    staleTime: ACTRESSES_CACHE_TTL,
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
