/**
 * 在线播放平台前端模型：从共享包转出 API 契约，并补充管理页使用的树形响应。
 */
import type { PlayPlatform } from '@codeseek/shared';

export type {
  PlayPlatform,
  CreatePlayPlatformRequest,
  UpdatePlayPlatformRequest,
} from '@codeseek/shared';

/** 个人中心平台管理响应：系统平台只读，我的平台可增删改 */
export interface PlayPlatformTree {
  system: PlayPlatform[];
  mine: PlayPlatform[];
}
