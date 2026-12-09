/**
 * 在线播放平台查询：个人中心与播放弹窗共用同一份「系统 + 我的」数据。
 */
import { useQuery } from '@tanstack/react-query';
import { playPlatformApi } from '@/services/api';

export const playPlatformKeys = {
  mine: ['playPlatforms', 'mine'] as const,
  admin: ['playPlatforms', 'admin'] as const,
};

/** 当前用户可见的平台：系统平台 + 本人私有平台 */
export function useMyPlayPlatforms(enabled = true) {
  return useQuery({
    queryKey: playPlatformKeys.mine,
    enabled,
    // 平台列表变更频率低，详情卡每次挂载都回源没有意义；管理页保存后会主动失效
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const response = await playPlatformApi.getMine();
      if (response.success && response.data) {
        return response.data;
      }
      throw new Error('获取在线播放平台失败');
    },
  });
}

/** 管理后台：系统平台列表 */
export function useAdminPlayPlatforms(enabled = true) {
  return useQuery({
    queryKey: playPlatformKeys.admin,
    enabled,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const response = await playPlatformApi.getAdmin();
      if (response.success && response.data) {
        return response.data.platforms;
      }
      throw new Error('获取系统在线播放平台失败');
    },
  });
}
