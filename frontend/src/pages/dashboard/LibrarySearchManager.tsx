/**
 * 本地库直搜（/dashboard/library）：按关键词与类别分页检索已沉淀的本地数据资产。
 *
 * 约束：仅查询本地 D1（/api/library/search），不发起外部抓取、不消耗搜索配额；
 * 点击结果直接打开 LibraryDetailModal 复用完整详情与磁力展示。
 */
import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Calendar, Database, Search, Tag, User } from 'lucide-react';
import { Badge, Button, Card, EmptyState, Input, Loading, ProxyImage } from '@/components/ui';
import { Pagination } from '@/components/workbench';
import { LibraryDetailModal, type LibraryDetailTarget } from '@/components/search';
import { getBackendBaseUrl } from '@/constants';
import { libraryApi, type LibraryRecordType, type LibrarySearchItem } from '@/services/api/library';
import { TAB_IDS, type SearchTabType } from '@/types/source';

const PAGE_SIZE = 20;

const TYPE_FILTERS: Array<{ value: 'all' | LibraryRecordType; labelKey: string }> = [
  { value: 'all', labelKey: 'dashboard:librarySearch.types.all' },
  { value: 'jav', labelKey: 'dashboard:librarySearch.types.jav' },
  { value: 'anime', labelKey: 'dashboard:librarySearch.types.anime' },
  { value: 'movie', labelKey: 'dashboard:librarySearch.types.movie' },
  { value: 'manga', labelKey: 'dashboard:librarySearch.types.manga' },
  { value: 'novel', labelKey: 'dashboard:librarySearch.types.novel' },
];

const getProxyImageUrl = (url: string): string => {
  const baseUrl = getBackendBaseUrl();
  return `${baseUrl}/api/jav/proxy-image?url=${encodeURIComponent(url)}`;
};

/** 本地库直搜页面：关键词检索本地库并联动详情弹窗。 */
export const LibrarySearchManager: React.FC = () => {
  const { t } = useTranslation(['dashboard']);
  const navigate = useNavigate();

  const [inputValue, setInputValue] = useState('');
  const [submittedQuery, setSubmittedQuery] = useState('');
  const [selectedType, setSelectedType] = useState<'all' | LibraryRecordType>('all');
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState<LibraryDetailTarget | null>(null);

  const queryType = selectedType === 'all' ? undefined : selectedType;
  const { data, isLoading, isFetching, isError } = useQuery({
    queryKey: ['library', 'search', submittedQuery, queryType ?? 'all', page],
    queryFn: () =>
      libraryApi.search({
        q: submittedQuery,
        type: queryType,
        page,
        pageSize: PAGE_SIZE,
      }),
    enabled: submittedQuery.length > 0,
    staleTime: 60_000,
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = inputValue.trim();
    if (!trimmed) return;
    setPage(1);
    setSubmittedQuery(trimmed);
  };

  const handleTypeChange = (nextType: 'all' | LibraryRecordType) => {
    setSelectedType(nextType);
    setPage(1);
  };

  const handleOpenDetail = (item: LibrarySearchItem) => {
    setDetail({
      type: item.recordType,
      code: item.code,
      title: item.title,
    });
  };

  const goSearch = (keyword: string, type?: LibraryRecordType) => {
    const tab = type && TAB_IDS.includes(type as SearchTabType) ? type : 'jav';
    navigate(`/main?tab=${tab}&q=${encodeURIComponent(keyword)}`);
  };

  const goActress = (name: string) => {
    navigate(`/main?tab=jav&sub=actress&q=${encodeURIComponent(name)}`);
  };

  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-4 sm:space-y-6">
      <Card padding="md">
        <div className="mb-4 flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="flex items-center gap-2 text-lg font-semibold text-surface-900 dark:text-surface-100">
              <Database className="h-5 w-5 text-primary-500" />
              <span>{t('dashboard:librarySearch.title')}</span>
            </h1>
            <p className="mt-1 text-sm text-surface-500 dark:text-surface-400">
              {t('dashboard:librarySearch.subtitle')}
            </p>
          </div>
          {submittedQuery && data ? (
            <span className="text-xs font-medium text-surface-500 dark:text-surface-400">
              {t('dashboard:librarySearch.totalCount', { count: total })}
            </span>
          ) : null}
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-2.5 sm:flex-row">
          <div className="flex-1">
            <Input
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              placeholder={t('dashboard:librarySearch.placeholder')}
              leftIcon={<Search className="h-4 w-4" />}
              aria-label={t('dashboard:librarySearch.placeholder')}
            />
          </div>
          <Button
            type="submit"
            disabled={!inputValue.trim() || isFetching}
            isLoading={isFetching}
          >
            {t('dashboard:librarySearch.searchBtn')}
          </Button>
        </form>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          {TYPE_FILTERS.map((filter) => {
            const active = selectedType === filter.value;
            return (
              <button
                key={filter.value}
                type="button"
                onClick={() => handleTypeChange(filter.value)}
                className={
                  active
                    ? 'rounded-lg bg-primary-600 px-3 py-1.5 text-xs font-medium text-white shadow-sm transition-colors'
                    : 'rounded-lg bg-surface-100 px-3 py-1.5 text-xs font-medium text-surface-600 transition-colors hover:bg-surface-200 dark:bg-surface-800 dark:text-surface-300 dark:hover:bg-surface-700'
                }
              >
                {t(filter.labelKey)}
              </button>
            );
          })}
        </div>
      </Card>

      {!submittedQuery ? (
        <Card padding="lg">
          <EmptyState
            icon={<Database className="h-10 w-10 text-surface-400" />}
            title={t('dashboard:librarySearch.idleTitle')}
            description={t('dashboard:librarySearch.idleDesc')}
          />
        </Card>
      ) : isLoading ? (
        <Card padding="lg">
          <div className="flex justify-center py-8">
            <Loading />
          </div>
        </Card>
      ) : isError ? (
        <Card padding="lg">
          <EmptyState
            icon={<Database className="h-10 w-10 text-danger-400" />}
            title={t('dashboard:librarySearch.errorTitle')}
            description={t('dashboard:librarySearch.errorDesc')}
          />
        </Card>
      ) : items.length === 0 ? (
        <Card padding="lg">
          <EmptyState
            icon={<Search className="h-10 w-10 text-surface-400" />}
            title={t('dashboard:librarySearch.emptyTitle')}
            description={t('dashboard:librarySearch.emptyDesc')}
            action={
              <Button
                variant="outline"
                size="sm"
                onClick={() => goSearch(submittedQuery, queryType)}
              >
                {t('dashboard:librarySearch.goExternalSearch')}
              </Button>
            }
          />
        </Card>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {items.map((item) => (
              <Card
                key={item.id}
                padding="sm"
                className="cursor-pointer transition-shadow hover:shadow-md"
                onClick={() => handleOpenDetail(item)}
              >
                <div className="flex gap-3">
                  {item.cover ? (
                    <ProxyImage
                      src={getProxyImageUrl(item.cover)}
                      alt={item.title}
                      className="h-28 w-20 shrink-0 rounded-lg bg-surface-100 object-cover dark:bg-surface-800"
                    />
                  ) : (
                    <div className="flex h-28 w-20 shrink-0 items-center justify-center rounded-lg bg-surface-100 text-surface-400 dark:bg-surface-800">
                      <Database className="h-6 w-6" />
                    </div>
                  )}

                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="primary" size="sm">
                        {t(`dashboard:librarySearch.types.${item.recordType}`)}
                      </Badge>
                      {item.code ? (
                        <Badge variant="default" size="sm">
                          {item.code}
                        </Badge>
                      ) : null}
                      {item.detailCompleted ? (
                        <Badge variant="success" size="sm">
                          {t('dashboard:librarySearch.detailReady')}
                        </Badge>
                      ) : null}
                    </div>

                    <h2 className="line-clamp-2 text-sm font-semibold text-surface-900 dark:text-surface-100">
                      {item.title}
                    </h2>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-surface-500 dark:text-surface-400">
                      {item.actors.length > 0 ? (
                        <span className="inline-flex items-center gap-1 truncate">
                          <User className="h-3.5 w-3.5 shrink-0" />
                          <span className="truncate">{item.actors.slice(0, 3).join(', ')}</span>
                        </span>
                      ) : null}
                      {item.releaseDate ? (
                        <span className="inline-flex items-center gap-1">
                          <Calendar className="h-3.5 w-3.5 shrink-0" />
                          <span>{item.releaseDate}</span>
                        </span>
                      ) : null}
                    </div>

                    {item.tags.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1">
                        <Tag className="h-3 w-3 shrink-0 text-surface-400" />
                        {item.tags.slice(0, 3).map((tag) => (
                          <span
                            key={tag}
                            className="rounded bg-surface-100 px-1.5 py-0.5 text-[11px] text-surface-600 dark:bg-surface-800 dark:text-surface-300"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </div>
              </Card>
            ))}
          </div>

          {totalPages > 1 ? (
            <Pagination
              page={page}
              totalPages={totalPages}
              onChange={(nextPage: number) => setPage(nextPage)}
            />
          ) : null}
        </div>
      )}

      <LibraryDetailModal
        target={detail}
        onClose={() => setDetail(null)}
        onSearch={goSearch}
        onActressClick={goActress}
      />
    </div>
  );
};
