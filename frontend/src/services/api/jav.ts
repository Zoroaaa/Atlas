import { apiClient } from './client';
import type {
  ActressDetailResult,
  ActressLibraryResult,
  GenreRecommendationResult,
  GenreWorksResult,
  JavRankingArchiveCycle,
  JavRankingArchiveEntries,
  JavRankingPeriod,
  JavRankingSection,
  JavTagListResult,
} from '@/types';

export interface JavApiResponse<T> {
  success: boolean;
  data?: T;
  message?: string;
  error?: { code?: string; message?: string };
}

export interface JavRankingHistoryPoint {
  listType: string;
  section: string;
  year: number | null;
  snapshotAt: number;
  rank: number;
}

export const javApi = {
  /** 某番号的近期上榜记录；详情页按需查询，不参与列表批量请求 */
  rankingHistory: async (code: string, limit = 8): Promise<JavApiResponse<JavRankingHistoryPoint[]>> => {
    return apiClient.get<JavApiResponse<JavRankingHistoryPoint[]>>(
      `/jav/rankings/history?code=${encodeURIComponent(code)}&limit=${limit}`
    );
  },

  genreRecommendations: async (refresh = false): Promise<JavApiResponse<GenreRecommendationResult>> => {
    return apiClient.get<JavApiResponse<GenreRecommendationResult>>(
      `/jav/genre-recommendations?refresh=${refresh ? 1 : 0}&_t=${Date.now()}`
    );
  },

  genreWorks: async (params: {
    genre: string;
    refresh?: boolean;
    prevPage?: number;
  }): Promise<JavApiResponse<GenreWorksResult>> => {
    const query = new URLSearchParams({
      genre: params.genre,
      refresh: params.refresh ? '1' : '0',
      _t: String(Date.now()),
    });
    if (params.prevPage && params.prevPage > 0) {
      query.set('prevPage', String(params.prevPage));
    }
    return apiClient.get<JavApiResponse<GenreWorksResult>>(`/jav/genre-works?${query.toString()}`);
  },

  /** 周榜/月榜历史终榜期次 */
  rankingArchive: async (params: {
    listType: JavRankingPeriod;
    section: JavRankingSection;
  }): Promise<JavApiResponse<{ items: JavRankingArchiveCycle[]; total: number }>> => {
    const query = new URLSearchParams({
      listType: params.listType,
      section: params.section,
      _t: String(Date.now()),
    });
    return apiClient.get<JavApiResponse<{ items: JavRankingArchiveCycle[]; total: number }>>(
      `/jav/rankings/archive?${query.toString()}`
    );
  },

  /** 某期历史终榜的完整条目 */
  rankingArchiveEntries: async (snapshotKey: string): Promise<JavApiResponse<JavRankingArchiveEntries>> => {
    return apiClient.get<JavApiResponse<JavRankingArchiveEntries>>(
      `/jav/rankings/archive/entries?snapshotKey=${encodeURIComponent(snapshotKey)}`
    );
  },

  /** 全部 JAV 标签：按本地库作品数倒序分页 */
  genreList: async (page = 1, pageSize = 24): Promise<JavApiResponse<JavTagListResult>> => {
    return apiClient.get<JavApiResponse<JavTagListResult>>(
      `/jav/genre-list?page=${page}&pageSize=${pageSize}`
    );
  },

  /** 全部女优：按本地库作品数倒序分页 */
  actressesAll: async (page = 1, pageSize = 30): Promise<JavApiResponse<ActressLibraryResult>> => {
    return apiClient.get<JavApiResponse<ActressLibraryResult>>(
      `/jav/actresses/all?page=${page}&pageSize=${pageSize}`
    );
  },

  /** 女优详情展开：资料（第 1 页）+ 指定页作品，作品会异步写入本地库 */
  actressDetail: async (name: string, page = 1): Promise<JavApiResponse<ActressDetailResult>> => {
    return apiClient.get<JavApiResponse<ActressDetailResult>>(
      `/jav/actress-detail?name=${encodeURIComponent(name)}&page=${page}`
    );
  },
};
