/**
 * 本地库只读 API：按番号或类别读取已采集的记录与磁力，不访问外部站点。
 */

import { apiClient } from './client';

export interface LibraryMagnet {
  name: string;
  magnet: string;
  size?: string;
  date?: string;
  isHD?: boolean;
}

export interface LibraryJavDetail {
  code: string;
  title: string;
  cover?: string;
  releaseDate?: string;
  duration?: string;
  publisher?: string;
  director?: string;
  maker?: string;
  series?: string;
  /** JavBus 樣品圖像（预览图） */
  sampleImages?: string[];
  tags: string[];
  actresses: string[];
  detailUrl?: string;
  magnets: LibraryMagnet[];
}

export interface LibraryLookup {
  found: boolean;
  detailCompleted: boolean;
  detail?: LibraryJavDetail;
}

export type LibraryRecordType = 'jav' | 'anime' | 'movie' | 'manga' | 'novel';

export interface LibraryRecordSource {
  sourceName: string;
  sourceType: string | null;
  sourceUrl: string | null;
  sourceData: Record<string, unknown>;
}

export interface LibraryRecord {
  id: string;
  recordType: LibraryRecordType;
  title: string;
  cover?: string;
  code?: string;
  actors: string[];
  duration?: string;
  releaseDate?: string;
  publisher?: string;
  tags: string[];
  rating?: string;
  detailCompleted: boolean;
  contentData: Record<string, unknown>;
  sources: LibraryRecordSource[];
  firstSeenAt: number;
  lastUpdatedAt: number;
}

export interface LibraryRecordLookup {
  found: boolean;
  record?: LibraryRecord;
}

export interface LibraryRecordQuery {
  type?: string;
  code?: string;
  url?: string;
  title?: string;
}

export interface LibrarySearchItem {
  id: string;
  recordType: LibraryRecordType;
  title: string;
  cover?: string;
  code?: string;
  actors: string[];
  releaseDate?: string;
  publisher?: string;
  tags: string[];
  rating?: string;
  detailCompleted: boolean;
  lastUpdatedAt: number;
}

export interface LibrarySearchQuery {
  q: string;
  type?: LibraryRecordType;
  page?: number;
  pageSize?: number;
}

export interface LibrarySearchResult {
  items: LibrarySearchItem[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
}

/** 本地库查询接口；found=false 表示该条目尚未采集或详情未补全。 */
export const libraryApi = {
  /** 本地库里已采集的 JAV 详情（含磁力）；只读本地，不访问外部站点 */
  getJavDetail: async (code: string): Promise<LibraryLookup> => {
    const res = await apiClient.get<{ success: boolean; data: LibraryLookup }>(`/jav/library/${encodeURIComponent(code)}`);
    return res.data;
  },

  /** 按类别 + code/url/标题读取单条本地库记录（历史/收藏的详情卡片） */
  getRecord: async (query: LibraryRecordQuery): Promise<LibraryRecordLookup> => {
    const params = new URLSearchParams();
    if (query.type) params.set('type', query.type);
    if (query.code) params.set('code', query.code);
    if (query.url) params.set('url', query.url);
    if (query.title) params.set('title', query.title);
    const res = await apiClient.get<{ success: boolean; data: LibraryRecordLookup }>(
      `/library/record?${params.toString()}`
    );
    return res.data;
  },

  /** 按关键词分页检索本地库已采集记录 */
  search: async (query: LibrarySearchQuery): Promise<LibrarySearchResult> => {
    const params = new URLSearchParams();
    params.set('q', query.q);
    if (query.type) params.set('type', query.type);
    if (query.page) params.set('page', String(query.page));
    if (query.pageSize) params.set('pageSize', String(query.pageSize));
    const res = await apiClient.get<{ success: boolean; data: LibrarySearchResult }>(
      `/library/search?${params.toString()}`
    );
    return res.data;
  },

  /** 强制回源 JavBus 重新解析并覆盖 JAV 记录预览图，返回最新图片地址列表 */
  refreshJavSampleImages: async (code: string): Promise<string[]> => {
    const res = await apiClient.post<{ success: boolean; data: { sampleImages: string[] } }>(
      `/library/jav/${encodeURIComponent(code)}/sample-images/refresh`,
      {}
    );
    return res.data.sampleImages;
  },
};
