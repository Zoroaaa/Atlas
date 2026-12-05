import React, { useEffect, useMemo, useState } from 'react';
import { BookOpen, ExternalLink, Heart, RefreshCw, ShieldCheck, Star, User } from 'lucide-react';
import { clsx } from 'clsx';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { FavoriteRef } from '@/types';
import { getProxyImageUrl } from '@/utils/imageProxy';
import { convertToProxyUrl } from '@/services/proxy';
import { isSameFavoriteUrl, mangaFavoriteUrl } from '@/utils/favoriteUrl';
import { ShareToCommunityButton } from '@/components/community';
import {
  MediaCard,
  Chip,
  Notice,
  EmptyBlock,
  IconAction,
  ResultPanelShell,
  GroupedFilterBar,
} from '@/components/workbench';
import type { ChipTone } from '@/components/workbench';
import { useResultControls } from '@/hooks/useResultControls';

const MANGA_SORT_VALUES = ['default', 'updated', 'rating', 'chapters', 'title'] as const;
type MangaSort = (typeof MANGA_SORT_VALUES)[number];
const MANGA_STATUS_VALUES = ['all', 'ongoing', 'completed', 'hiatus', 'cancelled'] as const;
type MangaStatusFilter = (typeof MANGA_STATUS_VALUES)[number];

interface MangaItem {
  id: string;
  title: string;
  cover: string;
  status: string;
  tags: string[];
  readableLanguages?: string[];
  chapterCount?: number;
  noChineseChapters?: boolean;
  lastUpdated?: string;
  officialLinks?: Array<{ label: string; url: string }>;
  year?: string;
  rating?: number;
  description?: string;
  author?: string;
  source?: 'mangadex' | 'mangaupdates';
  detailUrl?: string;
}
interface MangaEnrichedData {
  resultType: 'manga';
  keyword: string;
  page: number;
  total: number;
  hasMore?: boolean;
  errors: Record<string, string | null>;
  manga: MangaItem[];
}

const statusLabel = (t: TFunction, status: string) => {
  const map: Record<string, string> = {
    ongoing: t('search:manga.status.ongoing'),
    completed: t('search:manga.status.completed'),
    hiatus: t('search:manga.status.hiatus'),
    cancelled: t('search:manga.status.cancelled'),
  };
  return map[status] || status;
};

const statusTone = (status: string): ChipTone => (status === 'ongoing' ? 'success' : 'neutral');

interface MangaSearchResultPanelProps {
  data: MangaEnrichedData;
  isAuthenticated?: boolean;
  isProxyEnabled?: boolean;
  favorites?: FavoriteRef[];
  onRefresh?: () => void;
  onPageChange?: (page: number) => void;
  onToggleFavorite?: (item: MangaItem) => void;
  onLoginRequired?: () => void;
}

export const MangaSearchResultPanel: React.FC<MangaSearchResultPanelProps> = ({
  data,
  isAuthenticated = false,
  isProxyEnabled = false,
  favorites = [],
  onRefresh,
  onPageChange,
  onToggleFavorite,
  onLoginRequired,
}) => {
  const { t } = useTranslation(['search']);
  const [localPage, setLocalPage] = useState(1);
  const [chineseOnly, setChineseOnly] = useState(false);
  const PAGE_SIZE = 10;
  // 稳定引用，避免 useMemo 依赖在每次渲染都变化
  const list = useMemo(() => data.manga ?? [], [data.manga]);
  const { sort, filter: statusFilter, setSort, setFilter } = useResultControls<MangaSort, MangaStatusFilter>({
    sortValues: MANGA_SORT_VALUES,
    defaultSort: 'default',
    filterValues: MANGA_STATUS_VALUES,
    defaultFilter: 'all',
  });

  // 换关键词后重置本地分页，避免停留在上一批数据的页码
  useEffect(() => {
    setLocalPage(1);
  }, [data.keyword, data.page]);

  // 排序/筛选变化后回到第一页，避免页码与结果集错位（不触发搜索）
  useEffect(() => {
    setLocalPage(1);
  }, [sort, statusFilter, chineseOnly]);

  const statusCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    list.forEach((item) => { if (item.status) counts[item.status] = (counts[item.status] || 0) + 1; });
    return counts;
  }, [list]);

  const chineseCount = useMemo(
    () => list.filter((item) => item.noChineseChapters !== true).length,
    [list]
  );

  const processed = useMemo(() => {
    const byStatus = statusFilter === 'all' ? list : list.filter((item) => item.status === statusFilter);
    const filtered = chineseOnly ? byStatus.filter((item) => item.noChineseChapters !== true) : byStatus;
    const sorted = [...filtered];
    switch (sort) {
      case 'updated':
        sorted.sort((a, b) => (b.lastUpdated || '').localeCompare(a.lastUpdated || ''));
        break;
      case 'rating':
        sorted.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));
        break;
      case 'chapters':
        sorted.sort((a, b) => (b.chapterCount ?? 0) - (a.chapterCount ?? 0));
        break;
      case 'title':
        sorted.sort((a, b) => a.title.localeCompare(b.title));
        break;
      default:
        break;
    }
    return sorted;
  }, [list, sort, statusFilter, chineseOnly]);

  const totalPages = Math.max(1, Math.ceil(processed.length / PAGE_SIZE));
  const paged = processed.slice((localPage - 1) * PAGE_SIZE, localPage * PAGE_SIZE);
  const isFavorited = (id: string) => {
    const targetUrl = mangaFavoriteUrl(id);
    return favorites.some((favorite) => isSameFavoriteUrl(favorite.url, targetUrl));
  };
  const hasError = !!data.errors?.mangadex;

  return (
    <ResultPanelShell
      summary={t('search:manga.totalResults', { count: data.total })}
      actions={
        <>
          <ShareToCommunityButton
            postData={{
              postType: 'manga',
              title: data.manga[0]?.title || data.keyword,
              coverImage: data.manga[0]?.cover ? getProxyImageUrl(data.manga[0].cover) : '',
              contentData: JSON.stringify({ keyword: data.keyword, manga: data.manga }),
            }}
            isAuthenticated={isAuthenticated}
            onLoginRequired={onLoginRequired}
            size="small"
          />
          {onRefresh ? (
            <IconAction icon={<RefreshCw className="h-3.5 w-3.5" />} label={t('search:manga.refresh')} onClick={onRefresh} />
          ) : null}
        </>
      }
      notices={
        <>
          {hasError ? (
            <Notice tone="error" className="mb-3">{t('search:manga.mangadexError', { error: data.errors.mangadex })}</Notice>
          ) : null}
          {data.errors.mangaupdates ? (
            <Notice tone="error" className="mb-3">{t('search:manga.mangaupdatesError', { error: data.errors.mangaupdates })}</Notice>
          ) : null}
        </>
      }
      isEmpty={list.length === 0 && !hasError}
      empty={<EmptyBlock icon={<BookOpen className="h-7 w-7" />} title={t('search:manga.empty')} className="bg-transparent" />}
      pagination={{
        page: localPage,
        totalPages,
        onChange: setLocalPage,
        prevLabel: t('search:manga.prevPage'),
        nextLabel: t('search:manga.nextPage'),
      }}
      onLoadMore={onPageChange && data.hasMore && localPage >= totalPages ? () => onPageChange(data.page + 1) : undefined}
      loadMoreLabel={t('search:manga.loadMore')}
    >
      <GroupedFilterBar
        className="!px-0 !pb-3"
        sortLabel={t('search:manga.sort')}
        sortOptions={[
          { value: 'default', label: t('search:manga.sortDefault') },
          { value: 'updated', label: t('search:manga.sortByUpdated') },
          { value: 'rating', label: t('search:manga.sortByRating') },
          { value: 'chapters', label: t('search:manga.sortByChapters') },
          { value: 'title', label: t('search:manga.sortByTitle') },
        ]}
        sortValue={sort}
        onSortChange={(value) => setSort(value as MangaSort)}
        filterLabel={t('search:manga.statusFilter')}
        filterOptions={[
          { value: 'all', label: t('search:manga.all'), count: list.length },
          ...MANGA_STATUS_VALUES
            .filter((value) => value !== 'all' && statusCounts[value])
            .map((value) => ({ value, label: statusLabel(t, value), count: statusCounts[value] })),
        ]}
        filterValue={statusFilter}
        onFilterChange={(value) => setFilter(value as MangaStatusFilter)}
      />

      {list.some((item) => item.noChineseChapters === true) && chineseCount > 0 ? (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setChineseOnly((prev) => !prev)}
            aria-pressed={chineseOnly}
            className={clsx(
              'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
              chineseOnly
                ? 'border-primary-500 bg-primary-50 text-primary-700 dark:border-primary-500/70 dark:bg-primary-900/30 dark:text-primary-300'
                : 'border-surface-200 bg-white text-surface-600 hover:border-surface-300 dark:border-surface-700 dark:bg-surface-900 dark:text-surface-300'
            )}
          >
            <span>{t('search:manga.chineseOnly')}</span>
            <span className="opacity-70">({chineseCount})</span>
          </button>
        </div>
      ) : null}

      {processed.length === 0 ? (
        <p className="py-6 text-center text-xs text-surface-500">{t('search:manga.empty')}</p>
      ) : (
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {paged.map((item) => {
          const mangaUrl = item.detailUrl || `https://mangadex.org/title/${item.id}`;
          const href = isProxyEnabled ? convertToProxyUrl(mangaUrl) : mangaUrl;
          return (
            <MediaCard
              key={item.id}
              cover={item.cover ? getProxyImageUrl(item.cover) : undefined}
              coverFallback={<BookOpen className="h-5 w-5" />}
              href={href}
              title={item.title}
              description={item.description}
              badges={
                <>
                  {item.status ? <Chip tone={statusTone(item.status)} size="xs">{statusLabel(t, item.status)}</Chip> : null}
                  {item.year ? <Chip tone="neutral" size="xs">{item.year}</Chip> : null}
                  {typeof item.rating === 'number' && item.rating > 0 ? (
                    <span className="inline-flex items-center gap-0.5 text-[10px] text-warning-500">
                      <Star className="h-2.5 w-2.5 fill-current" />{item.rating.toFixed(1)}
                    </span>
                  ) : null}
                  {item.source === 'mangaupdates' ? <Chip tone="source" size="xs">MangaUpdates</Chip> : null}
                  {/* 没有中文译本是最常见的「点进去空手而归」，必须提前告知 */}
                  {item.noChineseChapters === true ? (
                    <Chip tone="warning" size="xs">{t('search:manga.noChinese')}</Chip>
                  ) : null}
                  {item.readableLanguages && item.readableLanguages.length > 0 && item.noChineseChapters !== true ? (
                    <Chip tone="neutral" size="xs">
                      {item.readableLanguages.slice(0, 3).join('/')}
                      {item.readableLanguages.length > 3 ? `+${item.readableLanguages.length - 3}` : ''}
                    </Chip>
                  ) : null}
                  {isProxyEnabled ? (
                    <Chip tone="proxy" size="xs">
                      <ShieldCheck className="h-2.5 w-2.5" />
                      {t('search:manga.proxyAccessible')}
                    </Chip>
                  ) : null}
                </>
              }
              meta={[
                item.author ? <span key="author" className="inline-flex items-center gap-1"><User className="h-2.5 w-2.5" />{item.author}</span> : null,
                item.tags.length > 0 ? item.tags.slice(0, 3).join(' · ') : null,
              ].filter(Boolean) as React.ReactNode[]}
              actions={
                <>
                  {isAuthenticated ? (
                    <IconAction
                      icon={<Heart className={`h-3.5 w-3.5 ${isFavorited(item.id) ? 'fill-current' : ''}`} />}
                      label={t('search:manga.favorite')}
                      tone={isFavorited(item.id) ? 'danger' : 'default'}
                      onClick={() => onToggleFavorite?.(item)}
                    />
                  ) : null}
                  <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={t('search:manga.refresh')}
                    className="flex h-8 w-8 items-center justify-center rounded-lg text-surface-400 transition-colors hover:bg-primary-50 hover:text-primary-500 dark:hover:bg-primary-900/20"
                    onClick={(event) => event.stopPropagation()}
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                </>
              }
            />
          );
        })}
      </div>
      )}
    </ResultPanelShell>
  );
};
