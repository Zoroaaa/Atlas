/**
 * 在线播放平台 API：读取本人可见平台、维护个人平台；系统平台走管理后台接口。
 *
 * 约束：写操作先经共享 zod schema 校验，错误文案与后端 validateBody 保持一致。
 */
import { apiClient } from './client';
import { parseRequest } from '../validation';
import type {
  PlayPlatform,
  PlayPlatformTree,
  CreatePlayPlatformRequest,
  UpdatePlayPlatformRequest,
} from '@/types';

interface PlayPlatformResponse {
  success: boolean;
  data: PlayPlatform;
  message?: string;
}

interface PlayPlatformListResponse {
  success: boolean;
  data: PlayPlatformTree;
  message?: string;
}

interface AdminPlayPlatformListResponse {
  success: boolean;
  data: { platforms: PlayPlatform[] };
  message?: string;
}

/** 在线播放平台增删改查；系统平台接口仅管理员可用。 */
export const playPlatformApi = {
  getMine: async (): Promise<PlayPlatformListResponse> => {
    return apiClient.get('/play-platforms');
  },

  getAdmin: async (): Promise<AdminPlayPlatformListResponse> => {
    return apiClient.get('/admin/play-platforms');
  },

  createMine: async (data: CreatePlayPlatformRequest): Promise<PlayPlatformResponse> => {
    const { createPlayPlatformSchema } = await import('@codeseek/shared/schemas/playPlatforms');
    const payload = await parseRequest<CreatePlayPlatformRequest>(createPlayPlatformSchema, data);
    return apiClient.post('/play-platforms/mine', payload);
  },

  updateMine: async (id: string, data: UpdatePlayPlatformRequest): Promise<PlayPlatformResponse> => {
    const { updatePlayPlatformSchema } = await import('@codeseek/shared/schemas/playPlatforms');
    const payload = await parseRequest<UpdatePlayPlatformRequest>(updatePlayPlatformSchema, data);
    return apiClient.put(`/play-platforms/mine/${id}`, payload);
  },

  deleteMine: async (id: string): Promise<{ success: boolean; message?: string }> => {
    return apiClient.delete(`/play-platforms/mine/${id}`);
  },

  createSystem: async (data: CreatePlayPlatformRequest): Promise<PlayPlatformResponse> => {
    const { createPlayPlatformSchema } = await import('@codeseek/shared/schemas/playPlatforms');
    const payload = await parseRequest<CreatePlayPlatformRequest>(createPlayPlatformSchema, data);
    return apiClient.post('/admin/play-platforms', payload);
  },

  updateSystem: async (id: string, data: UpdatePlayPlatformRequest): Promise<PlayPlatformResponse> => {
    const { updatePlayPlatformSchema } = await import('@codeseek/shared/schemas/playPlatforms');
    const payload = await parseRequest<UpdatePlayPlatformRequest>(updatePlayPlatformSchema, data);
    return apiClient.put(`/admin/play-platforms/${id}`, payload);
  },

  deleteSystem: async (id: string): Promise<{ success: boolean; message?: string }> => {
    return apiClient.delete(`/admin/play-platforms/${id}`);
  },
};
