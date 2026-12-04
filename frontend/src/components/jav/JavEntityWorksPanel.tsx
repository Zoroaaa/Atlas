/**
 * JavBus 实体作品列表弹窗（导演 / 制作商 / 发行商 / 系列 / 标签）
 *
 * 详情卡片点击实体字段后打开；取数逻辑抽到 useJavEntityWorks，供实体聚合页复用。
 */
import { AlertCircle, ExternalLink, Maximize2, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Modal, Loading, ProxyImage } from '@/components/ui';
import { EmptyBlock } from '@/components/workbench';
import { getProxyImageUrl } from '@/utils/imageProxy';
import { buildEntityPageHref } from '@/utils/javEntity';
import { FollowButton } from '@/components/follow/FollowButton';
import { useJavEntityWorks } from '@/hooks/useJavEntityWorks';
import { useProxyUrl } from '@/hooks';
import type { JavEntityTarget } from '@/types';

/** 实体类型对应的字段文案（复用详情卡片的字段名） */
const KIND_LABEL_KEY: Record<JavEntityTarget['kind'], string> = {
  director: 'jav:detail.director',
  studio: 'jav:detail.maker',
  label: 'jav:detail.publisher',
  series: 'jav:detail.series',
  tag: 'jav:detail.tagsLabel',
};

interface JavEntityWorksPanelProps {
  entity: JavEntityTarget | null;
  onClose: () => void;
  /** 点击作品后走现有番号搜索 */
  onCodeClick?: (code: string) => void;
}

/** 实体作品弹窗：列表项点击回到番号搜索，老记录缺链接时先回源解析 */
export const JavEntityWorksPanel: React.FC<JavEntityWorksPanelProps> = ({
  entity,
  onClose,
  onCodeClick,
}) => {
  const { t } = useTranslation(['jav']);
  const toProxyUrl = useProxyUrl();
  const { items, externalUrl, status, resolvedPath, reload } = useJavEntityWorks(entity);

  const title = entity ? t('jav:entity.title', { name: entity.name }) : '';
  // 页面 URL 只带 slug，完整路径留给关注与取数；统一由 buildEntityPageHref 生成，避免类型前缀重复
  const pageHref = entity ? buildEntityPageHref(entity.kind, resolvedPath ?? entity.path, entity.name) : undefined;

  return (
    <Modal isOpen={!!entity} onClose={onClose} title={title} size="lg">
      {entity ? (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <span className="type-micro text-surface-500">{t(KIND_LABEL_KEY[entity.kind])}</span>
          <div className="flex items-center gap-2">
            <FollowButton
              name={entity.name}
              entityType={entity.kind}
              entityPath={resolvedPath ?? entity.path}
            />
            {pageHref ? (
              <a
                href={pageHref}
                className="inline-flex h-6 items-center gap-1 rounded-md bg-surface-100 px-1.5 text-[11px] font-medium text-surface-600 transition-colors hover:bg-surface-200 dark:bg-surface-800 dark:text-surface-300 dark:hover:bg-surface-700"
              >
                <Maximize2 className="h-3 w-3" />
                {t('jav:entity.openPage')}
              </a>
            ) : null}
          </div>
        </div>
      ) : null}

      {status === 'loading' || status === 'idle' ? (
        <div className="flex min-h-[160px] items-center justify-center">
          <Loading text={t('jav:entity.loading')} />
        </div>
      ) : null}

      {status === 'error' ? (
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
      ) : null}

      {status === 'success' && items.length === 0 ? (
        <EmptyBlock
          icon={<AlertCircle className="h-7 w-7" />}
          title={t('jav:entity.empty')}
          hint={t('jav:entity.emptyHint')}
          className="bg-transparent"
        />
      ) : null}

      {status === 'success' && items.length > 0 ? (
        <div className="space-y-3">
          <div className="max-h-[60vh] divide-y divide-surface-100 overflow-y-auto dark:divide-surface-800/70">
            {items.map((item) => (
              <button
                key={`${item.code}-${item.date ?? ''}`}
                type="button"
                onClick={() => {
                  onCodeClick?.(item.code);
                  onClose();
                }}
                className="flex w-full items-center gap-3 px-1 py-2.5 text-left transition-colors hover:bg-surface-50 dark:hover:bg-surface-800/50"
              >
                <div className="h-14 w-10 shrink-0 overflow-hidden rounded-md bg-surface-100 dark:bg-surface-800">
                  {item.cover ? (
                    <ProxyImage
                      src={getProxyImageUrl(item.cover)}
                      alt={item.code}
                      className="h-full w-full object-contain"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-[10px] font-semibold text-surface-400">
                      {item.code.slice(0, 6)}
                    </div>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 text-[12px] font-medium leading-snug text-surface-800 dark:text-surface-200">
                    {item.title}
                  </p>
                  <p className="type-micro mt-0.5 flex items-center gap-2 font-semibold text-surface-500">
                    <span>{item.code}</span>
                    {item.date ? <span className="font-normal">{item.date}</span> : null}
                  </p>
                </div>
              </button>
            ))}
          </div>

          {externalUrl ? (
            <a
              href={toProxyUrl(externalUrl)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[11px] text-primary-500 hover:underline"
            >
              <ExternalLink className="h-3 w-3" />
              {t('jav:entity.openOnJavBus')}
            </a>
          ) : null}
        </div>
      ) : null}
    </Modal>
  );
};
