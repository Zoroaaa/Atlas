/**
 * 管理后台在线播放平台管理（/admin-panel/play-platforms）：维护系统平台。
 */
import React from 'react';
import { PlayPlatformManagementPage } from '@/components/playPlatforms/PlayPlatformManagementPage';

export const PlayPlatformsTab: React.FC = () => <PlayPlatformManagementPage scope="admin" />;

PlayPlatformsTab.displayName = 'PlayPlatformsTab';
