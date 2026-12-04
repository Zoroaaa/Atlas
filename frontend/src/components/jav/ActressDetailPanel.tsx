/**
 * 女优作品展开面板：资料 + 分页作品，点击作品打开本地库详情。
 *
 * 资料只在详情接口第 1 页返回，翻页时沿用首次结果；作品由服务端异步写入本地库。
 */
import React, { useEffect, useState } from 'react';
import { Film, Loader2, RefreshCw, ExternalLink, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useActressDetail, useProxyUrl } from '@/hooks';
import { getProxyImageUrl, normalizeImageUrl } from '@/utils/imageProxy';
import { ProxyImage } from '@/components/ui';
import { MediaCard, Chip, Pagination, Notice } from '@/components/workbench';
import { FollowButton } from '@/components/follow/FollowButton';
import type { ActressProfile } from '@/types';

interface ActressDetailPanelProps {
  name: string;
  onCodeClick: (code: string) => void;
  onClose: () => void;
}

export const ActressDetailPanel: React.FC<ActressDetailPanelProps> = ({ name, onCodeClick, onClose }) => {
  const { t } = useTranslation(['jav']);
  const toProxyUrl = useProxyUrl();
  const [page, setPage] = useState(1);
  const [profile, setProfile] = useState<ActressProfile | null>(null);

  const { data, isLoading, isFetching, error, refetch } = useActressDetail(name, page);

  // 切换女优时回到第 1 页并清空旧资料
  useEffect(() => {
    setPage(1);
    setProfile(null);
  }, [name]);

  // 第 1 页返回资料后保留下来，后续翻页不再重复请求资料
  useEffect(() => {
    if (data?.profile) setProfile(data.profile);
  }, [data?.profile]);

  const works = data?.works ?? [];
  const maxPage = data?.maxPage ?? 1;
  const displayName = profile?.name ?? name;
  const metrics: string[] = [];
  if (profile?.height) metrics.push(`T${profile.height}`);
  if (profile?.bust && profile?.cup) metrics.push(`B${profile.bust}(${profile.cup})`);
  if (profile?.waist) metrics.push(`W${profile.waist}`);
  if (profile?.hip) metrics.push(`H${profile.hip}`);

  return (
    <div className="mt-3 rounded-xl border border-surface-200 bg-surface-50/60 p-3 dark:border-surface-800 dark:bg-surface-900/40">
      <div className="flex items-start gap-3">
        <span className="relative flex h-16 w-14 shrink-0 items-center justify-center overflow-hidden rounded-[10px] bg-surface-100 text-sm font-semibold text-surface-500 dark:bg-surface-800">
          <span aria-hidden="true">{displayName.trim().charAt(0)}</span>
          {profile?.cover ? (
            <ProxyImage
              src={normalizeImageUrl(profile.cover)}
              alt=""
              loading="lazy"
              zoomable={false}
              className="absolute inset-0 h-full w-full object-cover"
            />
          ) : null}
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-sm font-bold text-surface-900 dark:text-surface-100">{displayName}</span>
            <FollowButton
              name={displayName}
              followKey={profile?.id}
              avatar={profile?.cover}
              className="self-center"
            />
            {profile?.detailUrl ? (
              <a
                href={toProxyUrl(profile.detailUrl)}
                target="_blank"
                rel="noopener noreferrer"
                className="type-micro inline-flex items-center gap-1 text-primary-500 hover:underline"
              >
                {t('jav:actresses.javbusStar')}
                <ExternalLink className="h-3 w-3" />
              </a>
            ) : null}
          </div>
          {metrics.length > 0 ? (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {metrics.map((metric) => (
                <Chip key={metric} tone="accent" size="xs">{metric}</Chip>
              ))}
            </div>
          ) : null}
        </div>

        <button
          type="button"
          onClick={onClose}
          className="shrink-0 rounded-lg p-1 text-surface-400 transition-colors hover:bg-surface-100 hover:text-surface-600 dark:hover:bg-surface-800 dark:hover:text-surface-200"
          aria-label={t('jav:actresses.collapseWorks', { name: displayName })}
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="mt-3 border-t border-surface-200/70 pt-2.5 dark:border-surface-800/70">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="type-micro font-semibold text-surface-500">{t('jav:actresses.worksTitle')}</span>
          <button
            type="button"
            onClick={() => void refetch()}
            disabled={isFetching}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 type-micro text-surface-500 transition-colors hover:bg-surface-100 hover:text-surface-700 disabled:opacity-50 dark:hover:bg-surface-800 dark:hover:text-surface-200"
          >
            <RefreshCw className={isFetching ? 'h-3 w-3 animate-spin' : 'h-3 w-3'} />
            {t('jav:actresses.refreshWorks')}
          </button>
        </div>

        {isLoading ? (
          <div className="flex h-24 items-center justify-center text-surface-400">
            <Loader2 className="h-5 w-5 animate-spin text-primary-500" />
          </div>
        ) : error ? (
          <Notice tone="error">
            {t('jav:actresses.worksFailed', { message: error instanceof Error ? error.message : String(error) })}
          </Notice>
        ) : works.length === 0 ? (
          <p className="type-meta py-4 text-center">{t('jav:actresses.worksEmpty')}</p>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
            {works.map((work, index) => (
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
                onSelect={() => onCodeClick(work.code)}
              />
            ))}
          </div>
        )}

        {maxPage > 1 ? (
          <Pagination
            page={page}
            totalPages={maxPage}
            onChange={setPage}
            prevLabel={t('jav:actresses.prevPage')}
            nextLabel={t('jav:actresses.nextPage')}
          />
        ) : null}
      </div>
    </div>
  );
};
