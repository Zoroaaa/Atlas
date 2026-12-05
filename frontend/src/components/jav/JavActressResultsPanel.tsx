/**
 * JAV 女优搜索结果面板：女优资料列表 + 该女优作品网格，两个连续区段。
 *
 * 约束：搜索失败与「该女优没有作品」是两件事，必须分别提示，不能合并成同一个空态。
 */
import { useEffect, useMemo, useState } from 'react';
import { Users, MapPin, Calendar, Cake, Sparkles, SearchX, Film, ExternalLink } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { JavEnrichedData, ActressProfile } from '@/types/search';
import { getProxyImageUrl } from '@/utils/imageProxy';
import { ProxyImage } from '@/components/ui';
import { FollowButton } from '@/components/follow/FollowButton';
import { convertToProxyUrl } from '@/services/proxy';
import { ShareToCommunityButton } from '@/components/community/ShareToCommunityButton';
import {
  PanelSection,
  PanelHeader,
  MediaCard,
  Chip,
  CountBadge,
  Pagination,
  Segmented,
  EmptyBlock,
  Notice,
} from '@/components/workbench';

const PAGE_SIZE = 10;
const WORKS_PAGE_SIZE = 15;
type WorksSort = 'default' | 'date' | 'code';

function InfoRow({ icon: Icon, label, value }: { icon: React.ComponentType<{ className?: string }>; label: string; value: string }) {
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <Icon className="h-3.5 w-3.5 shrink-0 text-surface-400" />
      <span className="type-micro shrink-0 text-surface-500">{label}</span>
      <span className="type-micro min-w-0 truncate font-medium text-surface-700 dark:text-surface-200">{value}</span>
    </div>
  );
}

interface ActressCardProps {
  item: ActressProfile;
  isAuthenticated: boolean;
  isProxyEnabled: boolean;
  onLoginRequired: () => void;
}

function ActressCard({ item, isAuthenticated, isProxyEnabled, onLoginRequired }: ActressCardProps) {
  const { t } = useTranslation(['jav']);
  const imgSrc = item.cover ? getProxyImageUrl(item.cover) : undefined;
  const detailHref = isProxyEnabled ? convertToProxyUrl(item.detailUrl) : item.detailUrl;

  const metrics: string[] = [];
  if (item.height) metrics.push(`T${item.height}`);
  if (item.bust && item.cup) metrics.push(`B${item.bust}(${item.cup})`);
  if (item.waist) metrics.push(`W${item.waist}`);
  if (item.hip) metrics.push(`H${item.hip}`);

  return (
    <div className="flex items-start gap-3 border-b border-surface-100 py-3 last:border-b-0 dark:border-surface-800/70">
      {imgSrc ? (
        <ProxyImage
          src={imgSrc}
          alt={item.name}
          className="h-20 w-16 shrink-0 rounded-[10px] bg-surface-100 object-contain dark:bg-surface-800"
        />
      ) : null}

      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-baseline gap-2">
          {item.detailUrl ? (
            <a
              href={detailHref}
              target="_blank"
              rel="noopener noreferrer"
              className="truncate text-[15px] font-semibold text-surface-900 transition-colors hover:text-primary-600 dark:text-surface-100 dark:hover:text-primary-300"
            >
              {item.name}
            </a>
          ) : (
            <span className="truncate text-[15px] font-semibold text-surface-900 dark:text-surface-100">{item.name}</span>
          )}
          <FollowButton name={item.name} followKey={item.id} avatar={item.cover} className="self-center" />
        </div>

        {metrics.length > 0 ? (
          <div className="mt-1 flex flex-wrap gap-1">
            {metrics.map((metric, index) => (
              <Chip key={`${metric}-${index}`} tone="accent" size="xs">{metric}</Chip>
            ))}
          </div>
        ) : null}

        <div className="mt-1.5 grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
          {item.birthday ? <InfoRow icon={Calendar} label={t('jav:actressResults.birthday')} value={item.birthday} /> : null}
          {item.age !== undefined ? <InfoRow icon={Cake} label={t('jav:actressResults.age')} value={String(item.age)} /> : null}
          {item.prefecture ? <InfoRow icon={MapPin} label={t('jav:actressResults.prefecture')} value={item.prefecture} /> : null}
          {item.hobby ? <InfoRow icon={Sparkles} label={t('jav:actressResults.hobby')} value={item.hobby} /> : null}
        </div>
      </div>

      <div className="flex shrink-0 flex-col items-center gap-1">
        <ShareToCommunityButton
          postData={{
            postType: 'actress',
            title: item.name,
            coverImage: item.cover ? getProxyImageUrl(item.cover) : '',
            contentData: JSON.stringify({
              id: item.id,
              name: item.name,
              birthday: item.birthday,
              age: item.age,
              height: item.height,
              bust: item.bust,
              cup: item.cup,
              waist: item.waist,
              hip: item.hip,
              prefecture: item.prefecture,
              hobby: item.hobby,
              detailUrl: item.detailUrl,
              cover: item.cover,
            }),
          }}
          isAuthenticated={isAuthenticated}
          onLoginRequired={onLoginRequired}
          size="small"
        />
      </div>
    </div>
  );
}

export interface JavActressResultsPanelProps {
  data: JavEnrichedData;
  isAuthenticated: boolean;
  isProxyEnabled?: boolean;
  onLoginRequired: () => void;
  onWorkClick?: (code: string) => void;
}

/** JAV 女优搜索结果：资料分页与作品网格，点击作品回到番号搜索 */
export function JavActressResultsPanel({
  data,
  isAuthenticated,
  isProxyEnabled = false,
  onLoginRequired,
  onWorkClick,
}: JavActressResultsPanelProps) {
  const { t } = useTranslation(['jav']);
  const [page, setPage] = useState(1);
  const [worksPage, setWorksPage] = useState(1);
  const [worksSort, setWorksSort] = useState<WorksSort>('default');
  const actresses = data.actresses ?? [];
  const works = useMemo(() => data.actressWorks ?? [], [data.actressWorks]);
  const sortedWorks = useMemo(() => {
    if (worksSort === 'default') return works;
    const copy = [...works];
    if (worksSort === 'date') {
      copy.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    } else if (worksSort === 'code') {
      copy.sort((a, b) => a.code.localeCompare(b.code));
    }
    return copy;
  }, [works, worksSort]);
  const worksTotalPages = Math.max(1, Math.ceil(sortedWorks.length / WORKS_PAGE_SIZE));
  const pagedWorks = sortedWorks.slice((worksPage - 1) * WORKS_PAGE_SIZE, worksPage * WORKS_PAGE_SIZE);

  useEffect(() => {
    setWorksPage(1);
  }, [works, worksSort]);
  const errorMsg = data.errors?.search;
  // 作品源失败与「该女优没有作品」是两件事，必须分别展示
  const worksError = data.errors?.works;

  // JavBus 的女优检索（searchstar）与作品检索（search）是两个入口，关键词优先用归一化结果
  const actressSearchUrl = `https://www.javbus.com/searchstar/${encodeURIComponent(data.normalizedKeyword ?? data.keyword)}`;
  const actressSearchHref = isProxyEnabled ? convertToProxyUrl(actressSearchUrl) : actressSearchUrl;
  const worksSearchUrl = `https://www.javbus.com/search/${encodeURIComponent(data.normalizedKeyword ?? data.keyword)}`;
  const worksSearchHref = isProxyEnabled ? convertToProxyUrl(worksSearchUrl) : worksSearchUrl;

  const totalPages = Math.max(1, Math.ceil(actresses.length / PAGE_SIZE));
  const paged = actresses.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  return (
    <>
      <PanelSection>
        <PanelHeader
          icon={<Users className="h-4 w-4 text-accent-500" />}
          title={t('jav:actressResults.title')}
          count={actresses.length > 0 ? <CountBadge>{t('jav:actressResults.actressCount', { count: actresses.length })}</CountBadge> : undefined}
          actions={
            <a
              href={actressSearchHref}
              target="_blank"
              rel="noopener noreferrer"
              className="type-micro text-primary-500 hover:underline"
            >
              {t('jav:actressResults.javbusActressSearch')}
            </a>
          }
        />

        {actresses.length > 0 ? (
          <div className="px-4 pb-3 sm:px-5 sm:pb-4">
            {paged.map((item) => (
              <ActressCard
                key={item.id}
                item={item}
                isAuthenticated={isAuthenticated}
                isProxyEnabled={isProxyEnabled}
                onLoginRequired={onLoginRequired}
              />
            ))}
            <Pagination
              page={page}
              totalPages={totalPages}
              onChange={setPage}
              prevLabel={t('jav:actressResults.previousPage')}
              nextLabel={t('jav:actressResults.nextPage')}
              totalLabel={t('jav:actressResults.totalCount', { count: actresses.length })}
            />
          </div>
        ) : (
          <div className="px-4 pb-4 sm:px-5 sm:pb-5">
            {works.length > 1 ? (
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <Segmented
                  value={worksSort}
                  onChange={(value) => setWorksSort(value as WorksSort)}
                  ariaLabel={t('jav:detail.magnetSort')}
                  options={[
                    { value: 'default', label: t('jav:detail.magnetSortDefault') },
                    { value: 'date', label: t('jav:detail.magnetSortByDate') },
                    { value: 'code', label: t('jav:detail.magnetSortByName') },
                  ]}
                />
              </div>
            ) : null}
            {errorMsg ? (
              <Notice tone="error">{t('jav:actressResults.searchFailed', { message: errorMsg })}</Notice>
            ) : (
              <EmptyBlock
                icon={<SearchX className="h-7 w-7" />}
                title={t('jav:actressResults.notFound')}
                className="bg-transparent"
              />
            )}
          </div>
        )}
      </PanelSection>

      {works.length === 0 && worksError ? (
        <PanelSection>
          <div className="px-4 pb-4 sm:px-5 sm:pb-5">
            {works.length > 1 ? (
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <Segmented
                  value={worksSort}
                  onChange={(value) => setWorksSort(value as WorksSort)}
                  ariaLabel={t('jav:detail.magnetSort')}
                  options={[
                    { value: 'default', label: t('jav:detail.magnetSortDefault') },
                    { value: 'date', label: t('jav:detail.magnetSortByDate') },
                    { value: 'code', label: t('jav:detail.magnetSortByName') },
                  ]}
                />
              </div>
            ) : null}
            <Notice tone="error">{t('jav:actressResults.worksFailed', { message: worksError })}</Notice>
          </div>
        </PanelSection>
      ) : null}

      {works.length > 0 ? (
        <PanelSection>
          <PanelHeader
            icon={<Film className="h-4 w-4 text-accent-500" />}
            title={t('jav:actressResults.worksTitle')}
            count={<CountBadge>{t('jav:actressResults.worksCount', { count: works.length })}</CountBadge>}
            actions={
              <a
                href={worksSearchHref}
                target="_blank"
                rel="noopener noreferrer"
                className="type-micro inline-flex items-center gap-1 text-primary-500 hover:underline"
              >
                {t('jav:actressResults.javbusSearch')}
                <ExternalLink className="h-3 w-3" />
              </a>
            }
          />
          <div className="px-4 pb-4 sm:px-5 sm:pb-5">
            {works.length > 1 ? (
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <Segmented
                  value={worksSort}
                  onChange={(value) => setWorksSort(value as WorksSort)}
                  ariaLabel={t('jav:detail.magnetSort')}
                  options={[
                    { value: 'default', label: t('jav:detail.magnetSortDefault') },
                    { value: 'date', label: t('jav:detail.magnetSortByDate') },
                    { value: 'code', label: t('jav:detail.magnetSortByName') },
                  ]}
                />
              </div>
            ) : null}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
              {pagedWorks.map((work, index) => (
                <MediaCard
                  key={`${work.code}-${index}`}
                  orientation="tile"
                  coverAspect="auto"
                  cover={work.cover ? getProxyImageUrl(work.cover) : undefined}
                  coverFallback={<Film className="h-6 w-6" />}
                  title={work.title}
                  badges={
                    <>
                      <Chip tone="accent" size="xs">{work.code}</Chip>
                      {work.date ? <Chip tone="neutral" size="xs">{work.date}</Chip> : null}
                    </>
                  }
                  onSelect={onWorkClick ? () => onWorkClick(work.code) : undefined}
                />
              ))}
            </div>
            <Pagination
              page={worksPage}
              totalPages={worksTotalPages}
              onChange={setWorksPage}
              prevLabel={t('jav:genreRec.prevPage')}
              nextLabel={t('jav:genreRec.nextPage')}
            />
            {onWorkClick ? (
              <p className="type-micro mt-3 text-center text-surface-400">{t('jav:actressResults.workClickHint')}</p>
            ) : null}
          </div>
        </PanelSection>
      ) : null}
    </>
  );
}
