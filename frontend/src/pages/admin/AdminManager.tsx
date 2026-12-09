import React, { useState, useEffect, useCallback } from 'react';
import { useLocation } from 'react-router-dom';
import { UsersTab } from './UsersTab';
import { SessionsTab } from './SessionsTab';
import { ActionsTab } from './ActionsTab';
import { EmailLogsTab } from './EmailLogsTab';
import { AnalyticsTab } from './AnalyticsTab';
import { TrendsTab } from './TrendsTab';
import { ReportsTab } from './ReportsTab';
import { RolesTab } from './RolesTab';
import { CleanupTab } from './CleanupTab';
import { ConfigTab } from './ConfigTab';
import { FeedbackTab } from './FeedbackTab';
import { AnnouncementTab } from './AnnouncementTab';
import { ObservabilityTab } from './ObservabilityTab';
import { DataStorageTab } from './DataStorageTab';
import { ActivityRankingTab } from './ActivityRankingTab';
import { AliasTab } from './AliasTab';
import { RankingsArchiveTab } from './RankingsArchiveTab';
import { SourcesTab } from './SourcesTab';
import { PlayPlatformsTab } from './PlayPlatformsTab';
import { PostsTab } from './PostsTab';
import { JavdbSessionTab } from './JavdbSessionTab';

type TabType = 'users' | 'sessions' | 'actions' | 'email-logs' | 'analytics' | 'observability' | 'trends' | 'activity-ranking' | 'reports' | 'roles' | 'config' | 'cleanup' | 'feedback' | 'announcements' | 'data-storage' | 'rankings-archive' | 'aliases' | 'sources' | 'play-platforms' | 'posts' | 'javdb-session';

export const AdminManager: React.FC = () => {
  const location = useLocation();

  const getTabFromPath = useCallback((): TabType => {
    const p = location.pathname;
    if (p.includes('/posts')) return 'posts';
    if (p.includes('/javdb-session')) return 'javdb-session';
    if (p.includes('/play-platforms')) return 'play-platforms';
    if (p.includes('/sources')) return 'sources';
    if (p.includes('/sessions')) return 'sessions';
    if (p.includes('/actions')) return 'actions';
    if (p.includes('/email-logs')) return 'email-logs';
    if (p.includes('/analytics')) return 'analytics';
    if (p.includes('/observability')) return 'observability';
    if (p.includes('/trends')) return 'trends';
    if (p.includes('/activity-ranking')) return 'activity-ranking';
    if (p.includes('/reports')) return 'reports';
    if (p.includes('/roles')) return 'roles';
    if (p.includes('/config')) return 'config';
    if (p.includes('/cleanup')) return 'cleanup';
    if (p.includes('/feedback')) return 'feedback';
    if (p.includes('/announcements')) return 'announcements';
    if (p.includes('/aliases')) return 'aliases';
    if (p.includes('/data-storage')) return 'data-storage';
    if (p.includes('/rankings-archive')) return 'rankings-archive';
    return 'users';
  }, [location.pathname]);

  const [activeTab, setActiveTab] = useState<TabType>(getTabFromPath);
  useEffect(() => { setActiveTab(getTabFromPath()); }, [location.pathname, getTabFromPath]);

  return (
    <div className="space-y-6">
      {activeTab === 'users' && <UsersTab />}
      {activeTab === 'sessions' && <SessionsTab />}
      {activeTab === 'actions' && <ActionsTab />}
      {activeTab === 'email-logs' && <EmailLogsTab />}
      {activeTab === 'analytics' && <AnalyticsTab />}
      {activeTab === 'observability' && <ObservabilityTab />}
      {activeTab === 'trends' && <TrendsTab />}
      {activeTab === 'activity-ranking' && <ActivityRankingTab />}
      {activeTab === 'reports' && <ReportsTab />}
      {activeTab === 'roles' && <RolesTab />}
      {activeTab === 'config' && <ConfigTab />}
      {activeTab === 'cleanup' && <CleanupTab />}
      {activeTab === 'feedback' && <FeedbackTab />}
      {activeTab === 'announcements' && <AnnouncementTab />}
      {activeTab === 'data-storage' && <DataStorageTab />}
      {activeTab === 'rankings-archive' && <RankingsArchiveTab />}
      {activeTab === 'aliases' && <AliasTab />}
      {activeTab === 'sources' && <SourcesTab />}
      {activeTab === 'play-platforms' && <PlayPlatformsTab />}
      {activeTab === 'posts' && <PostsTab />}
      {activeTab === 'javdb-session' && <JavdbSessionTab />}
    </div>
  );
};
