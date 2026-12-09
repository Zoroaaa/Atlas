/**
 * 在线播放平台契约：ownerId 为 null 表示系统平台（管理员维护），否则为用户私有平台。
 */
export interface PlayPlatform {
  id: string;
  /** 内容类别，当前只有 jav；后续其它搜索类别接入时复用 */
  category: string;
  name: string;
  /** 播放地址模板，{code} 会被替换为番号 */
  urlTemplate: string;
  /** 路径末尾补斜杠（Jable 等站点要求） */
  trailingSlash: boolean;
  displayOrder: number;
  isSystem: boolean;
  ownerId: string | null;
}

export type { CreatePlayPlatformRequest, UpdatePlayPlatformRequest } from '../schemas/playPlatforms';
