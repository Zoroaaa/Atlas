/**
 * JavBus 实体作品加载：有 path 直接取作品，老记录缺 path 时用 code 回源解析。
 *
 * 供详情弹窗（JavEntityWorksPanel）与实体聚合页共用，避免两处各写一份解析逻辑。
 */
import { useEffect, useState } from 'react';
import { apiClient } from '@/services/api';
import type { JavEntityLink, JavEntityTarget, JavEntityWorkItem } from '@/types';

interface EntityWorksData {
  path: string;
  externalUrl?: string;
  items: JavEntityWorkItem[];
}

interface EntityLinksData {
  directorLinks?: JavEntityLink[];
  makerLinks?: JavEntityLink[];
  publisherLinks?: JavEntityLink[];
  seriesLinks?: JavEntityLink[];
  tagLinks?: JavEntityLink[];
}

export type JavEntityWorksStatus = 'idle' | 'loading' | 'success' | 'error';

const LINKS_KEY: Record<JavEntityTarget['kind'], keyof EntityLinksData> = {
  director: 'directorLinks',
  studio: 'makerLinks',
  label: 'publisherLinks',
  series: 'seriesLinks',
  tag: 'tagLinks',
};

const pickPath = (data: EntityLinksData, target: JavEntityTarget): string | undefined => {
  const links = data[LINKS_KEY[target.kind]] ?? [];
  if (links.length === 0) return undefined;
  const exact = links.find((link) => link.name === target.name);
  if (exact) return exact.path;
  // 多值字段用 " / " 拼接（如发行商 A / B），按包含关系回退到第一个匹配
  return (links.find((link) => target.name.includes(link.name)) ?? links[0])?.path;
};

/** 加载实体作品；entity 为 null 时重置为空闲态 */
export function useJavEntityWorks(entity: JavEntityTarget | null) {
  const [items, setItems] = useState<JavEntityWorkItem[]>([]);
  const [externalUrl, setExternalUrl] = useState<string | undefined>();
  const [status, setStatus] = useState<JavEntityWorksStatus>('idle');
  const [reloadKey, setReloadKey] = useState(0);
  // 老记录没有实体链接时由 resolve 接口补出路径，关注按钮要用解析后的路径
  const [resolvedPath, setResolvedPath] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (!entity) {
      setStatus('idle');
      setItems([]);
      setExternalUrl(undefined);
      setResolvedPath(undefined);
      return;
    }

    let cancelled = false;
    const load = async () => {
      setStatus('loading');
      setItems([]);
      setExternalUrl(undefined);
      setResolvedPath(entity.path);
      try {
        let path = entity.path;
        if (!path) {
          if (!entity.code) throw new Error('missing entity code');
          const resolution = await apiClient.get<{ success: boolean; data?: EntityLinksData }>(
            `/jav/entity/resolve?code=${encodeURIComponent(entity.code)}`
          );
          path = resolution.data ? pickPath(resolution.data, entity) : undefined;
          if (!path) throw new Error('entity link not found');
        }

        const response = await apiClient.get<{ success: boolean; data?: EntityWorksData }>(
          `/jav/entity?path=${encodeURIComponent(path)}`
        );
        if (cancelled) return;
        setResolvedPath(path);
        setItems(response.data?.items ?? []);
        setExternalUrl(response.data?.externalUrl);
        setStatus('success');
      } catch (err) {
        if (cancelled) return;
        console.error('[useJavEntityWorks] load failed:', err);
        setStatus('error');
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [entity, reloadKey]);

  return {
    items,
    externalUrl,
    status,
    resolvedPath,
    reload: () => setReloadKey((value) => value + 1),
  };
}
