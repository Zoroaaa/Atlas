import { useMemo } from 'react';
import { useQuery, useMutation, useQueryClient, keepPreviousData, type QueryClient } from '@tanstack/react-query';
import { userApi } from '@/services/api';
import { useAuthStore } from '@/stores';
import { readPersisted, writePersisted, removePersistedByPrefix } from '@/utils/persistentCache';
import type { FavoriteItem, FavoriteRef, FavoriteGroup, AddFavoriteRequest } from '@/types';
import type { UpdateFavoriteStatusRequest } from '@codeseek/shared';

export const FAVORITES_PAGE_SIZE = 10;
// 跨设备修改无法感知，用 TTL 兜底；本设备的增删改会主动清缓存
const FAVORITES_CACHE_TTL = 24 * 60 * 60 * 1000;
const FAV_CACHE_PREFIX = 'fav:';

export const favoritesKeys = {
  all: ['favorites'] as const,
  index: (userId?: string) => ['favorites', 'index', userId] as const,
  groups: (userId?: string) => ['favorites', 'groups', userId] as const,
  page: (userId: string | undefined, pageSize: number, page: number, opts?: FavoritesPageOpts) =>
    ['favorites', 'page', userId, pageSize, page, opts?.q ?? '', opts?.sort ?? '', opts?.order ?? '', opts?.groupId ?? ''] as const,
};

export interface FavoritesPageOpts {
  q?: string;
  sort?: 'date' | 'title';
  order?: 'asc' | 'desc';
  /** all / ungrouped / 分组 id；缺省等同于 all */
  groupId?: string;
}

interface FavoritesPageData {
  favorites: FavoriteItem[];
  total: number;
}

interface FavoriteGroupsData {
  groups: FavoriteGroup[];
  total: number;
  ungroupedCount: number;
}

/** 数据变化后：清本地持久缓存 + 让内存查询失效重取 */
export function invalidateFavorites(queryClient: QueryClient) {
  removePersistedByPrefix(FAV_CACHE_PREFIX);
  return queryClient.invalidateQueries({ queryKey: favoritesKeys.all });
}

/** 服务端分页；无搜索/排序/分组参数时（主页面板）落本地持久缓存，带参数时（控制台）只走内存缓存 */
export function useFavoritesPage(page: number, pageSize = FAVORITES_PAGE_SIZE, opts: FavoritesPageOpts = {}) {
  const persist = !opts.q && !opts.sort && !opts.order && !opts.groupId;
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const userId = useAuthStore((s) => s.user?.id);
  const cacheKey = `${FAV_CACHE_PREFIX}page:${userId}:${pageSize}:${page}`;
  const initialEntry = useMemo(
    () => (persist && userId ? readPersisted<FavoritesPageData>(cacheKey, FAVORITES_CACHE_TTL) : null),
    [persist, userId, cacheKey]
  );

  return useQuery({
    queryKey: favoritesKeys.page(userId, pageSize, page, opts),
    queryFn: async (): Promise<FavoritesPageData> => {
      const response = await userApi.getFavoritesPage(page, pageSize, opts);
      if (!response.success || !response.data) throw new Error('fetch favorites page failed');
      if (persist) writePersisted(cacheKey, response.data);
      return response.data;
    },
    enabled: isAuthenticated && !!userId,
    staleTime: persist ? FAVORITES_CACHE_TTL : 60 * 1000,
    placeholderData: keepPreviousData,
    initialData: initialEntry?.data,
    initialDataUpdatedAt: initialEntry?.cachedAt,
  });
}

/** 轻量索引（id/url/code）：搜索结果判断"已收藏"用，不含封面/标签等详情 */
export function useFavoriteIndex() {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const userId = useAuthStore((s) => s.user?.id);
  const cacheKey = `${FAV_CACHE_PREFIX}index:${userId}`;
  const initialIndexEntry = useMemo(
    () => (userId ? readPersisted<FavoriteRef[]>(cacheKey, FAVORITES_CACHE_TTL) : null),
    [userId, cacheKey]
  );

  return useQuery({
    queryKey: favoritesKeys.index(userId),
    queryFn: async (): Promise<FavoriteRef[]> => {
      const response = await userApi.getFavoriteIndex();
      if (!response.success || !response.data) throw new Error('fetch favorites index failed');
      writePersisted(cacheKey, response.data.items);
      return response.data.items;
    },
    enabled: isAuthenticated && !!userId,
    staleTime: FAVORITES_CACHE_TTL,
    initialData: initialIndexEntry?.data,
    initialDataUpdatedAt: initialIndexEntry?.cachedAt,
  });
}

/** 收藏分组与计数；分组变更后由各 mutation 统一失效重取 */
export function useFavoriteGroups() {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const userId = useAuthStore((s) => s.user?.id);

  return useQuery({
    queryKey: favoritesKeys.groups(userId),
    queryFn: async (): Promise<FavoriteGroupsData> => {
      const response = await userApi.getFavoriteGroups();
      if (!response.success || !response.data) throw new Error('fetch favorite groups failed');
      return response.data;
    },
    enabled: isAuthenticated && !!userId,
    staleTime: 60 * 1000,
  });
}

export function useFavorites() {
  const { isAuthenticated } = useAuthStore();

  return useQuery({
    queryKey: favoritesKeys.all,
    queryFn: async () => {
      const response = await userApi.getFavorites();
      if (response.success && response.data) {
        return response.data.favorites;
      }
      return [] as FavoriteItem[];
    },
    enabled: isAuthenticated,
  });
}

export function useAddFavorite() {
  const queryClient = useQueryClient();
  const userId = useAuthStore((s) => s.user?.id);

  return useMutation({
    mutationFn: (data: AddFavoriteRequest) => userApi.addFavorite(data),
    onMutate: async (data) => {
      removePersistedByPrefix(FAV_CACHE_PREFIX);
      await queryClient.cancelQueries({ queryKey: favoritesKeys.all });
      const previousFavorites = queryClient.getQueryData<FavoriteItem[]>(favoritesKeys.all);
      const previousIndex = queryClient.getQueryData<FavoriteRef[]>(favoritesKeys.index(userId));

      // 索引乐观更新：搜索结果里的收藏星标立即生效
      if (previousIndex) {
        queryClient.setQueryData<FavoriteRef[]>(favoritesKeys.index(userId), [
          { id: 'optimistic-' + Date.now(), url: data.url, code: data.code ?? undefined },
          ...previousIndex,
        ]);
      }

      // 乐观更新：立即将新收藏添加到缓存
      if (previousFavorites) {
        const optimisticItem: FavoriteItem = {
          id: 'optimistic-' + Date.now(),
          userId: '',
          title: data.title,
          subtitle: data.subtitle ?? undefined,
          url: data.url,
          icon: data.icon ?? undefined,
          keyword: data.keyword,
          code: data.code ?? undefined,
          cover: data.cover ?? undefined,
          actors: data.actors ?? undefined,
          duration: data.duration ?? undefined,
          tags: data.tags ?? undefined,
          releaseDate: data.releaseDate ?? undefined,
          publisher: data.publisher ?? undefined,
          magnetLink: data.magnetLink ?? undefined,
          status: data.status,
          createdAt: Date.now(),
        };
        queryClient.setQueryData<FavoriteItem[]>(favoritesKeys.all, [optimisticItem, ...previousFavorites]);
      }

      return { previousFavorites, previousIndex };
    },
    onError: (_err, _data, context) => {
      // 回滚到之前的状态
      if (context?.previousFavorites) {
        queryClient.setQueryData<FavoriteItem[]>(favoritesKeys.all, context.previousFavorites);
      }
      if (context?.previousIndex) {
        queryClient.setQueryData<FavoriteRef[]>(favoritesKeys.index(userId), context.previousIndex);
      }
    },
    onSuccess: () => {
      // 成功后重新获取最新数据
      invalidateFavorites(queryClient);
    },
  });
}

export function useRemoveFavorite() {
  const queryClient = useQueryClient();
  const userId = useAuthStore((s) => s.user?.id);

  return useMutation({
    mutationFn: (id: string) => userApi.removeFavorite(id),
    onMutate: async (id) => {
      removePersistedByPrefix(FAV_CACHE_PREFIX);
      await queryClient.cancelQueries({ queryKey: favoritesKeys.all });
      const previousFavorites = queryClient.getQueryData<FavoriteItem[]>(favoritesKeys.all);
      const previousIndex = queryClient.getQueryData<FavoriteRef[]>(favoritesKeys.index(userId));

      if (previousIndex) {
        queryClient.setQueryData<FavoriteRef[]>(
          favoritesKeys.index(userId),
          previousIndex.filter(f => f.id !== id)
        );
      }

      // 乐观更新：立即从缓存中移除
      if (previousFavorites) {
        queryClient.setQueryData<FavoriteItem[]>(
          favoritesKeys.all,
          previousFavorites.filter(f => f.id !== id)
        );
      }

      return { previousFavorites, previousIndex };
    },
    onError: (_err, _id, context) => {
      // 回滚到之前的状态
      if (context?.previousFavorites) {
        queryClient.setQueryData<FavoriteItem[]>(favoritesKeys.all, context.previousFavorites);
      }
      if (context?.previousIndex) {
        queryClient.setQueryData<FavoriteRef[]>(favoritesKeys.index(userId), context.previousIndex);
      }
    },
    onSuccess: () => {
      invalidateFavorites(queryClient);
    },
  });
}

export function useUpdateFavoriteStatus() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, status }: { id: string; status: UpdateFavoriteStatusRequest['status'] }) =>
      userApi.updateFavoriteStatus(id, status),
    onSuccess: () => {
      invalidateFavorites(queryClient);
    },
  });
}

// ── 收藏分组变更 ─────────────────────────────
// 分组与收藏分属两个查询，任何分组/归属变更都同时失效，避免列表与计数不同步

export function useCreateFavoriteGroup() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (name: string) => userApi.createFavoriteGroup(name),
    onSuccess: () => invalidateFavorites(queryClient),
  });
}

export function useRenameFavoriteGroup() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) => userApi.renameFavoriteGroup(id, name),
    onSuccess: () => invalidateFavorites(queryClient),
  });
}

export function useReorderFavoriteGroups() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (ids: string[]) => userApi.reorderFavoriteGroups(ids),
    onSuccess: () => invalidateFavorites(queryClient),
  });
}

export function useDeleteFavoriteGroup() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => userApi.deleteFavoriteGroup(id),
    onSuccess: () => invalidateFavorites(queryClient),
  });
}

export function useMoveFavoriteToGroup() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, groupId }: { id: string; groupId: string | null }) =>
      userApi.moveFavoriteToGroup(id, groupId),
    onSuccess: () => invalidateFavorites(queryClient),
  });
}

export function useBatchMoveFavorites() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ ids, groupId }: { ids: string[]; groupId: string | null }) =>
      userApi.batchMoveFavorites(ids, groupId),
    onSuccess: () => invalidateFavorites(queryClient),
  });
}

export function useBatchDeleteFavorites() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (ids: string[]) => userApi.batchDeleteFavorites(ids),
    onSuccess: () => invalidateFavorites(queryClient),
  });
}
