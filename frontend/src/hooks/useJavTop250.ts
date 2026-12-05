import { useCallback, useMemo, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiClient } from '@/services/api';
import i18next from '@/i18n';
import type { JavTop250, JavTop250Section } from '@/types';
import {
  JAV_TOP250_CACHE_KEY,
  JAV_TOP250_CACHE_TTL,
  JAV_TOP250_YEAR_CACHE_TTL,
} from '@/types';

interface CacheEntry {
  data: JavTop250;
  cachedAt: number;
}

function cacheId(section: JavTop250Section, year: number | null): string {
  return `${section}:${year == null ? 'all' : year}`;
}

function ttlOf(year: number | null): number {
  return year == null ? JAV_TOP250_CACHE_TTL : JAV_TOP250_YEAR_CACHE_TTL;
}

function readAllCache(): Record<string, CacheEntry> {
  try {
    const raw = localStorage.getItem(JAV_TOP250_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, CacheEntry>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function readCacheEntry(section: JavTop250Section, year: number | null): CacheEntry | null {
  const entry = readAllCache()[cacheId(section, year)];
  if (!entry?.data || !Array.isArray(entry.data.items)) return null;
  if (Date.now() - entry.cachedAt > ttlOf(year)) return null;
  return entry;
}

function writeCache(data: JavTop250): void {
  try {
    const all = readAllCache();
    all[cacheId(data.section, data.year)] = { data, cachedAt: Date.now() };
    localStorage.setItem(JAV_TOP250_CACHE_KEY, JSON.stringify(all));
  } catch {
    // localStorage 可能已满，忽略
  }
}

/** JAV TOP250 榜单（React Query 按分区/年份共享缓存 + 本地持久化兜底） */
export function useJavTop250(section: JavTop250Section, year: number | null) {
  const forceRefreshRef = useRef(false);
  const initialEntry = useMemo(() => readCacheEntry(section, year), [section, year]);

  const query = useQuery<JavTop250>({
    queryKey: ['javTop250', section, year],
    queryFn: async ({ signal }) => {
      const force = forceRefreshRef.current;
      forceRefreshRef.current = false;
      const params = new URLSearchParams({ section });
      if (year != null) params.set('year', String(year));
      if (force) params.set('refresh', '1');

      const resp = await apiClient.get<{ success: boolean; data: JavTop250 }>(
        `/jav/top250?${params.toString()}`,
        signal
      );
      if (!resp.success || !resp.data) {
        throw new Error(i18next.t('errors:hooks.javRankings.fetchRankingsFailed'));
      }
      // 空结果不写本地长缓存：否则同步异常/迁移未执行时用户 30 天看不到数据
      if (Array.isArray(resp.data.items) && resp.data.items.length > 0) {
        writeCache(resp.data);
      }
      return resp.data;
    },
    staleTime: ttlOf(year),
    initialData: initialEntry?.data,
    initialDataUpdatedAt: initialEntry?.cachedAt,
    retry: 1,
  });

  const refresh = useCallback(() => {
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
