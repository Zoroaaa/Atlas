/**
 * 番号近期排名趋势：按需请求 /jav/rankings/history，渲染紧凑的期次 + 名次标签。
 *
 * 约束：只在详情页按需加载，不参与列表批量请求；无上榜记录时不渲染，避免噪音。
 */
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { javApi } from '@/services/api/jav';
import type { JavRankingHistoryPoint } from '@/services/api/jav';

const formatMonth = (snapshotAt: number): string => {
  const date = new Date(snapshotAt);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 7);
};

export const JavRankingHistory: React.FC<{ code: string }> = ({ code }) => {
  const { t } = useTranslation(['jav']);
  const [points, setPoints] = useState<JavRankingHistoryPoint[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    javApi.rankingHistory(code, 8)
      .then((response) => {
        if (!cancelled) setPoints(response.data ?? []);
      })
      .catch(() => {
        if (!cancelled) setPoints([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [code]);

  if (loading) {
    return <p className="type-micro text-surface-400">{t('jav:rankingHistory.loading')}</p>;
  }
  if (points.length === 0) return null;

  return (
    <div>
      <p className="type-micro font-semibold text-surface-500">{t('jav:rankingHistory.title')}</p>
      <div className="mt-1 flex flex-wrap gap-1.5">
        {points.map((point) => (
          <span
            key={`${point.listType}-${point.section}-${point.year ?? ''}-${point.snapshotAt}`}
            className="inline-flex items-center gap-1 rounded-md bg-surface-100 px-1.5 py-0.5 text-[11px] text-surface-600 dark:bg-surface-800 dark:text-surface-300"
          >
            <span>{t(`jav:rankingHistory.listType.${point.listType}`, { defaultValue: point.listType })}</span>
            <span className="font-semibold text-primary-600 dark:text-primary-300">#{point.rank}</span>
            <span className="text-surface-400">{formatMonth(point.snapshotAt)}</span>
          </span>
        ))}
      </div>
    </div>
  );
};
