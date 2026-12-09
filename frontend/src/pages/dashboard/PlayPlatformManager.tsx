/**
 * 个人中心在线播放平台管理（/dashboard/play-platforms）：维护本人的播放平台。
 */
import React from 'react';
import { PlayPlatformManagementPage } from '@/components/playPlatforms/PlayPlatformManagementPage';

export const PlayPlatformManager: React.FC = () => <PlayPlatformManagementPage scope="user" />;

PlayPlatformManager.displayName = 'PlayPlatformManager';
