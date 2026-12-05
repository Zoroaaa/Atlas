/**
 * JAV 标签面板：个人推荐标签与全部标签双 tab，点标签在原地展开作品。
 *
 * 推荐标签来自收藏/历史画像；全部标签来自本地库聚合，按作品数倒序分页。
 * layout=page 时作为独立页面渲染，不套面板外壳。
 */
import React, { useEffect, useState } from 'react';
import { Tags, RefreshCw, Loader2, ChevronDown, ChevronRight, Film } from 'lucide-react';
import { clsx } from 'clsx';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '@/stores';
import { useGenreRecommendations, useGenreWorks, useJavTagStats } from '@/hooks';
import { getProxyImageUrl } from '@/utils/imageProxy';
import {
  PanelSection,
  PanelHeader,
  MediaCard,
  Chip,
  CountBadge,
  IconAction,
  Segmented,
  Pagination,
} from '@/components/workbench';
import { Tooltip } from '@/components/ui';
import { pageActionClass } from './JavRankingsPanel';
import type { GenreRecTag, JavTagStat } from '@/types';
import { JAV_TAGS_PAGE_SIZE } from '@/types';

interface JavGenrePanelProps {
  onCodeClick: (code: string) => void;
  /** page：作为独立页面内容渲染，不显示折叠头与面板外壳 */
  layout?: 'panel' | 'page';
}

type GenreTab = 'recommend' | 'all';
type ActiveTag = Pick<GenreRecTag, 'key' | 'name' | 'section'>;

function SkeletonCard() {
  return (
    <div className="overflow-hidden rounded-[10px] bg-surface-50/60 p-2.5 dark:bg-surface-900/40">
      <div className="skeleton aspect-[3/2] w-full" />
      <div className="skeleton mt-2 h-3 w-4/5" />
    </div>
  );
}

/** 标签卡：固定最小高度，避免长短标签挤压成参差不齐的小块 */
const TagCard: React.FC<{
  name: string;
  meta: string;
  active: boolean;
  onClick: () => void;
}> = ({ name, meta, active, onClick }) => (
  <button
    type="button"
    aria-pressed={active}
    onClick={onClick}
    className={clsx(
      'flex min-h-[72px] flex-col justify-between gap-2 rounded-xl border px-3 py-2.5 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500',
      active
        ? 'border-primary-500 bg-primary-50/70 ring-1 ring-primary-500 dark:border-primary-400 dark:bg-primary-500/10'
        : 'border-surface-200 bg-white hover:border-primary-300 hover:bg-surface-50 dark:border-surface-800 dark:bg-surface-900/40 dark:hover:border-primary-500/60 dark:hover:bg-surface-800/60'
    )}
  >
    <span className="line-clamp-2 text-[13px] font-semibold leading-snug text-surface-800 dark:text-surface-100">
      {name}
    </span>
    <span className="type-micro font-medium text-surface-400">{meta}</span>
  </button>
);

function TagGridSkeleton({ count }: { count: number }) {
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5" aria-hidden="true">
      {Array.from({ length: count }).map((_, index) => (
        <div key={index} className="skeleton min-h-[72px] rounded-xl" />
      ))}
    </div>
  );
}

const tagGridClass = 'grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5';

export const JavGenrePanel: React.FC<JavGenrePanelProps> = ({ onCodeClick, layout = 'panel' }) => {
  const { t } = useTranslation(['jav']);
  const { isAuthenticated } = useAuthStore();
  const [expanded, setExpanded] = useState(true);
  const [tab, setTab] = useState<GenreTab>(isAuthenticated ? 'recommend' : 'all');
  const [tagPage, setTagPage] = useState(1);
  const [activeTag, setActiveTag] = useState<ActiveTag | null>(null);

  const tagsQuery = useGenreRecommendations();
  const allTagsQuery = useJavTagStats(tagPage, tab === 'all');
  const worksQuery = useGenreWorks(activeTag?.key ?? null);

  // 切换 tab 时清空选择与分页，避免把推荐标签的作品区带到全部标签下
  useEffect(() => {
    setTagPage(1);
    setActiveTag(null);
  }, [tab]);

  const recommendedTags = tagsQuery.data?.tags ?? [];
  const allTags = allTagsQuery.data?.items ?? [];
  const allTotal = allTagsQuery.data?.total ?? 0;
  const totalTagPages = Math.max(1, Math.ceil(allTotal / JAV_TAGS_PAGE_SIZE));
  const isNewUser = tagsQuery.data?.isNewUser ?? false;

  // 全部标签数据变短导致页码越界时收敛到最后一页；加载中不收敛，避免把页码打回第一页
  useEffect(() => {
    if (!allTagsQuery.data) return;
    if (tagPage > totalTagPages) setTagPage(totalTagPages);
  }, [tagPage, totalTagPages, allTagsQuery.data]);

  const recommendUnavailable = !isAuthenticated
    || (recommendedTags.length === 0 && (tagsQuery.isError || !tagsQuery.isLoading));

  // 推荐不可用（未登录、词典为空或接口报错）时回落到「全部标签」，避免整块面板消失
  useEffect(() => {
    if (tab === 'recommend' && recommendUnavailable) {
      setTab('all');
    }
  }, [tab, recommendUnavailable]);

  const handleRefreshTags = () => {
    setActiveTag(null);
    tagsQuery.refresh();
  };

  const toggleTag = (tag: ActiveTag) => {
    setActiveTag((prev) => (prev?.key === tag.key ? null : tag));
  };

  const works = worksQuery.data;
  const noMore = Boolean(works) && works!.maxPage <= 1;

  // 作品区作为网格里的整行元素，紧跟在被点击标签后面渲染
  const worksPanel = activeTag ? (
    <div className="col-span-full border-t border-surface-100 pt-3 dark:border-surface-800/70">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Chip tone="primary" size="sm" truncate>{activeTag.name}</Chip>
          {noMore ? (
            <span className="type-micro shrink-0 text-surface-400">{t('jav:genreRec.noMore')}</span>
          ) : null}
        </div>
        <IconAction
          icon={worksQuery.isFetching
            ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
            : <RefreshCw className="h-3.5 w-3.5" />}
          label={t('jav:genreRec.refreshWorks')}
          onClick={worksQuery.refresh}
          disabled={worksQuery.isFetching || noMore}
        />
      </div>

      {worksQuery.isLoading ? (
        <div className={clsx('grid gap-3', layout === 'page' ? 'grid-cols-2 sm:grid-cols-4 lg:grid-cols-6' : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4')}>
          {Array.from({ length: layout === 'page' ? 20 : 8 }).map((_, index) => <SkeletonCard key={index} />)}
        </div>
      ) : worksQuery.isError ? (
        <p className="type-meta py-4 text-center">
          <button
            type="button"
            onClick={worksQuery.refresh}
            className="text-primary-600 hover:underline dark:text-primary-300"
          >
            {t('jav:genreRec.retry')}
          </button>
        </p>
      ) : (works?.items.length ?? 0) === 0 ? (
        <p className="type-meta py-4 text-center">{t('jav:genreRec.empty')}</p>
      ) : (
        <div className={clsx('grid gap-3', layout === 'page' ? 'grid-cols-2 sm:grid-cols-4 lg:grid-cols-6' : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4')}>
          {works!.items.map((item) => (
            <MediaCard
              key={item.code}
              orientation="tile"
              coverAspect="auto"
              cover={item.cover ? getProxyImageUrl(item.cover) : undefined}
              coverFallback={<Film className="h-6 w-6" />}
              title={item.title || item.code}
              badges={
                <>
                  <Chip tone="neutral" size="xs">{item.code}</Chip>
                  {item.isFavorite
                    ? <Chip tone="success" size="xs">{t('jav:genreRec.badgeFavorited')}</Chip>
                    : null}
                </>
              }
              meta={item.date ? <span className="truncate">{item.date}</span> : undefined}
              onSelect={() => onCodeClick(item.code)}
            />
          ))}
        </div>
      )}
    </div>
  ) : null;

  const content = (
    <div className={clsx(layout === 'page' ? '' : 'px-4 pb-4 sm:px-5 sm:pb-5')}>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Segmented
          value={tab}
          onChange={(value) => setTab(value as GenreTab)}
          ariaLabel={t('jav:genreRec.tabRecommend')}
          options={[
            ...(!recommendUnavailable ? [{ value: 'recommend', label: t('jav:genreRec.tabRecommend') }] : []),
            { value: 'all', label: t('jav:genreRec.tabAll') },
          ]}
        />
        {tab === 'recommend' ? (
          <button
            type="button"
            onClick={handleRefreshTags}
            disabled={tagsQuery.isFetching}
            className={clsx('ml-auto', pageActionClass)}
          >
            {tagsQuery.isFetching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            {t('jav:genreRec.refreshTags')}
          </button>
        ) : (
          <span className="ml-auto type-micro text-surface-400">
            {allTotal > 0 ? t('jav:genreRec.totalTags', { count: allTotal }) : null}
          </span>
        )}
      </div>

      {tab === 'recommend' ? (
        tagsQuery.isLoading ? (
          <TagGridSkeleton count={10} />
        ) : (
          <div className={tagGridClass} role="group" aria-label={t('jav:genreRec.title')}>
            {recommendedTags.map((tag) => (
              <React.Fragment key={tag.key}>
                <TagCard
                  name={tag.name}
                  active={activeTag?.key === tag.key}
                  meta={tag.source === 'personal' ? t('jav:genreRec.badgeFrequent') : t('jav:genreRec.introRandom')}
                  onClick={() => toggleTag(tag)}
                />
                {activeTag?.key === tag.key ? worksPanel : null}
              </React.Fragment>
            ))}
          </div>
        )
      ) : allTagsQuery.isLoading ? (
        <TagGridSkeleton count={12} />
      ) : allTagsQuery.isError ? (
        <p className="type-meta py-4 text-center">
          <button
            type="button"
            onClick={() => void allTagsQuery.refetch()}
            className="text-primary-600 hover:underline dark:text-primary-300"
          >
            {t('jav:genreRec.retry')}
          </button>
        </p>
      ) : allTags.length === 0 ? (
        <p className="type-meta py-4 text-center">{t('jav:genreRec.allTagsEmpty')}</p>
      ) : (
        <>
          <div className={tagGridClass}>
            {allTags.map((tag: JavTagStat) => (
              <React.Fragment key={tag.key}>
                <TagCard
                  name={tag.name}
                  active={activeTag?.key === tag.key}
                  meta={t('jav:genreRec.worksCount', { count: tag.works })}
                  onClick={() => toggleTag(tag)}
                />
                {activeTag?.key === tag.key ? worksPanel : null}
              </React.Fragment>
            ))}
          </div>
          <Pagination
            page={tagPage}
            totalPages={totalTagPages}
            onChange={(next) => {
              setTagPage(next);
              setActiveTag(null);
            }}
            prevLabel={t('jav:genreRec.prevPage')}
            nextLabel={t('jav:genreRec.nextPage')}
            totalLabel={t('jav:genreRec.totalTags', { count: allTotal })}
          />
        </>
      )}
    </div>
  );

  const headerCount = tab === 'recommend' ? recommendedTags.length : allTotal;

  if (layout === 'page') {
    return <div>{content}</div>;
  }

  return (
    <PanelSection>
      <PanelHeader
        icon={<Tags className="h-4 w-4" />}
        title={t('jav:genreRec.title')}
        count={headerCount > 0 ? <CountBadge>{headerCount}</CountBadge> : undefined}
        info={
          <Tooltip
            content={isNewUser ? t('jav:genreRec.introRandom') : t('jav:genreRec.intro')}
            label={t('jav:panelInfo.show')}
          />
        }
        onToggle={() => setExpanded((value) => !value)}
        expanded={expanded}
        ariaControls="main-jav-genres"
        actions={
          <>
            {tab === 'recommend' ? (
              <IconAction
                icon={tagsQuery.isFetching
                  ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  : <RefreshCw className="h-3.5 w-3.5" />}
                label={t('jav:genreRec.refreshTags')}
                onClick={handleRefreshTags}
                disabled={tagsQuery.isFetching}
              />
            ) : null}
            {expanded
              ? <ChevronDown className="h-4 w-4 text-surface-400" />
              : <ChevronRight className="h-4 w-4 text-surface-400" />}
          </>
        }
      />

      {expanded ? <div id="main-jav-genres">{content}</div> : null}
    </PanelSection>
  );
};
