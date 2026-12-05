/**
 * 女优面板：热门女优 / 全部女优双 tab，点击女优原地展开作品，不再跳转搜索。
 *
 * 热门榜来自站内热度聚合；全部女优来自本地库 actors 聚合，按作品数倒序分页。
 * layout=page 时作为独立页面渲染，不套面板外壳。
 */
import React, { useEffect, useState } from 'react';
import { RefreshCw, Loader2, ChevronDown, ChevronRight, Flame, Users } from 'lucide-react';
import { clsx } from 'clsx';
import { useTranslation } from 'react-i18next';
import { useActresses, useAllActresses } from '@/hooks';
import { JAV_ACTRESSES_DISPLAY, JAV_ACTRESSES_PAGE_SIZE } from '@/types';
import { FollowButton } from '@/components/follow/FollowButton';
import {
  PanelSection,
  PanelHeader,
  IconAction,
  CountBadge,
  Segmented,
  Pagination,
} from '@/components/workbench';
import { Tooltip, ProxyImage } from '@/components/ui';
import { normalizeImageUrl } from '@/utils/imageProxy';
import { pageActionClass } from './JavRankingsPanel';
import { ActressDetailPanel } from './ActressDetailPanel';

interface ActressesPanelProps {
  onCodeClick: (code: string) => void;
  /** page：作为独立页面内容渲染，不显示折叠头与面板外壳 */
  layout?: 'panel' | 'page';
}

interface ActressRowData {
  name: string;
  cover?: string;
  works: number;
  followers?: number;
}

const listClass = 'grid';

export const ActressesPanel: React.FC<ActressesPanelProps> = ({ onCodeClick, layout = 'panel' }) => {
  const { t } = useTranslation(['jav']);
  const [tab, setTab] = useState<'hot' | 'all'>('hot');
  const [expanded, setExpanded] = useState(true);
  const [activeName, setActiveName] = useState<string | null>(null);
  const [allPage, setAllPage] = useState(1);

  const hotQuery = useActresses();
  const allQuery = useAllActresses(allPage, tab === 'all');

  const hotItems = (hotQuery.data?.items ?? []).slice(0, JAV_ACTRESSES_DISPLAY);
  const allItems = allQuery.data?.items ?? [];
  const allTotal = allQuery.data?.total ?? 0;
  const allTotalPages = Math.max(1, Math.ceil(allTotal / JAV_ACTRESSES_PAGE_SIZE));

  // 切换 tab 时收起展开区并回到第一页
  useEffect(() => {
    setActiveName(null);
    setAllPage(1);
  }, [tab]);
  useEffect(() => {
    if (!allQuery.data) return;
    if (allPage > allTotalPages) setAllPage(allTotalPages);
  }, [allPage, allTotalPages, allQuery.data]);

  const renderRow = (actress: ActressRowData, rank: number, worksKey: 'works' | 'totalWorks') => {
    const active = activeName === actress.name;
    return (
      <div
        className={clsx(
          'flex items-center gap-2.5 border-b border-surface-100 py-2.5 dark:border-surface-800/70',
          active && 'bg-primary-50/40 dark:bg-primary-500/5'
        )}
      >
        <button
          type="button"
          onClick={() => setActiveName(active ? null : actress.name)}
          className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
          title={t('jav:actresses.expandWorks', { name: actress.name })}
          aria-expanded={active}
        >
          <span className="relative flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full bg-surface-100 text-[13px] font-semibold text-surface-500 dark:bg-surface-800 dark:text-surface-300">
            <span aria-hidden="true">{actress.name.trim().charAt(0) || rank}</span>
            {actress.cover ? (
              <ProxyImage
                src={normalizeImageUrl(actress.cover)}
                alt=""
                loading="lazy"
                zoomable={false}
                className="absolute inset-0 h-full w-full object-cover"
              />
            ) : null}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-semibold text-surface-800 dark:text-surface-200">
              {actress.name}
            </span>
            <span className="type-micro mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-surface-500">
              <span className="tabular-nums text-surface-400">#{rank}</span>
              {typeof actress.followers === 'number' ? (
                <span className="whitespace-nowrap">{t('jav:actresses.followers', { count: actress.followers })}</span>
              ) : null}
              <span className="whitespace-nowrap">{t(`jav:actresses.${worksKey}`, { count: actress.works })}</span>
            </span>
          </span>
          <ChevronDown
            className={clsx('h-4 w-4 shrink-0 text-surface-400 transition-transform', active && 'rotate-180')}
          />
        </button>
        <FollowButton name={actress.name} avatar={actress.cover} variant="icon" className="shrink-0" />
      </div>
    );
  };

  const hotBody = hotQuery.isLoading ? (
    <div className="flex h-32 flex-col items-center justify-center gap-2 text-surface-400">
      <Loader2 className="h-5 w-5 animate-spin text-primary-500" />
      <p className="type-micro">{t('jav:actresses.loadingActresses')}</p>
    </div>
  ) : hotQuery.error ? (
    <p className="type-meta py-4 text-center">
      <button
        type="button"
        onClick={() => hotQuery.refresh()}
        className="text-primary-600 hover:underline dark:text-primary-300"
      >
        {t('jav:actresses.retry')}
      </button>
    </p>
  ) : hotItems.length === 0 ? (
    <p className="type-meta py-4 text-center">{t('jav:actresses.empty')}</p>
  ) : (
    <div className={listClass}>
      {hotItems.map((actress, index) => (
        <React.Fragment key={actress.name}>
          {renderRow(actress, index + 1, 'works')}
          {activeName === actress.name ? (
            <ActressDetailPanel
              name={actress.name}
              onCodeClick={onCodeClick}
              onClose={() => setActiveName(null)}
            />
          ) : null}
        </React.Fragment>
      ))}
    </div>
  );

  const allBody = allQuery.isLoading ? (
    <div className="flex h-32 flex-col items-center justify-center gap-2 text-surface-400">
      <Loader2 className="h-5 w-5 animate-spin text-primary-500" />
      <p className="type-micro">{t('jav:actresses.allLoading')}</p>
    </div>
  ) : allQuery.error ? (
    <p className="type-meta py-4 text-center">
      <button
        type="button"
        onClick={() => void allQuery.refetch()}
        className="text-primary-600 hover:underline dark:text-primary-300"
      >
        {t('jav:actresses.retry')}
      </button>
    </p>
  ) : allItems.length === 0 ? (
    <p className="type-meta py-4 text-center">{t('jav:actresses.allEmpty')}</p>
  ) : (
    <>
      <div className={listClass}>
        {allItems.map((actress, index) => (
          <React.Fragment key={actress.name}>
            {renderRow(
              actress,
              (allPage - 1) * JAV_ACTRESSES_PAGE_SIZE + index + 1,
              'totalWorks'
            )}
            {activeName === actress.name ? (
              <ActressDetailPanel
                name={actress.name}
                onCodeClick={onCodeClick}
                onClose={() => setActiveName(null)}
              />
            ) : null}
          </React.Fragment>
        ))}
      </div>
      <Pagination
        page={allPage}
        totalPages={allTotalPages}
        onChange={(next) => {
          setAllPage(next);
          setActiveName(null);
        }}
        prevLabel={t('jav:actresses.prevPage')}
        nextLabel={t('jav:actresses.nextPage')}
        totalLabel={t('jav:actresses.totalActresses', { count: allTotal })}
      />
    </>
  );

  const content = (
    <div className={clsx(layout === 'page' ? '' : 'px-4 pb-4 sm:px-5 sm:pb-5')}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <Segmented
          value={tab}
          onChange={(value) => setTab(value as 'hot' | 'all')}
          ariaLabel={t('jav:actresses.tabHot')}
          options={[
            { value: 'hot', label: t('jav:actresses.tabHot') },
            { value: 'all', label: t('jav:actresses.tabAll') },
          ]}
        />
        {tab === 'hot' ? (
          <button
            type="button"
            onClick={hotQuery.refresh}
            disabled={hotQuery.isLoading}
            className={clsx('ml-auto', pageActionClass)}
          >
            <RefreshCw className={clsx('h-3.5 w-3.5', hotQuery.isLoading && 'animate-spin')} />
            {t('jav:actresses.refresh')}
          </button>
        ) : (
          <span className="ml-auto type-micro text-surface-400">
            {allTotal > 0 ? t('jav:actresses.totalActresses', { count: allTotal }) : null}
          </span>
        )}
      </div>

      {tab === 'hot' ? hotBody : allBody}
    </div>
  );

  const headerCount = tab === 'hot' ? hotItems.length : allTotal;

  if (layout === 'page') {
    return <div>{content}</div>;
  }

  return (
    <PanelSection>
      <PanelHeader
        icon={<Flame className="h-4 w-4 text-accent-500" />}
        title={t('jav:actresses.title')}
        count={headerCount > 0 ? <CountBadge>{headerCount}</CountBadge> : undefined}
        info={
          <Tooltip
            content={t('jav:actresses.footerHint')}
            label={t('jav:panelInfo.show')}
          />
        }
        onToggle={() => setExpanded((value) => !value)}
        expanded={expanded}
        ariaControls="main-actresses"
        actions={
          <>
            {tab === 'hot' ? (
              <IconAction
                icon={<RefreshCw className={clsx('h-3.5 w-3.5', hotQuery.isLoading && 'animate-spin')} />}
                label={t('jav:actresses.refresh')}
                onClick={hotQuery.refresh}
                disabled={hotQuery.isLoading}
              />
            ) : <Users className="h-3.5 w-3.5 text-surface-400" />}
            {expanded ? <ChevronDown className="h-4 w-4 text-surface-400" /> : <ChevronRight className="h-4 w-4 text-surface-400" />}
          </>
        }
      />

      {expanded ? <div id="main-actresses">{content}</div> : null}
    </PanelSection>
  );
};
