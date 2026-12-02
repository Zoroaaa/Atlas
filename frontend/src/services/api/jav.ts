import { apiClient } from './client';
import type { GenreRecommendationResult, GenreWorksResult } from '@/types';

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
};
