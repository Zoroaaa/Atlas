import React, { useEffect, useMemo, useState } from 'react';
import { clsx } from 'clsx';
import { BookOpen, ExternalLink, Heart, RefreshCw, Download, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { FavoriteRef } from '@/types';
import type { NovelItem } from '@/types/search';
import { getProxyImageUrl } from '@/utils/imageProxy';
import { convertToProxyUrl } from '@/services/proxy';
import { isSameFavoriteUrl } from '@/utils/favoriteUrl';
import { sizeToBytes } from '@/utils/size';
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

const NOVEL_SORT_VALUES = ['default', 'year', 'size', 'title'] as const;
type NovelSort = (typeof NOVEL_SORT_VALUES)[number];
const NOVEL_FORMAT_VALUES = ['all', 'PDF', 'EPUB', 'MOBI', 'TXT', 'AZW3'] as const;
type NovelFormatFilter = (typeof NOVEL_FORMAT_VALUES)[number];

interface NovelEnrichedData {
  resultType: 'novel';
  keyword: string;
  page: number;
  total: number;
  hasMore?: boolean;
  errors: Record<string, string | null>;
  novels: NovelItem[];
}

const formatTone = (format: string): ChipTone => {
  const value = format.toUpperCase();
  if (value === 'PDF') return 'danger';
  if (value === 'EPUB') return 'warning';
  if (value === 'MOBI') return 'primary';
  return 'neutral';
};

const NovelItemCard: React.FC<{
  item: NovelItem;
  isAuthenticated: boolean;
  isFavorited: boolean;
  isProxyEnabled: boolean;
  onToggleFavorite: (item: NovelItem) => void;
}> = ({ item, isAuthenticated, isFavorited, isProxyEnabled, onToggleFavorite }) => {
  const { t } = useTranslation(['search']);
  const [descExpanded, setDescExpanded] = useState(false);
  const toLink = (url: string) => (isProxyEnabled ? convertToProxyUrl(url) : url);
  // 源站详情与 txt 下载是两种行为：站点页用于查看，detailUrl 是文件本体
  const siteLink = toLink(item.siteUrl || item.detailUrl);
  const downloadLink = item.detailUrl && item.detailUrl !== item.siteUrl ? toLink(item.detailUrl) : '';

  const authorLine = [item.author, item.publisher, item.category].filter(Boolean).join(' · ');

  return (
    <MediaCard
      cover={item.cover ? getProxyImageUrl(item.cover) : undefined}
      coverFallback={<BookOpen className="h-5 w-5" />}
      href={siteLink}
      title={item.title}
      badges={
        <>
          {item.format ? <Chip tone={formatTone(item.format)} size="xs">{item.format}</Chip> : null}
          {item.size ? <Chip tone="neutral" size="xs">{item.size}</Chip> : null}
          {item.year ? <Chip tone="neutral" size="xs">{item.year}</Chip> : null}
          {item.language ? <Chip tone="success" size="xs">{item.language}</Chip> : null}
          {item.source === '奇书网' ? <Chip tone="warning" size="xs">{t('search:novel.sourceQishu')}</Chip> : null}
          {item.source === '笔趣阁' ? <Chip tone="primary" size="xs">{t('search:novel.sourceBiquge')}</Chip> : null}
          {isProxyEnabled ? (
            <Chip tone="proxy" size="xs">
              <ShieldCheck className="h-2.5 w-2.5" />
              {t('search:novel.proxyAccessible')}
            </Chip>
          ) : null}
        </>
      }
      meta={authorLine || undefined}
      description={!descExpanded ? item.description : undefined}
      footer={
        item.description && item.description.length > 80 ? (
          <div>
            {descExpanded ? (
              <p className="text-[11px] leading-relaxed text-surface-500">{item.description}</p>
            ) : null}
            <button
              type="button"
              onClick={() => setDescExpanded((value) => !value)}
              className="mt-0.5 text-[10px] text-primary-500 hover:underline"
            >
              {descExpanded ? t('search:novel.collapse') : t('search:novel.expandAll')}
            </button>
          </div>
        ) : undefined
      }
      actions={
        <>
          {isAuthenticated ? (
            <IconAction
              icon={<Heart className={`h-3.5 w-3.5 ${isFavorited ? 'fill-current' : ''}`} />}
              label={t('search:novel.favorite')}
              tone={isFavorited ? 'danger' : 'default'}
              onClick={() => onToggleFavorite(item)}
            />
      
          ) : null}
          <div className="flex flex-col items-stretch gap-0.5">
            <a
              href={siteLink}
              target="_blank"
              rel="noopener noreferrer"
              title={t('search:novel.viewSourceHint')}
              className="flex h-7 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-[11px] text-surface-500 transition-colors hover:bg-primary-50 hover:text-primary-500 dark:hover:bg-primary-900/20"
            >
              <ExternalLink className="h-3.5 w-3.5 shrink-0" />
              {t('search:novel.viewSource')}
            </a>
            {downloadLink ? (
              <a
                href={downloadLink}
                target="_blank"
                rel="noopener noreferrer"
                title={t('search:novel.downloadTxtHint')}
                className="flex h-7 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-[11px] font-medium text-primary-600 transition-colors hover:bg-primary-50 dark:text-primary-400 dark:hover:bg-primary-900/20"
              >
                <Download className="h-3.5 w-3.5 shrink-0" />
                {t('search:novel.downloadTxt')}
              </a>
            ) : null}
            {/* 跨站合并后另一站的下载入口必须露出来，否则用户只看到「条数变少」 */}
            {(item.mirrors ?? []).slice(0, 3).map((mirror, index) => (
              <a
                key={`${mirror.source}-${index}`}
                href={toLink(mirror.detailUrl)}
                target="_blank"
                rel="noopener noreferrer"
                title={t('search:novel.downloadFromHint', { source: mirror.source })}
                className="flex h-7 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-[11px] text-surface-500 transition-colors hover:bg-primary-50 hover:text-primary-500 dark:hover:bg-primary-900/20"
              >
                <Download className="h-3.5 w-3.5 shrink-0" />
                {t('search:novel.downloadFrom', { source: mirror.source })}
              </a>
            ))}
          </div>
        </>
      }
    />
  );
};

interface NovelSearchResultPanelProps {
  data: NovelEnrichedData;
  isAuthenticated?: boolean;
  isProxyEnabled?: boolean;
  favorites?: FavoriteRef[];
  onRefresh?: () => void;
  onPageChange?: (page: number) => void;
  onToggleFavorite?: (item: NovelItem) => void;
  onLoginRequired?: () => void;
}

export const NovelSearchResultPanel: React.FC<NovelSearchResultPanelProps> = ({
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
  const [sourceFilter, setSourceFilter] = useState<string>('all');
  const PAGE_SIZE = 10;
  // 稳定引用，避免 useMemo 依赖在每次渲染都变化
  const list = useMemo(() => data.novels ?? [], [data.novels]);
  const { sort, filter: formatFilter, setSort, setFilter } = useResultControls<NovelSort, NovelFormatFilter>({
    sortValues: NOVEL_SORT_VALUES,
    defaultSort: 'default',
    filterValues: NOVEL_FORMAT_VALUES,
    defaultFilter: 'all',
  });

  // 换关键词后重置本地分页，避免停留在上一批数据的页码
  useEffect(() => {
    setLocalPage(1);
  }, [data.keyword, data.page]);

  useEffect(() => {
    setSourceFilter('all');
  }, [data.keyword, data.page]);

  // 排序/筛选变化后回到第一页（不触发搜索，仅重排当前结果集）
  useEffect(() => {
    setLocalPage(1);
  }, [sort, formatFilter, sourceFilter]);

  const formatCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    list.forEach((item) => {
      const format = item.format?.toUpperCase();
      if (format) counts[format] = (counts[format] || 0) + 1;
    });
    return counts;
  }, [list]);

  const sourceCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    list.forEach((item) => {
      if (item.source) counts[item.source] = (counts[item.source] || 0) + 1;
    });
    return counts;
  }, [list]);
  const sourceEntries = useMemo(() => Object.entries(sourceCounts), [sourceCounts]);

  const processed = useMemo(() => {
    const byFormat = formatFilter === 'all' ? list : list.filter((item) => item.format?.toUpperCase() === formatFilter);
    const filtered = sourceFilter === 'all' ? byFormat : byFormat.filter((item) => item.source === sourceFilter);


    const sorted = [...filtered];
    switch (sort) {
      case 'year':
        sorted.sort((a, b) => (parseInt(b.year || '0', 10) || 0) - (parseInt(a.year || '0', 10) || 0));
        break;
      case 'size':
        sorted.sort((a, b) => sizeToBytes(b.size) - sizeToBytes(a.size));
        break;
      case 'title':
        sorted.sort((a, b) => a.title.localeCompare(b.title));
        break;
      default:
        break;
    }
    return sorted;
  }, [list, sort, formatFilter, sourceFilter]);

  const totalPages = Math.max(1, Math.ceil(processed.length / PAGE_SIZE));
  const paged = processed.slice((localPage - 1) * PAGE_SIZE, localPage * PAGE_SIZE);
  const isFavorited = (detailUrl: string) => favorites.some((favorite) => isSameFavoriteUrl(favorite.url, detailUrl));
  const zxcsError = data.errors?.zxcs;
  const qishuError = data.errors?.qishu;
  const bqzwxError = data.errors?.bqzwx;

  return (
    <ResultPanelShell
      summary={t('search:novel.totalResults', { count: data.total })}
      actions={
        <>
          <ShareToCommunityButton
            postData={{
              postType: 'novel',
              title: data.novels[0]?.title || data.keyword,
              coverImage: data.novels[0]?.cover ? getProxyImageUrl(data.novels[0].cover) : '',
              contentData: JSON.stringify({ keyword: data.keyword, novels: data.novels }),
            }}
            isAuthenticated={isAuthenticated}
            onLoginRequired={onLoginRequired}
            size="small"
          />
    
          {onRefresh ? (
            <IconAction icon={<RefreshCw className="h-3.5 w-3.5" />} label={t('search:novel.refresh')} onClick={onRefresh} />
          ) : null}
        </>
      }
      notices={
        <>
          {zxcsError ? <Notice tone="warning" className="mb-3">{t('search:novel.zxcsError', { error: zxcsError })}</Notice> : null}
          {qishuError ? <Notice tone="warning" className="mb-3">{t('search:novel.qishuError', { error: qishuError })}</Notice> : null}
          {bqzwxError ? <Notice tone="warning" className="mb-3">{t('search:novel.bqzwxError', { error: bqzwxError })}</Notice> : null}
        </>
      }
      isEmpty={list.length === 0 && !zxcsError && !qishuError && !bqzwxError}
      empty={<EmptyBlock icon={<BookOpen className="h-7 w-7" />} title={t('search:novel.empty')} className="bg-transparent" />}
      pagination={{
        page: localPage,
        totalPages,
        onChange: setLocalPage,
        prevLabel: t('search:novel.prevPage'),
        nextLabel: t('search:novel.nextPage'),
      }}
      onLoadMore={onPageChange && data.hasMore ? () => onPageChange(data.page + 1) : undefined}
      loadMoreLabel={t('search:novel.loadMore')}
    >
      <GroupedFilterBar
        className="!px-0 !pb-3"
        sortLabel={t('search:novel.sort')}
        sortOptions={[
          { value: 'default', label: t('search:novel.sortDefault') },
          { value: 'year', label: t('search:novel.sortByYear') },
          { value: 'size', label: t('search:novel.sortBySize') },
          { value: 'title', label: t('search:novel.sortByTitle') },
        ]}
        sortValue={sort}
        onSortChange={(value) => setSort(value as NovelSort)}
        filterLabel={t('search:novel.formatFilter')}
        filterOptions={[
          { value: 'all', label: t('search:novel.all'), count: list.length },
          ...NOVEL_FORMAT_VALUES
            .filter((value) => value !== 'all' && formatCounts[value])
            .map((value) => ({ value, label: value, count: formatCounts[value] })),
        ]}
        filterValue={formatFilter}
        onFilterChange={(value) => setFilter(value as NovelFormatFilter)} />
      {sourceEntries.length > 1 ? (
        <div className="mb-3 flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSourceFilter('all')}
            aria-pressed={sourceFilter === 'all'}
            className={clsx(
              'rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
              sourceFilter === 'all'
                ? 'border-primary-500 bg-primary-50 text-primary-700 dark:border-primary-500/70 dark:bg-primary-900/30 dark:text-primary-300'
                : 'border-surface-200 bg-white text-surface-600 hover:border-surface-300 dark:border-surface-700 dark:bg-surface-900 dark:text-surface-300'
            )}
          >
            {t('search:novel.all')} ({list.length})
          </button>
          {sourceEntries.map(([sourceName, count]) => (
            <button
              key={sourceName}
              type="button"
              onClick={() => setSourceFilter(sourceName)}
              aria-pressed={sourceFilter === sourceName}
              className={clsx(
                'rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
                sourceFilter === sourceName
                  ? 'border-primary-500 bg-primary-50 text-primary-700 dark:border-primary-500/70 dark:bg-primary-900/30 dark:text-primary-300'
                  : 'border-surface-200 bg-white text-surface-600 hover:border-surface-300 dark:border-surface-700 dark:bg-surface-900 dark:text-surface-300'
              )}
            >
              {sourceName} ({count})
            </button>
          ))}
        </div>
      ) : null}


      {processed.length === 0 ? (
        <p className="py-6 text-center text-xs text-surface-500">{t('search:novel.empty')}</p>
      ) : (
      <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {paged.map((item) => (
          <NovelItemCard
            key={item.id}
            item={item}
            isAuthenticated={isAuthenticated}
            isFavorited={isFavorited(item.detailUrl)}
            isProxyEnabled={isProxyEnabled}
            onToggleFavorite={(novel) => onToggleFavorite?.(novel)}
          />
    
        ))}
      </div>
      )}
    </ResultPanelShell>
  );
};
