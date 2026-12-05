/**
 * 收藏与搜索历史管理（/dashboard/favorites、/dashboard/history）。
 * 数据来源：分页 / 搜索 / 排序全部走服务端 react-query，前端不维护第二份列表；
 * 全量数据只在点击导出时拉取。
 * 约束：筛选或排序变化必须重置页码，否则会停留在越界页。
 */
import React, { useEffect, useMemo, useState } from 'react';
import {
  Heart,
  Search,
  Clock,
  Trash2,
  ExternalLink,
  Download,
  Upload,
  SortAsc,
  SortDesc,
  Calendar,
  Tag,
  BarChart2,
  Eye,
  EyeOff,
  Building2,
  User,
  FolderInput,
} from 'lucide-react';
import { Card, Button, Input, Badge, Modal, Loading, EmptyState } from '@/components/ui';
import { getBackendBaseUrl } from '@/constants';
import { ProxyImage } from '@/components/ui';
import { useToast } from '@/hooks/useNotification';
import { useFavoritesPage, useAddFavorite, useRemoveFavorite, useUpdateFavoriteStatus, useFavoriteGroups, useCreateFavoriteGroup, useRenameFavoriteGroup, useReorderFavoriteGroups, useDeleteFavoriteGroup, useMoveFavoriteToGroup, useBatchMoveFavorites, useBatchDeleteFavorites, useSearchHistoryPage, useSearchHistoryStats, useClearSearchHistory, useDeleteSearchHistoryItem, useBatchDeleteSearchHistory, useProxyUrl } from '@/hooks';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { Pagination } from '@/components/workbench';
import { userApi } from '@/services/api';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { SearchHistoryItem } from '@/types';
import type { FavoriteGroup } from '@/types';
import { LibraryDetailModal } from '@/components/search';
import type { LibraryDetailTarget } from '@/components/search';
import type { LibraryRecordType } from '@/services/api/library';
import { TAB_IDS } from '@/types/source';
import type { SearchTabType } from '@/types/source';
import { FavoriteGroupBar } from './FavoriteGroupBar';
import { FavoriteGroupManagerModal } from './FavoriteGroupManagerModal';

const DASHBOARD_PAGE_SIZE = 20;

const resolveUrl = (relativePath: string, referenceUrl: string): string => {
  try {
    const base = new URL(referenceUrl);
    return new URL(relativePath, base).href;
  } catch {
    return relativePath;
  }
};

const getProxyImageUrl = (url: string): string => {
  const baseUrl = getBackendBaseUrl();
  return `${baseUrl}/api/jav/proxy-image?url=${encodeURIComponent(url)}`;
};

/** 收藏管理：分组筛选 + 服务端分页 + 批量操作 + JSON 导入导出。 */
export const FavoritesManager: React.FC = () => {
  const toast = useToast();
  const { t } = useTranslation(['dashboard']);
  const toProxyUrl = useProxyUrl();
  const navigate = useNavigate();
  const [detail, setDetail] = useState<LibraryDetailTarget | null>(null);
  const goSearch = (keyword: string, type?: LibraryRecordType) => {
    const tab = type && TAB_IDS.includes(type as SearchTabType) ? type : 'jav';
    navigate(`/main?tab=${tab}&q=${encodeURIComponent(keyword)}`);
  };
  const goActress = (name: string) => navigate(`/main?tab=jav&sub=actress&q=${encodeURIComponent(name)}`);
  const addFavoriteMutation = useAddFavorite();
  const removeFavoriteMutation = useRemoveFavorite();
  const updateStatusMutation = useUpdateFavoriteStatus();
  const batchDeleteMutation = useBatchDeleteFavorites();
  const batchMoveMutation = useBatchMoveFavorites();
  const moveToOneMutation = useMoveFavoriteToGroup();
  const createGroupMutation = useCreateFavoriteGroup();
  const renameGroupMutation = useRenameFavoriteGroup();
  const reorderGroupsMutation = useReorderFavoriteGroups();
  const deleteGroupMutation = useDeleteFavoriteGroup();

  const { data: groupsData } = useFavoriteGroups();
  const groupList = groupsData?.groups;
  const groups = groupList ?? [];
  const favoritesTotalAll = groupsData?.total ?? 0;
  const ungroupedCount = groupsData?.ungroupedCount ?? 0;

  const [activeGroup, setActiveGroup] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'want' | 'watched'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<'date' | 'title'>('date');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [selectedItems, setSelectedItems] = useState<Set<string>>(new Set());
  const [page, setPage] = useState(1);
  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const debouncedQuery = useDebouncedValue(searchQuery.trim(), 300);

  // 搜索/排序/分组都在服务端完成，每次只取一页
  const { data: pageData, isLoading } = useFavoritesPage(page, DASHBOARD_PAGE_SIZE, {
    q: debouncedQuery || undefined,
    sort: sortBy,
    order: sortOrder,
    groupId: activeGroup === 'all' ? undefined : activeGroup,
  });
  const favorites = pageData?.favorites ?? [];
  const displayedFavorites = statusFilter === 'all'
    ? favorites
    : favorites.filter((item) => (item.status || 'want') === statusFilter);
  const total = pageData?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / DASHBOARD_PAGE_SIZE));

  // 切换筛选/排序时回到第一页并清空跨页选择，避免批量操作误伤已隐藏的条目
  useEffect(() => { setPage(1); setSelectedItems(new Set()); }, [debouncedQuery, sortBy, sortOrder, activeGroup, statusFilter]);
  useEffect(() => { if (page > totalPages) setPage(totalPages); }, [page, totalPages]);
  // 当前分组被删除后回到「全部」，避免停留在没有来源的空视图
  useEffect(() => {
    if (!groupList || groupList.length === 0) return;
    if (activeGroup !== 'all' && activeGroup !== 'ungrouped' && !groupList.some((g) => g.id === activeGroup)) {
      setActiveGroup('all');
    }
  }, [groupList, activeGroup]);

  const [importModal, setImportModal] = useState(false);
  const [importData, setImportData] = useState('');

  const handleRemoveFavorite = async (id: string) => {
    try {
      await removeFavoriteMutation.mutateAsync(id);
      toast.success(t('dashboard:favoritesHistory.favorites.removeSuccess'));
    } catch (_error) {
      toast.error(t('dashboard:favoritesHistory.favorites.removeFailedTitle'), t('dashboard:favoritesHistory.favorites.retryLater'));
    }
  };

  const handleUpdateStatus = async (id: string, currentStatus: string) => {
    const newStatus = currentStatus === 'want' ? 'watched' : 'want';
    try {
      const result = await updateStatusMutation.mutateAsync({ id, status: newStatus });
      if (result.success) {
        toast.success(t('dashboard:favoritesHistory.favorites.statusUpdateSuccess'));
      } else {
        toast.error(result.message || t('dashboard:favoritesHistory.favorites.statusUpdateFailed'));
      }
    } catch (_error) {
      toast.error(t('dashboard:favoritesHistory.favorites.statusUpdateFailed'));
    }
  };

  const handleBatchStatus = async (status: 'want' | 'watched') => {
    if (selectedItems.size === 0) return;
    const ids = Array.from(selectedItems);
    const results = await Promise.allSettled(
      ids.map((id) => updateStatusMutation.mutateAsync({ id, status }))
    );
    const succeeded = results.filter((r) => r.status === 'fulfilled' && r.value.success).length;
    if (succeeded > 0) {
      setSelectedItems(new Set());
      toast.success(t('dashboard:favoritesHistory.favorites.statusUpdateSuccess'));
    } else {
      toast.error(t('dashboard:favoritesHistory.favorites.statusUpdateFailed'));
    }
  };

  const handleBatchRemove = async () => {
    if (selectedItems.size === 0) {
      toast.warning(t('dashboard:favoritesHistory.favorites.selectToDelete'));
      return;
    }

    if (!confirm(t('dashboard:favoritesHistory.favorites.batchDeleteConfirm', { count: selectedItems.size }))) return;

    try {
      const result = await batchDeleteMutation.mutateAsync(Array.from(selectedItems));
      if (!result.success) {
        toast.error(result.message || t('dashboard:favoritesHistory.favorites.batchDeleteFailedTitle'));
        return;
      }
      setSelectedItems(new Set());
      toast.success(t('dashboard:favoritesHistory.favorites.batchDeleteSuccess'));
    } catch (_error) {
      toast.error(t('dashboard:favoritesHistory.favorites.batchDeleteFailedTitle'), t('dashboard:favoritesHistory.favorites.batchDeleteFailedDesc'));
    }
  };

  const handleBatchMove = async (value: string) => {
    if (selectedItems.size === 0) {
      toast.warning(t('dashboard:favoritesHistory.favorites.selectToMove'));
      return;
    }
    const groupId = value === '__ungrouped__' ? null : value;
    try {
      const result = await batchMoveMutation.mutateAsync({ ids: Array.from(selectedItems), groupId });
      if (!result.success) {
        toast.error(result.message || t('dashboard:favoritesHistory.favorites.batchMoveFailed'));
        return;
      }
      setSelectedItems(new Set());
      toast.success(t('dashboard:favoritesHistory.favorites.batchMoveSuccess', { count: selectedItems.size }));
    } catch (_error) {
      toast.error(t('dashboard:favoritesHistory.favorites.batchMoveFailed'));
    }
  };

  const handleMoveFavorite = async (id: string, groupId: string | null) => {
    try {
      const result = await moveToOneMutation.mutateAsync({ id, groupId });
      if (!result.success) {
        toast.error(result.message || t('dashboard:favoritesHistory.favorites.groupMoveFailed'));
        return;
      }
      toast.success(groupId
        ? t('dashboard:favoritesHistory.favorites.groupMoveSuccess')
        : t('dashboard:favoritesHistory.favorites.groupMoveOutSuccess'));
    } catch (_error) {
      toast.error(t('dashboard:favoritesHistory.favorites.groupMoveFailed'));
    }
  };

  const handleCreateGroup = async (name: string): Promise<boolean> => {
    try {
      const result = await createGroupMutation.mutateAsync(name);
      if (!result.success) {
        toast.error(result.message || t('dashboard:favoritesHistory.favorites.groupActionFailed'));
        return false;
      }
      toast.success(t('dashboard:favoritesHistory.favorites.groupCreateSuccess'));
      return true;
    } catch (_error) {
      toast.error(t('dashboard:favoritesHistory.favorites.groupActionFailed'));
      return false;
    }
  };

  const handleRenameGroup = async (id: string, name: string): Promise<boolean> => {
    try {
      const result = await renameGroupMutation.mutateAsync({ id, name });
      if (!result.success) {
        toast.error(result.message || t('dashboard:favoritesHistory.favorites.groupActionFailed'));
        return false;
      }
      toast.success(t('dashboard:favoritesHistory.favorites.groupRenameSuccess'));
      return true;
    } catch (_error) {
      toast.error(t('dashboard:favoritesHistory.favorites.groupActionFailed'));
      return false;
    }
  };

  const handleDeleteGroup = async (group: FavoriteGroup) => {
    if (!confirm(t('dashboard:favoritesHistory.favorites.groupDeleteConfirm', { name: group.name }))) return;
    try {
      const result = await deleteGroupMutation.mutateAsync(group.id);
      if (!result.success) {
        toast.error(result.message || t('dashboard:favoritesHistory.favorites.groupActionFailed'));
        return;
      }
      if (activeGroup === group.id) setActiveGroup('all');
      toast.success(t('dashboard:favoritesHistory.favorites.groupDeleteSuccess'));
    } catch (_error) {
      toast.error(t('dashboard:favoritesHistory.favorites.groupActionFailed'));
    }
  };

  const handleReorderGroups = async (ids: string[]) => {
    try {
      await reorderGroupsMutation.mutateAsync(ids);
    } catch (_error) {
      toast.error(t('dashboard:favoritesHistory.favorites.groupActionFailed'));
    }
  };

  const handleExport = async () => {
    try {
      // 导出需要全部数据：点击时才拉取全量
      const all = await userApi.getFavorites();
      if (!all.success || !all.data) {
        toast.error(t('dashboard:favoritesHistory.favorites.exportFailedTitle', { defaultValue: '导出失败' }));
        return;
      }
      const data = JSON.stringify(all.data.favorites, null, 2);
      const blob = new Blob([data], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `favorites-${Date.now()}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success(t('dashboard:favoritesHistory.favorites.exportSuccess'));
    } catch (error) {
      console.error('导出收藏失败:', error);
      toast.error(t('dashboard:favoritesHistory.favorites.exportFailedTitle', { defaultValue: '导出失败' }));
    }
  };

  const handleImport = async () => {
    if (!importData.trim()) {
      toast.error(t('dashboard:favoritesHistory.favorites.importDataRequired'));
      return;
    }
    
    try {
      const data = JSON.parse(importData);
      if (!Array.isArray(data)) {
        toast.error(t('dashboard:favoritesHistory.favorites.invalidFormat'));
        return;
      }
      
      let successCount = 0;
      for (const item of data) {
        if (!item.title || !item.url) continue;
        try {
          const res = await addFavoriteMutation.mutateAsync({
            title: item.title,
            url: item.url,
            subtitle: item.subtitle ?? undefined,
            icon: item.icon ?? undefined,
            keyword: item.keyword ?? undefined,
            code: item.code ?? undefined,
            cover: item.cover ?? undefined,
            actors: item.actors ?? undefined,
            duration: item.duration ?? undefined,
            tags: item.tags ?? undefined,
            releaseDate: item.releaseDate ?? undefined,
            publisher: item.publisher ?? undefined,
            magnetLink: item.magnetLink ?? undefined,
            status: item.status === 'want' || item.status === 'watched' ? item.status : undefined,
          });
          if (res.success) successCount++;
        } catch (_e) { /* 单条失败（如重复）跳过，不中断整批 */ }
      }
      toast.success(t('dashboard:favoritesHistory.favorites.importSuccess', { count: successCount }));
      setImportModal(false);
      setImportData('');
    } catch (_error) {
      toast.error(t('dashboard:favoritesHistory.favorites.importFailedTitle'), t('dashboard:favoritesHistory.favorites.importFailedDesc'));
    }
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loading size="lg" text={t('dashboard:favoritesHistory.favorites.loading')} />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-error-500 to-pink-500 flex items-center justify-center shadow-lg shadow-error-500/25">
            <Heart className="w-6 h-6 text-white" />
          </div>
          <div>
            <h2 className="text-2xl font-bold text-surface-900 dark:text-surface-100">
              {t('dashboard:favoritesHistory.favorites.title')}
            </h2>
            <p className="text-surface-500 dark:text-surface-400">
              {t('dashboard:favoritesHistory.favorites.total', { count: groupsData ? favoritesTotalAll : total })}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <Button
            variant="outline"
            leftIcon={<Upload className="w-4 h-4" />}
            onClick={() => setImportModal(true)}
          >
            {t('dashboard:favoritesHistory.favorites.import')}
          </Button>
          <Button
            variant="outline"
            leftIcon={<Download className="w-4 h-4" />}
            onClick={handleExport}
            disabled={favoritesTotalAll === 0}
          >
            {t('dashboard:favoritesHistory.favorites.export')}
          </Button>
        </div>
      </div>

      <FavoriteGroupBar
        groups={groups}
        total={groupsData ? favoritesTotalAll : total}
        ungroupedCount={ungroupedCount}
        activeGroup={activeGroup}
        labels={{
          all: t('dashboard:favoritesHistory.favorites.groupAll'),
          ungrouped: t('dashboard:favoritesHistory.favorites.groupUngrouped'),
          manage: t('dashboard:favoritesHistory.favorites.groupManage'),
          create: t('dashboard:favoritesHistory.favorites.groupCreate'),
          ariaLabel: t('dashboard:favoritesHistory.favorites.groupFilterLabel'),
        }}
        onChange={setActiveGroup}
        onManage={() => setGroupModalOpen(true)}
        onCreate={() => setGroupModalOpen(true)}
      />

      <Card className="p-5 border-surface-200/50 dark:border-surface-700/50 shadow-lg">
        <div className="flex flex-col sm:flex-row gap-4">
          <div className="flex-1">
            <Input
              placeholder={t('dashboard:favoritesHistory.favorites.searchPlaceholder')}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              leftIcon={<Search className="w-5 h-5" />}
              fullWidth
            />
          </div>
          <div className="flex flex-wrap gap-3">
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | 'want' | 'watched')}
              aria-label={t('dashboard:favoritesHistory.favorites.statusFilterAll')}
              className="px-4 py-2 rounded-lg border border-surface-300 dark:border-surface-600 bg-white dark:bg-surface-800 text-surface-900 dark:text-surface-100 focus:ring-2 focus:ring-primary-500"
            >
              <option value="all">{t('dashboard:favoritesHistory.favorites.statusFilterAll')}</option>
              <option value="want">{t('dashboard:favoritesHistory.favorites.statusWant')}</option>
              <option value="watched">{t('dashboard:favoritesHistory.favorites.statusWatched')}</option>
            </select>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as 'date' | 'title')}
              className="px-4 py-2 rounded-lg border border-surface-300 dark:border-surface-600 bg-white dark:bg-surface-800 text-surface-900 dark:text-surface-100 focus:ring-2 focus:ring-primary-500"
            >
              <option value="date">{t('dashboard:favoritesHistory.favorites.sortByDate')}</option>
              <option value="title">{t('dashboard:favoritesHistory.favorites.sortByTitle')}</option>
            </select>
            <Button
              variant="outline"
              onClick={() => setSortOrder(prev => prev === 'asc' ? 'desc' : 'asc')}
            >
              {sortOrder === 'asc' ? <SortAsc className="w-4 h-4" /> : <SortDesc className="w-4 h-4" />}
            </Button>
          </div>
        </div>
      </Card>

      {selectedItems.size > 0 && (
        <Card className="p-4 bg-gradient-to-r from-error-50 to-error-100/50 dark:from-error-900/20 dark:to-error-800/20 border-error-200 dark:border-error-800 shadow-lg">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-error-700 dark:text-error-300">
              {t('dashboard:favoritesHistory.favorites.selected', { count: selectedItems.size })}
            </span>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <select
                value=""
                onChange={(e) => {
                  const value = e.target.value;
                  if (!value) return;
                  void handleBatchMove(value);
                  // 保持受控值固定在占位项，选择后立即复位，便于连续操作
                  e.currentTarget.value = '';
                }}
                disabled={batchMoveMutation.isPending}
                aria-label={t('dashboard:favoritesHistory.favorites.batchMoveTo')}
                className="h-9 rounded-lg border border-surface-300 bg-white px-2 text-xs text-surface-700 focus:ring-2 focus:ring-primary-500 dark:border-surface-600 dark:bg-surface-800 dark:text-surface-200"
              >
                <option value="">{t('dashboard:favoritesHistory.favorites.batchMoveTo')}</option>
                {groups.map((group) => (
                  <option key={group.id} value={group.id}>{group.name}</option>
                ))}
                <option value="__ungrouped__">{t('dashboard:favoritesHistory.favorites.groupUngrouped')}</option>
              </select>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void handleBatchStatus('want')}
                disabled={updateStatusMutation.isPending}
              >
                {t('dashboard:favoritesHistory.favorites.statusWant')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void handleBatchStatus('watched')}
                disabled={updateStatusMutation.isPending}
              >
                {t('dashboard:favoritesHistory.favorites.statusWatched')}
              </Button>
              <Button
                variant="danger"
                size="sm"
                onClick={handleBatchRemove}
                leftIcon={<Trash2 className="w-4 h-4" />}
                disabled={batchDeleteMutation.isPending}
              >
                {t('dashboard:favoritesHistory.favorites.batchDelete')}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setSelectedItems(new Set())}
              >
                {t('dashboard:favoritesHistory.favorites.cancelSelection')}
              </Button>
            </div>
          </div>
        </Card>
      )}

      {displayedFavorites.length > 0 ? (
        <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {displayedFavorites.map(favorite => (
            <Card key={favorite.id} className="p-3 sm:p-4 border-surface-200/50 dark:border-surface-700/50 shadow-lg hover:shadow-xl transition-all duration-300">
              <div className="flex flex-col gap-2 sm:gap-3">
                <div className="flex gap-3">
                  {favorite.cover ? (
                    <ProxyImage
                      src={getProxyImageUrl(resolveUrl(favorite.cover, favorite.url))}
                      alt={favorite.title}
                      className="w-28 h-20 sm:w-36 sm:h-24 object-contain rounded-md flex-shrink-0"
                    />
                  ) : favorite.icon ? (
                    <img src={favorite.icon} alt="" className="w-10 h-10 sm:w-12 sm:h-12 rounded-lg object-contain flex-shrink-0" loading="lazy" />
                  ) : null}
                  <div className="flex-1 min-w-0 flex items-start justify-between gap-2 py-1">
                    <div className="flex flex-col gap-1.5 flex-wrap">
                      {favorite.status && (
                        <button
                          onClick={() => handleUpdateStatus(favorite.id, favorite.status!)}
                          className={`text-xs font-semibold px-2 py-0.5 rounded-md flex items-center gap-1 transition-all hover:opacity-80 w-fit ${
                            favorite.status === 'want'
                              ? 'text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-900/30'
                              : 'text-green-600 dark:text-green-400 bg-green-50 dark:bg-green-900/30'
                          }`}
                        >
                          {favorite.status === 'want' ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                          {favorite.status === 'want' ? t('dashboard:favoritesHistory.favorites.wantToWatch') : t('dashboard:favoritesHistory.favorites.watched')}
                        </button>
                      )}
                      {favorite.code && (
                        <span className="text-xs font-bold text-primary-600 dark:text-primary-400 bg-primary-50 dark:bg-primary-900/30 px-1.5 py-0.5 rounded w-fit max-w-full truncate" title={favorite.code}>
                          {favorite.code}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-col items-center gap-2 shrink-0">
                      {/* 44px 命中区：移动端可稳定点选，桌面端保持紧凑图标 */}
                      <label className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg hover:bg-surface-100 dark:hover:bg-surface-800">
                        <input
                          type="checkbox"
                          checked={selectedItems.has(favorite.id)}
                          onChange={() => setSelectedItems((prev) => {
                            const next = new Set(prev);
                            if (next.has(favorite.id)) next.delete(favorite.id);
                            else next.add(favorite.id);
                            return next;
                          })}
                          aria-label={t('dashboard:favoritesHistory.favorites.selectItem', { title: favorite.title })}
                          className="h-4 w-4 rounded border-surface-300 dark:border-surface-600"
                        />
                      </label>
                      <button
                        onClick={() => window.open(toProxyUrl(favorite.url), '_blank')}
                        className="p-1.5 rounded-lg text-surface-400 hover:text-primary-500 hover:bg-primary-50 dark:hover:bg-primary-900/20 transition-all"
                      >
                        <ExternalLink className="w-4 h-4" />
                      </button>
                      <button
                        onClick={() => handleRemoveFavorite(favorite.id)}
                        className="p-1.5 rounded-lg text-surface-400 hover:text-error-500 hover:bg-error-50 dark:hover:bg-error-900/20 transition-all"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>
                <div className="space-y-1 pl-0">
                  <button
                    type="button"
                    onClick={() => setDetail({ code: favorite.code ?? undefined, url: favorite.url, title: favorite.title })}
                    className="text-left text-sm font-medium text-surface-900 break-words hover:text-primary-600 dark:text-surface-100 dark:hover:text-primary-300"
                  >
                    {favorite.title}
                  </button>
                  {favorite.subtitle && (
                    <p className="text-xs text-surface-500 truncate">{favorite.subtitle}</p>
                  )}
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                    {favorite.actors && (
                      <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                        <User className="w-3 h-3" />
                        {favorite.actors}
                      </span>
                    )}
                    {favorite.duration && (
                      <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400">
                        <Clock className="w-3 h-3" />
                        {t('dashboard:favoritesHistory.favorites.durationMin', { value: favorite.duration })}
                      </span>
                    )}
                    {favorite.releaseDate && (
                      <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400">
                        <Calendar className="w-3 h-3" />
                        {favorite.releaseDate}
                      </span>
                    )}
                    {favorite.publisher && (
                      <span className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-400">
                        <Building2 className="w-3 h-3" />
                        {favorite.publisher}
                      </span>
                    )}
                  </div>
                  {(favorite.tags || (favorite.keyword && !favorite.code)) && (
                    <div className="flex items-center gap-1.5 flex-wrap mt-1">
                      {favorite.tags && (
                        <>
                          {favorite.tags.split(',').slice(0, 6).map((tag, i) => (
                            <span key={i} className="text-xs px-1.5 py-0.5 rounded bg-surface-100 dark:bg-surface-700 text-surface-600 dark:text-surface-300">
                                {tag.trim()}
                            </span>
                          ))}
                        </>
                      )}
                      {favorite.keyword && !favorite.code && (
                        <span className="inline-flex items-center gap-1 text-xs text-primary-600 dark:text-primary-400 bg-primary-50 dark:bg-primary-900/30 px-1.5 py-0.5 rounded truncate max-w-[150px]">
                          <Tag className="w-3 h-3" />
                          {favorite.keyword}
                        </span>
                      )}
                    </div>
                  )}

                  {/* 单条归组：直接选择分组即可移动，移回未分组保留收藏本身 */}
                  <div className="flex items-center gap-2 pt-1">
                    <FolderInput className="h-3.5 w-3.5 shrink-0 text-surface-400" />
                    <select
                      value={favorite.groupId ?? ''}
                      onChange={(e) => void handleMoveFavorite(favorite.id, e.target.value || null)}
                      disabled={moveToOneMutation.isPending}
                      aria-label={t('dashboard:favoritesHistory.favorites.groupMoveTo')}
                      className="h-8 min-w-0 flex-1 rounded-md border border-surface-300 bg-white px-1.5 text-xs text-surface-700 focus:ring-2 focus:ring-primary-500 dark:border-surface-600 dark:bg-surface-800 dark:text-surface-200"
                    >
                      <option value="">{t('dashboard:favoritesHistory.favorites.groupUngrouped')}</option>
                      {groups.map((group) => (
                        <option key={group.id} value={group.id}>{group.name}</option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>
            </Card>
          ))}
        </div>
        <Pagination
          page={page}
          totalPages={totalPages}
          onChange={setPage}
          prevLabel={t('search:favorites.prevPage')}
          nextLabel={t('search:favorites.nextPage')}
        />
        </div>
      ) : (
        <EmptyState
          icon={<Heart className="w-12 h-12" />}
          title={activeGroup !== 'all'
            ? t('dashboard:favoritesHistory.favorites.groupEmptyTitle')
            : t('dashboard:favoritesHistory.favorites.emptyTitle')}
          description={activeGroup !== 'all'
            ? t('dashboard:favoritesHistory.favorites.groupEmptyDesc')
            : t('dashboard:favoritesHistory.favorites.emptyDesc')}
        />
      )}

      <FavoriteGroupManagerModal
        isOpen={groupModalOpen}
        groups={groups}
        pending={createGroupMutation.isPending || renameGroupMutation.isPending || deleteGroupMutation.isPending || reorderGroupsMutation.isPending}
        labels={{
          title: t('dashboard:favoritesHistory.favorites.groupManage'),
          description: t('dashboard:favoritesHistory.favorites.groupManageDesc'),
          newPlaceholder: t('dashboard:favoritesHistory.favorites.groupNamePlaceholder'),
          create: t('dashboard:favoritesHistory.favorites.groupCreate'),
          rename: t('dashboard:favoritesHistory.favorites.groupRename'),
          save: t('dashboard:favoritesHistory.favorites.groupSave'),
          cancel: t('dashboard:favoritesHistory.favorites.cancel'),
          delete: t('dashboard:favoritesHistory.favorites.groupDelete'),
          moveUp: t('dashboard:favoritesHistory.favorites.groupMoveUp'),
          moveDown: t('dashboard:favoritesHistory.favorites.groupMoveDown'),
          empty: t('dashboard:favoritesHistory.favorites.groupEmptyList'),
        }}
        onClose={() => setGroupModalOpen(false)}
        onCreate={handleCreateGroup}
        onRename={handleRenameGroup}
        onDelete={(group) => void handleDeleteGroup(group)}
        onReorder={(ids) => void handleReorderGroups(ids)}
      />

      <Modal
        isOpen={importModal}
        onClose={() => {
          setImportModal(false);
          setImportData('');
        }}
        title={t('dashboard:favoritesHistory.favorites.importModalTitle')}
        size="lg"
      >
        <div className="space-y-4">
          <p className="text-sm text-surface-600 dark:text-surface-400">
            {t('dashboard:favoritesHistory.favorites.importModalDesc')}
          </p>
          <textarea
            value={importData}
            onChange={(e) => setImportData(e.target.value)}
            placeholder='[{"title": "示例", "url": "https://example.com", ...}]'
            rows={10}
            className="w-full px-3 py-2 rounded-lg border border-surface-300 dark:border-surface-600 bg-white dark:bg-surface-800 text-surface-900 dark:text-surface-100 font-mono text-sm"
          />
          <div className="flex justify-end gap-3">
            <Button variant="outline" onClick={() => setImportModal(false)}>
              {t('dashboard:favoritesHistory.favorites.cancel')}
            </Button>
            <Button variant="primary" onClick={handleImport}>
              {t('dashboard:favoritesHistory.favorites.import')}
            </Button>
          </div>
        </div>
      </Modal>

      <LibraryDetailModal
        target={detail}
        onClose={() => setDetail(null)}
        onSearch={goSearch}
        onActressClick={(name) => { setDetail(null); goActress(name); }}
      />
    </div>
  );
};

/** 搜索历史管理：服务端分页 + 日期筛选 + 统计 / 关键词云。 */
export const HistoryManager: React.FC = () => {
  const toast = useToast();
  const navigate = useNavigate();
  const { t, i18n } = useTranslation(['dashboard']);
  const [detail, setDetail] = useState<LibraryDetailTarget | null>(null);
  const goSearch = (keyword: string, type?: LibraryRecordType) => {
    const tab = type && TAB_IDS.includes(type as SearchTabType) ? type : 'jav';
    navigate(`/main?tab=${tab}&q=${encodeURIComponent(keyword)}`);
  };
  const goActress = (name: string) => navigate(`/main?tab=jav&sub=actress&q=${encodeURIComponent(name)}`);
  
  const clearHistoryMutation = useClearSearchHistory();
  const deleteItemMutation = useDeleteSearchHistoryItem();
  const batchDeleteMutation = useBatchDeleteSearchHistory();
  const [searchQuery, setSearchQuery] = useState('');
  const [dateFilter, setDateFilter] = useState<'all' | 'today' | 'week' | 'month'>('all');
  const [selectedItems, setSelectedItems] = useState<Set<string>>(new Set());
  const [showKeywordCloud, setShowKeywordCloud] = useState(false);
  const [page, setPage] = useState(1);
  const debouncedQuery = useDebouncedValue(searchQuery.trim(), 300);

  // 日期筛选换算为起始时间，交给服务端过滤（依赖 dateFilter 保持稳定，避免 key 抖动）
  const since = useMemo(() => {
    const now = new Date();
    switch (dateFilter) {
      case 'today': return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
      case 'week': return now.getTime() - 7 * 24 * 60 * 60 * 1000;
      case 'month': return now.getTime() - 30 * 24 * 60 * 60 * 1000;
      default: return undefined;
    }
  }, [dateFilter]);

  const { data: pageData, isLoading } = useSearchHistoryPage(page, DASHBOARD_PAGE_SIZE, {
    q: debouncedQuery || undefined,
    since,
  });
  const history = pageData?.history ?? [];
  const filteredTotal = pageData?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(filteredTotal / DASHBOARD_PAGE_SIZE));
  // 统计：服务端对全部记录聚合，不受筛选和分页影响
  const { data: stats } = useSearchHistoryStats();

  useEffect(() => { setPage(1); }, [debouncedQuery, since]);
  useEffect(() => { if (page > totalPages) setPage(totalPages); }, [page, totalPages]);

  const handleClearHistory = async () => {
    if (!confirm(t('dashboard:favoritesHistory.history.clearConfirm'))) return;
    
    try {
      await clearHistoryMutation.mutateAsync();
      toast.success(t('dashboard:favoritesHistory.history.clearSuccess'));
    } catch (_error) {
      toast.error(t('dashboard:favoritesHistory.history.clearFailedTitle'), t('dashboard:favoritesHistory.history.retryLater'));
    }
  };

  const handleDeleteItem = async (id: string) => {
    try {
      await deleteItemMutation.mutateAsync(id);
      toast.success(t('dashboard:favoritesHistory.history.deleteSuccess'));
    } catch (_error) {
      toast.error(t('dashboard:favoritesHistory.history.deleteFailedTitle'), t('dashboard:favoritesHistory.history.retryLater'));
    }
  };

  const handleBatchDelete = async () => {
    if (selectedItems.size === 0) {
      toast.warning(t('dashboard:favoritesHistory.history.selectToDelete'));
      return;
    }
    
    try {
      await batchDeleteMutation.mutateAsync(Array.from(selectedItems));
      setSelectedItems(new Set());
      toast.success(t('dashboard:favoritesHistory.history.batchDeleteSuccess'));
    } catch (_error) {
      toast.error(t('dashboard:favoritesHistory.history.batchDeleteFailedTitle'), t('dashboard:favoritesHistory.history.batchDeleteFailedDesc'));
    }
  };

  const handleSelectItem = (id: string) => {
    const newSelected = new Set(selectedItems);
    if (newSelected.has(id)) {
      newSelected.delete(id);
    } else {
      newSelected.add(id);
    }
    setSelectedItems(newSelected);
  };

  const formatDate = (timestamp: number) => {
    const date = new Date(timestamp);
    const now = new Date();
    const diff = now.getTime() - date.getTime();
    
    if (diff < 60000) return t('dashboard:favoritesHistory.history.timeAgoJustNow');
    if (diff < 3600000) return t('dashboard:favoritesHistory.history.timeAgoMinutesAgo', { count: Math.floor(diff / 60000) });
    if (diff < 86400000) return t('dashboard:favoritesHistory.history.timeAgoHoursAgo', { count: Math.floor(diff / 3600000) });
    
    return date.toLocaleDateString(i18n.language, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const groupedHistory = history.reduce((groups, item) => {
    const date = new Date(item.createdAt).toDateString();
    if (!groups[date]) {
      groups[date] = [];
    }
    groups[date].push(item);
    return groups;
  }, {} as Record<string, SearchHistoryItem[]>);

  // ── 统计 ─────────────────────────────
  const totalRecords = stats?.total ?? 0;
  const uniqueKeywords = stats?.uniqueKeywords ?? 0;
  const activeDays = stats?.activeDays ?? 0;
  const todayCount = stats?.todayCount ?? 0;
  const topKeywords = stats?.topKeywords ?? [];

  const handleExportHistory = async () => {
    try {
      // 导出需要全部记录：点击时才拉取
      const all = await userApi.getSearchHistory(1000);
      if (!all.success || !all.data) {
        toast.error(t('dashboard:favoritesHistory.history.exportFailedTitle', { defaultValue: '导出失败' }));
        return;
      }
      const data = JSON.stringify({
        searchHistory: all.data.history,
        stats: { total: totalRecords, uniqueKeywords, activeDays },
        exportTime: new Date().toISOString(),
      }, null, 2);
      const blob = new Blob([data], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `search-history-${new Date().toISOString().split('T')[0]}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success(t('dashboard:favoritesHistory.history.exportSuccess'));
    } catch (error) {
      console.error('导出搜索历史失败:', error);
      toast.error(t('dashboard:favoritesHistory.history.exportFailedTitle', { defaultValue: '导出失败' }));
    }
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loading size="lg" text={t('dashboard:favoritesHistory.history.loading')} />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-primary-500 to-accent-500 flex items-center justify-center shadow-lg shadow-primary-500/25">
            <Clock className="w-6 h-6 text-white" />
          </div>
          <div>
            <h2 className="text-2xl font-bold text-surface-900 dark:text-surface-100">
              {t('dashboard:favoritesHistory.history.title')}
            </h2>
            <p className="text-surface-500 dark:text-surface-400">
              {t('dashboard:favoritesHistory.history.total', { count: totalRecords })}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            leftIcon={<Download className="w-4 h-4" />}
            onClick={handleExportHistory}
            disabled={totalRecords === 0}
          >
            {t('dashboard:favoritesHistory.history.export')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            leftIcon={<BarChart2 className="w-4 h-4" />}
            onClick={() => setShowKeywordCloud(v => !v)}
          >
            {showKeywordCloud ? t('dashboard:favoritesHistory.history.hideKeywordCloud') : t('dashboard:favoritesHistory.history.showKeywordCloud')}
          </Button>
          <Button
            variant="danger"
            size="sm"
            leftIcon={<Trash2 className="w-4 h-4" />}
            onClick={handleClearHistory}
            disabled={totalRecords === 0}
          >
            {t('dashboard:favoritesHistory.history.clear')}
          </Button>
        </div>
      </div>

      {/* 统计小卡 */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[
          { label: t('dashboard:favoritesHistory.history.statsTotalRecords'), value: totalRecords, color: 'from-primary-500 to-primary-600' },
          { label: t('dashboard:favoritesHistory.history.statsTodaySearches'), value: todayCount, color: 'from-accent-500 to-accent-600' },
          { label: t('dashboard:favoritesHistory.history.statsUniqueKeywords'), value: uniqueKeywords, color: 'from-success-500 to-emerald-600' },
          { label: t('dashboard:favoritesHistory.history.statsActiveDays'), value: activeDays, color: 'from-warning-500 to-orange-600' },
        ].map(stat => (
          <div key={stat.label} className="flex items-center gap-3 p-3 bg-surface-50 dark:bg-surface-800/60 rounded-xl border border-surface-200/50 dark:border-surface-700/30">
            <div className={`w-2 h-8 rounded-full bg-gradient-to-b ${stat.color} flex-shrink-0`} />
            <div>
              <p className="text-xs text-surface-500 dark:text-surface-400">{stat.label}</p>
              <p className="text-lg font-bold text-surface-900 dark:text-surface-100">{stat.value}</p>
            </div>
          </div>
        ))}
      </div>

      {/* 关键词云 */}
      {showKeywordCloud && topKeywords.length > 0 && (
        <Card className="p-5 border-surface-200/50 dark:border-surface-700/50 shadow-lg">
          <div className="flex items-center gap-2 mb-3">
            <Tag className="w-4 h-4 text-surface-400" />
            <h3 className="text-sm font-semibold text-surface-700 dark:text-surface-300">{t('dashboard:favoritesHistory.history.hotKeywords')}</h3>
            <Badge variant="outline" className="ml-auto text-xs">{t('dashboard:favoritesHistory.history.keywordsCount', { count: topKeywords.length })}</Badge>
          </div>
          <div className="flex flex-wrap gap-2">
            {topKeywords.map(({ keyword, count }) => {
              const max = topKeywords[0].count;
              const min = topKeywords[topKeywords.length - 1].count;
              const ratio = max === min ? 0.5 : (count - min) / (max - min);
              const size = 11 + Math.round(ratio * 12);
              return (
                <button
                  key={keyword}
                  onClick={() => goSearch(keyword)}
                  className="px-2.5 py-1 rounded-full bg-surface-100 dark:bg-surface-800 text-primary-600 dark:text-primary-400 hover:bg-primary-50 dark:hover:bg-primary-900/30 border border-surface-200 dark:border-surface-700 hover:border-primary-300 dark:hover:border-primary-700 transition-all"
                  style={{ fontSize: size }}
                  title={t('dashboard:favoritesHistory.history.searchCountTitle', { count })}
                >
                  {keyword}
                </button>
              );
            })}
          </div>
        </Card>
      )}

      <Card className="p-5 border-surface-200/50 dark:border-surface-700/50 shadow-lg">
        <div className="flex flex-col sm:flex-row gap-4">
          <div className="flex-1">
            <Input
              placeholder={t('dashboard:favoritesHistory.history.searchPlaceholder')}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              leftIcon={<Search className="w-5 h-5" />}
              fullWidth
            />
          </div>
          <div className="flex gap-3">
            <select
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value as 'all' | 'today' | 'week' | 'month')}
              className="px-4 py-2 rounded-lg border border-surface-300 dark:border-surface-600 bg-white dark:bg-surface-800 text-surface-900 dark:text-surface-100 focus:ring-2 focus:ring-primary-500"
            >
              <option value="all">{t('dashboard:favoritesHistory.history.dateFilterAll')}</option>
              <option value="today">{t('dashboard:favoritesHistory.history.dateFilterToday')}</option>
              <option value="week">{t('dashboard:favoritesHistory.history.dateFilterWeek')}</option>
              <option value="month">{t('dashboard:favoritesHistory.history.dateFilterMonth')}</option>
            </select>
          </div>
        </div>
      </Card>

      {selectedItems.size > 0 && (
        <Card className="p-4 bg-gradient-to-r from-error-50 to-error-100/50 dark:from-error-900/20 dark:to-error-800/20 border-error-200 dark:border-error-800 shadow-lg">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-error-700 dark:text-error-300">
              {t('dashboard:favoritesHistory.history.selected', { count: selectedItems.size })}
            </span>
            <div className="flex gap-2">
              <Button
                variant="danger"
                size="sm"
                onClick={handleBatchDelete}
                leftIcon={<Trash2 className="w-4 h-4" />}
              >
                {t('dashboard:favoritesHistory.history.batchDelete')}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setSelectedItems(new Set())}
              >
                {t('dashboard:favoritesHistory.history.cancelSelection')}
              </Button>
            </div>
          </div>
        </Card>
      )}

      {Object.keys(groupedHistory).length > 0 ? (
        <div className="space-y-6">
          {Object.entries(groupedHistory).map(([date, items]) => (
            <div key={date}>
              <h3 className="text-sm font-medium text-surface-500 dark:text-surface-400 mb-3 flex items-center gap-2">
                <Calendar className="w-4 h-4" />
                {new Date(date).toLocaleDateString(i18n.language, { 
                  weekday: 'long', 
                  year: 'numeric', 
                  month: 'long', 
                  day: 'numeric' 
                })}
              </h3>
              <Card className="divide-y divide-surface-200 dark:divide-surface-700 border-surface-200/50 dark:border-surface-700/50 shadow-lg overflow-hidden">
                {items.map(item => (
                  <div
                    key={item.id}
                    className="flex flex-col gap-3 p-4 hover:bg-surface-50 dark:hover:bg-surface-800/50 transition-colors"
                  >
                    <div className="flex flex-wrap items-center gap-3 sm:flex-nowrap sm:gap-4">
                      {/* 16px 复选框外面套 44px 命中区，触屏可点 */}
                      <label className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center">
                        <input
                          type="checkbox"
                          checked={selectedItems.has(item.id)}
                          onChange={() => handleSelectItem(item.id)}
                          className="h-4 w-4 rounded border-surface-300 dark:border-surface-600"
                        />
                      </label>
                      {item.cover ? (
                        <ProxyImage
                          src={getProxyImageUrl(resolveUrl(item.cover, 'https://www.javbus.com'))}
                          alt={item.title || item.query}
                          className="h-20 w-28 shrink-0 rounded-md object-contain sm:h-24 sm:w-36"
                        />
                      ) : (
                        <div className="flex h-20 w-28 shrink-0 items-center justify-center rounded-md bg-surface-100 text-surface-400 sm:h-24 sm:w-36 dark:bg-surface-800">
                          <Search className="h-4 w-4" />
                        </div>
                      )}
                      <div className="ml-auto flex items-center gap-2 shrink-0 sm:order-last sm:ml-0">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => handleDeleteItem(item.id)}
                          className="text-error-500 hover:text-error-600 hover:bg-error-50 dark:hover:bg-error-900/20"
                        >
                          <Trash2 className="w-4 h-4" />
                        </Button>
                      </div>
                      {/* 移动端整行独占：封面单独一行，标题换行独立展示 */}
                      <div className="w-full min-w-0 sm:w-auto sm:flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          {item.code && (
                            <span className="hidden text-xs font-bold text-primary-600 dark:text-primary-400 bg-primary-50 dark:bg-primary-900/30 px-1.5 py-0.5 rounded flex-shrink-0 max-w-[12rem] truncate sm:block" title={item.code}>
                              {item.code}
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => setDetail({ type: item.source, code: item.code, title: item.title || item.query })}
                            className="block w-full text-left font-medium text-surface-900 hover:text-primary-600 dark:text-surface-100 dark:hover:text-primary-300 sm:inline sm:w-auto"
                          >
                            {item.title || item.query}
                          </button>
                        </div>
                        <div className="flex items-center gap-x-3 gap-y-1 text-sm text-surface-500 dark:text-surface-400 mt-1 flex-wrap">
                          {item.code && (
                            <span className="text-xs font-bold text-primary-600 dark:text-primary-400 bg-primary-50 dark:bg-primary-900/30 px-1.5 py-0.5 rounded flex-shrink-0 max-w-[12rem] truncate sm:hidden" title={item.code}>
                              {item.code}
                            </span>
                          )}
                          <span>{formatDate(item.createdAt)}</span>
                          {item.resultsCount !== undefined && (
                            <span className="px-2 py-0.5 bg-surface-100 dark:bg-surface-800 rounded">
                              {t('dashboard:favoritesHistory.history.resultsCount', { count: item.resultsCount })}
                            </span>
                          )}
                          {item.source && (
                            <Badge variant="outline">{item.source}</Badge>
                          )}
                        </div>
                      </div>
                    </div>

                    {(item.subtitle || item.actors || item.duration || item.releaseDate || item.publisher || item.tags) && (
                      <div className="space-y-1.5 pl-0 sm:pl-10">
                        {item.subtitle && (
                          <p className="text-xs text-surface-500 truncate">{item.subtitle}</p>
                        )}
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                          {item.actors && (
                            <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                              <User className="w-2.5 h-2.5" />
                              {item.actors}
                            </span>
                          )}
                          {item.duration && (
                            <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400">
                              <Clock className="w-2.5 h-2.5" />
                              {t('dashboard:favoritesHistory.history.durationMin', { value: item.duration })}
                            </span>
                          )}
                          {item.releaseDate && (
                            <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400">
                              <Calendar className="w-2.5 h-2.5" />
                              {item.releaseDate}
                            </span>
                          )}
                          {item.publisher && (
                            <span className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-400">
                              <Building2 className="w-2.5 h-2.5" />
                              {item.publisher}
                            </span>
                          )}
                        </div>
                        {item.tags && (
                          <div className="flex items-center gap-1 flex-wrap mt-1">
                            {item.tags.split(',').slice(0, 4).map((tag, i) => (
                              <span key={i} className="text-xs px-1.5 py-0.5 rounded bg-surface-100 dark:bg-surface-700 text-surface-600 dark:text-surface-300">
                                {tag.trim()}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </Card>
            </div>
          ))}
          <Pagination
            page={page}
            totalPages={totalPages}
            onChange={setPage}
            prevLabel={t('search:favorites.prevPage')}
            nextLabel={t('search:favorites.nextPage')}
          />
        </div>
      ) : (
        <EmptyState
          icon={<Clock className="w-12 h-12" />}
          title={t('dashboard:favoritesHistory.history.emptyTitle')}
          description={t('dashboard:favoritesHistory.history.emptyDesc')}
        />
      )}

      <LibraryDetailModal
        target={detail}
        onClose={() => setDetail(null)}
        onSearch={goSearch}
        onActressClick={(name) => { setDetail(null); goActress(name); }}
      />
    </div>
  );
};
