/**
 * JavBus 实体聚合页（/discover/entity/:kind/*）：导演 / 制作商 / 发行商 / 系列 / 标签。
 *
 * 复用 useJavEntityWorks 取数与 FollowButton 关注；作品点击仍走 LibraryDetailModal，
 * 不在这里重新实现详情逻辑。URL 中的 key 只保留 slug（不带类型前缀）。
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import clsx from 'clsx';
import { Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AlertCircle, ChevronLeft, ExternalLink, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '@/stores';
import { useIsDesktop, useProxyUrl } from '@/hooks';
import { useJavEntityWorks } from '@/hooks/useJavEntityWorks';
import type { JavEntityKind, JavEntityTarget } from '@/types';
import { buildEntityApiPath, normalizeEntityKey } from '@/utils/javEntity';
import { AppShell, UnifiedNavBar } from '@/components/layout';
import { LibraryDetailModal } from '@/components/search';
import type { LibraryDetailTarget } from '@/components/search';
import { EmptyBlock, LoadingBlock, Pagination, Segmented } from '@/components/workbench';
import { FollowButton } from '@/components/follow/FollowButton';
import { ProxyImage } from '@/components/ui';
import { getProxyImageUrl } from '@/utils/imageProxy';

const VALID_KINDS: readonly JavEntityKind[] = ['director', 'studio', 'label', 'series', 'tag'];
const ENTITY_PAGE_SIZE = 20;
type EntityWorksSort = 'default' | 'date' | 'code';

const KIND_LABEL_KEY: Record<JavEntityKind, string> = {
  director: 'jav:detail.director',
  studio: 'jav:detail.maker',
  label: 'jav:detail.publisher',
  series: 'jav:detail.series',
  tag: 'jav:detail.tagsLabel',
};

const isEntityKind = (value: string | undefined): value is JavEntityKind =>
  !!value && (VALID_KINDS as readonly string[]).includes(value);

export const JavEntityPage: React.FC = () => {
  const { t } = useTranslation(['jav', 'home']);
  const navigate = useNavigate();
  const params = useParams();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { user, isAuthenticated } = useAuthStore();
  const isDesktop = useIsDesktop();
  const toProxyUrl = useProxyUrl();
  const isAdmin = isAuthenticated && user != null && (user.role === 'admin' || user.role === 'super_admin');

  const routeKind = params.kind;
  const rawKey = params['*'] ?? '';
  const kind = isEntityKind(routeKind) ? routeKind : undefined;
  // key 统一只保留 slug；历史链接可能带 director/ 前缀或 %2F，这里统一归一化
  const entityKey = kind ? normalizeEntityKey(kind, rawKey) : '';
  const entityPath = kind && entityKey ? buildEntityApiPath(kind, entityKey) : undefined;
  const displayName = searchParams.get('name') || entityKey || '';
  const canonicalPath = kind && entityKey
    ? `/discover/entity/${kind}/${encodeURIComponent(entityKey)}`
    : undefined;
  const currentPath = (() => {
    try {
      return decodeURIComponent(location.pathname);
    } catch {
      return location.pathname;
    }
  })();
  // 旧地址（重复类型前缀 / %2F）重定向到统一格式，避免用户点开后仍是空白或参数错位
  const shouldRedirect = Boolean(canonicalPath && currentPath !== canonicalPath);

  const entity = useMemo<JavEntityTarget | null>(
    () => (kind && entityPath && !shouldRedirect ? { kind, name: displayName, path: entityPath } : null),
    [kind, entityPath, displayName, shouldRedirect]
  );

  const { items, externalUrl, status, reload } = useJavEntityWorks(entity);

  const [detail, setDetail] = useState<LibraryDetailTarget | null>(null);
  const [worksPage, setWorksPage] = useState(1);
  const [worksSort, setWorksSort] = useState<EntityWorksSort>('default');

  const sortedItems = useMemo(() => {
    if (worksSort === 'default') return items;
    const copy = [...items];
    if (worksSort === 'date') {
      copy.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    } else if (worksSort === 'code') {
      copy.sort((a, b) => a.code.localeCompare(b.code));
    }
    return copy;
  }, [items, worksSort]);
  const totalWorksPages = Math.max(1, Math.ceil(sortedItems.length / ENTITY_PAGE_SIZE));
  const pagedItems = sortedItems.slice((worksPage - 1) * ENTITY_PAGE_SIZE, worksPage * ENTITY_PAGE_SIZE);

  useEffect(() => {
    setWorksPage(1);
  }, [items, worksSort]);
  const goSearch = useCallback((keyword: string) => {
    navigate(`/main?tab=jav&q=${encodeURIComponent(keyword)}`);
  }, [navigate]);
  const goActress = useCallback((name: string) => {
    navigate(`/main?tab=jav&sub=actress&q=${encodeURIComponent(name)}`);
  }, [navigate]);

  if (shouldRedirect && canonicalPath) {
    return <Navigate to={{ pathname: canonicalPath, search: location.search }} replace />;
  }

  return (
    <AppShell onSearchTabChange={(tab) => {
      if (tab === 'community') { navigate('/community'); return; }
      navigate(`/main?tab=${tab}`);
    }}>
      <div className={clsx('page-bg', !isDesktop && 'min-h-screen pb-[calc(3.5rem+env(safe-area-inset-bottom))] lg:pb-0')}>
        {!isDesktop ? (
          <UnifiedNavBar
            activeTab="jav"
            onTabChange={(tab) => {
              if (tab === 'community') { navigate('/community'); return; }
              navigate(`/main?tab=${tab}`);
            }}
            isAuthenticated={isAuthenticated}
            user={user}
            isAdmin={isAdmin}
          />
        ) : null}

        <main className="mx-auto w-full max-w-[1280px] px-4 py-4 sm:px-8 sm:py-7">
          <div className="flex items-center gap-1 pb-3">
            <button
              type="button"
              onClick={() => navigate(-1)}
              className="inline-flex flex-none items-center gap-0.5 rounded-lg px-1.5 py-1.5 text-sm font-medium text-surface-600 transition-colors hover:bg-surface-100 hover:text-surface-900 dark:text-surface-300 dark:hover:bg-surface-800 dark:hover:text-surface-100"
            >
              <ChevronLeft className="h-5 w-5" aria-hidden="true" />
              <span>{t('jav:entity.backToDiscover')}</span>
            </button>
          </div>

          {!entity ? (
            <div className="rounded-2xl border border-surface-200/70 bg-white p-5 shadow-sm dark:border-surface-800/70 dark:bg-[#111113] sm:p-6">
              <EmptyBlock
                icon={<AlertCircle className="h-7 w-7" />}
                title={t('jav:entity.error')}
                hint={t('jav:entity.errorHint')}
                className="bg-transparent"
              />
            </div>
          ) : (
            <>
              <div className="mb-5 flex flex-wrap items-start gap-3">
                <div className="min-w-0 flex-1">
                  <p className="type-micro font-semibold uppercase tracking-wide text-surface-400">
                    {t(KIND_LABEL_KEY[entity.kind])}
                  </p>
                  <h1 className="mt-0.5 text-2xl font-bold tracking-tight text-surface-900 dark:text-surface-100">
                    {entity.name}
                  </h1>
                  {status === 'success' ? (
                    <p className="mt-1 text-sm text-surface-500 dark:text-surface-400">
                      {t('jav:entity.worksCount', { count: items.length })}
                    </p>
                  ) : null}
                </div>
                <div className="flex items-center gap-2">
                  <FollowButton name={entity.name} entityType={entity.kind} entityPath={entity.path} />
                  {externalUrl ? (
                    <a
                      href={toProxyUrl(externalUrl)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex h-7 items-center gap-1 rounded-lg bg-surface-100 px-2 text-[11px] font-medium text-surface-600 transition-colors hover:bg-surface-200 dark:bg-surface-800 dark:text-surface-300 dark:hover:bg-surface-700"
                    >
                      <ExternalLink className="h-3 w-3" />
                      {t('jav:entity.openOnJavBus')}
                    </a>
                  ) : null}
                </div>
              </div>

              <div className="rounded-2xl border border-surface-200/70 bg-white p-4 shadow-sm dark:border-surface-800/70 dark:bg-[#111113] sm:p-6">
                {status === 'loading' || status === 'idle' ? (
                  <LoadingBlock rows={6} />
                ) : status === 'error' ? (
                  <EmptyBlock
                    icon={<AlertCircle className="h-7 w-7" />}
                    title={t('jav:entity.error')}
                    hint={t('jav:entity.errorHint')}
                    action={
                      <button
                        type="button"
                        onClick={reload}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary-500 px-3 text-[11px] font-medium text-white transition-colors hover:bg-primary-600"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        {t('jav:detail.retry')}
                      </button>
                    }
                    className="bg-transparent"
                  />
                ) : items.length === 0 ? (
                  <EmptyBlock
                    icon={<AlertCircle className="h-7 w-7" />}
                    title={t('jav:entity.empty')}
                    hint={t('jav:entity.emptyHint')}
                    className="bg-transparent"
                  />
                ) : (
                  <>
                    {items.length > 1 ? (
                      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                        <Segmented
                          value={worksSort}
                          onChange={(value) => setWorksSort(value as EntityWorksSort)}
                          ariaLabel={t('jav:detail.magnetSort')}
                          options={[
                            { value: 'default', label: t('jav:detail.magnetSortDefault') },
                            { value: 'date', label: t('jav:detail.magnetSortByDate') },
                            { value: 'code', label: t('jav:detail.magnetSortByName') },
                          ]}
                        />
                      </div>
                    ) : null}
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                      {pagedItems.map((item) => (
                      <button
                        key={`${item.code}-${item.date ?? ''}`}
                        type="button"
                        onClick={() => setDetail({ code: item.code })}
                        className="group flex flex-col gap-1.5 text-left"
                      >
                        <div className="aspect-[3/4] w-full overflow-hidden rounded-lg bg-surface-100 dark:bg-surface-800">
                          {item.cover ? (
                            <ProxyImage
                              src={getProxyImageUrl(item.cover)}
                              alt={item.code}
                              className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                            />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center text-xs font-semibold text-surface-400">
                              {item.code.slice(0, 6)}
                            </div>
                          )}
                        </div>
                        <p className="line-clamp-2 text-[12px] font-medium leading-snug text-surface-800 dark:text-surface-200">
                          {item.title}
                        </p>
                        <p className="type-micro flex items-center gap-2 font-semibold text-surface-500">
                          <span>{item.code}</span>
                          {item.date ? <span className="font-normal">{item.date}</span> : null}
                        </p>
                      </button>
                    ))}
                  </div>
                  <Pagination
                    page={worksPage}
                    totalPages={totalWorksPages}
                    onChange={setWorksPage}
                    prevLabel={t('jav:genreRec.prevPage')}
                    nextLabel={t('jav:genreRec.nextPage')}
                  />
                  </>
                )}
              </div>
            </>
          )}
        </main>
      </div>

      <LibraryDetailModal
        target={detail}
        onClose={() => setDetail(null)}
        onSearch={goSearch}
        onActressClick={(name) => { setDetail(null); goActress(name); }}
      />
    </AppShell>
  );
};

export default JavEntityPage;
