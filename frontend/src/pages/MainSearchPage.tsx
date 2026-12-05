/**
 * 搜索结果主页（/main）：搜索顶栏、结果工作台与源看板。
 * 数据来源：搜索 / 建议 / JAV 详情各走对应 hook，收藏与历史走 react-query。
 * URL 契约：tab / q / sub 决定当前视图，刷新与前进后退都必须能恢复。
 * 断点策略：<lg 由 UnifiedNavBar + MobileTabBar 导航，≥lg 交给 AppShell 侧栏。
 */
import React, { useState, useEffect, useCallback, useRef } from 'react';
import clsx from 'clsx';
import { Search, Sparkles, Tags, Trophy, Users } from 'lucide-react';
import { useAuthStore, useSourceStore, useProxyStore } from '@/stores';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { SearchTabType, JavSubMode } from '@/types/source';
import type { JavEnrichedData } from '@/types/search';
import { TAB_IDS, JAV_SUB_MODES } from '@/types/source';
import {
  AnnouncementBar,
  SearchDock,
  SearchWorkspace,
  SourceBoard,
} from '@/components/search';
import { UnifiedNavBar } from '@/components/layout';
import { AppShell } from '@/components/layout/AppShell';
import { Panel, PanelSection, EmptyBlock } from '@/components/workbench';
import { MobileIdleHome } from '@/components/home-mobile';
import type { DiscoverSection } from '@/components/home-mobile';
import { useIsDesktop } from '@/hooks';
import { useSearchFlow } from '@/hooks/useSearchFlow';
import { useCacheSync } from '@/hooks/useCacheSync';
import { useFavoritesManager } from '@/hooks/useFavoritesManager';
import { useSearchHistoryManager } from '@/hooks/useSearchHistoryManager';
import { useJavSearchFlow } from '@/hooks/useJavSearchFlow';
import { useSourceManager } from '@/hooks/useSourceManager';
import { FeedbackButton } from '@/components/feedback';
import { SEARCH_TABS } from '@/config/tabs';
import { useTranslation } from 'react-i18next';
import { useRouteEnterAnimation } from '@/hooks/useRouteEnterAnimation';
import { usePullToRefresh } from '@/components/layout/PullToRefresh';

/** 搜索主页；自身不请求数据，只编排各类 hook 与结果视图。 */
export const MainSearchPage: React.FC = () => {
  const { t } = useTranslation(['tabs', 'home', 'search']);
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, isAuthenticated } = useAuthStore();
  const { activeTab, setActiveTab } = useSourceStore();
  const { isEnabled: isProxyEnabled, initializeProxy } = useProxyStore();
  const isDesktop = useIsDesktop();
  const pageRef = useRouteEnterAnimation<HTMLDivElement>();

  const javFlow = useJavSearchFlow();
  const sourceManager = useSourceManager();
  const [javSubMode, setJavSubMode] = useState<JavSubMode>('code');

  // ── URL 同步 ─────────────────────────────
  const programmaticUrlRef = useRef(false);
  // 已处理过的搜索签名（tab|q|sub）：排序/筛选只改 sort/filter，不改变签名，避免重复发起搜索
  const lastHandledUrlRef = useRef<string | null>(null);
  const handleSearchUrlSync = useCallback((keyword: string, subMode?: JavSubMode) => {
    programmaticUrlRef.current = true;
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('tab', activeTab);
      next.set('q', keyword);
      if (activeTab === 'jav') next.set('sub', subMode ?? javSubMode);
      else next.delete('sub');
      return next;
    }, { replace: true });
  }, [setSearchParams, activeTab, javSubMode]);

  const searchFlow = useSearchFlow({
    activeTab,
    fetchJavDetail: javFlow.fetchJavDetail,
    resetJavDetail: javFlow.resetJavDetail,
    javEnrichedDetail: javFlow.javEnrichedDetail,
    setJavEnrichedDetail: javFlow.setJavEnrichedDetail,
    javSubMode,
    onSearch: handleSearchUrlSync,
  });

  const favoritesManager = useFavoritesManager({ keyword: searchFlow.keyword });
  const historyManager = useSearchHistoryManager();

  usePullToRefresh(async () => {
    if (searchFlow.hasSearched && searchFlow.keyword.trim()) {
      await searchFlow.handleSearch(searchFlow.keyword, searchFlow.enrichedPage || 1);
    }
  });

  const javEnrichedData = searchFlow.enrichedData?.resultType === 'jav'
    ? (searchFlow.enrichedData as JavEnrichedData)
    : null;
  const javRelatedSeed = javEnrichedData
    ? javEnrichedData.detail
      ? {
          code: javEnrichedData.detail.code,
          actors: javEnrichedData.detail.actresses,
          tags: javEnrichedData.detail.tags,
          publisher: javEnrichedData.detail.publisher || javEnrichedData.detail.maker,
        }
      : javSubMode === 'actress' && javEnrichedData.normalizedKeyword
        ? { actress: javEnrichedData.normalizedKeyword }
        : undefined
    : undefined;
  const javExcludeCodes = javEnrichedData
    ? [
        ...(javEnrichedData.detail ? [javEnrichedData.detail.code] : []),
        ...((javEnrichedData.actressWorks || []).map((work) => work.code)),
      ]
    : [];

  // 搜索结束后刷新配额展示（isSearching 由 true 落回 false 视为一次搜索完成）
  const [quotaRefreshKey, setQuotaRefreshKey] = useState(0);
  const wasSearchingRef = useRef(false);
  useEffect(() => {
    if (wasSearchingRef.current && !searchFlow.isSearching) {
      setQuotaRefreshKey((key) => key + 1);
    }
    wasSearchingRef.current = searchFlow.isSearching;
  }, [searchFlow.isSearching]);

  // ── URL 初始化与前进后退恢复 ─────────────────────────────
  // 先同步 tab，再发搜索：直链/刷新时 handleSearch 闭包里的 activeTab 还是上一次的值
  useEffect(() => {
    const qParam = searchParams.get('q');
    const tabParam = searchParams.get('tab');
    const subParam = searchParams.get('sub');

    // 兼容旧链接：?tab=community 直接跳转社区页
    if (tabParam === 'community') {
      navigate('/community', { replace: true });
      return;
    }

    const nextTab = tabParam && TAB_IDS.includes(tabParam as SearchTabType)
      ? (tabParam as SearchTabType)
      : null;

    if (nextTab && nextTab !== activeTab) {
      setActiveTab(nextTab);
      if (qParam) return; // 等 activeTab 更新后本 effect 会再次执行
    }

    let overrideSubMode: JavSubMode | undefined;
    if (subParam && JAV_SUB_MODES.includes(subParam as JavSubMode)) {
      overrideSubMode = subParam as JavSubMode;
      if (overrideSubMode !== javSubMode) setJavSubMode(overrideSubMode);
    }

    const signature = `${nextTab ?? activeTab}|${qParam ?? ''}|${overrideSubMode ?? ''}`;
    const isProgrammatic = programmaticUrlRef.current;
    if (isProgrammatic) {
      programmaticUrlRef.current = false;
      // 主动搜索已由调用方发起，仅记录签名，避免随后 sort/filter 变化被误判成新搜索
      if (qParam) lastHandledUrlRef.current = signature;
      return;
    }
    if (!qParam) return;
    // 刷新/前进后退时仅当搜索签名变化才重新请求，排序/筛选切换不触发搜索
    if (lastHandledUrlRef.current === signature) return;
    lastHandledUrlRef.current = signature;

    searchFlow.setKeyword(qParam);
    searchFlow.handleSearch(qParam, 1, overrideSubMode);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, activeTab]);

  useEffect(() => { initializeProxy(); }, [initializeProxy]);
  useCacheSync();

  // ── Tab 切换 ─────────────────────────────
  const handleTabChange = useCallback((tab: SearchTabType) => {
    if (tab === 'community') { navigate('/community'); return; }
    setActiveTab(tab);
    programmaticUrlRef.current = true;
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('tab', tab);
      if (searchFlow.keyword.trim()) next.set('q', searchFlow.keyword.trim());
      else next.delete('q');
      if (tab === 'jav') next.set('sub', javSubMode);
      else next.delete('sub');
      // 类别切换后上一类的 sort/filter 枚举不再适用，必须清掉
      next.delete('sort');
      next.delete('filter');
      return next;
    }, { replace: true });
    searchFlow.resetResults();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setActiveTab, setSearchParams, navigate, searchFlow.keyword, searchFlow.resetResults, javSubMode]);

  const isAdmin = isAuthenticated && user != null && (user.role === 'admin' || user.role === 'super_admin');

  const handleActressWorkClick = (code: string) => {
    setJavSubMode('code');
    searchFlow.setKeyword(code);
    searchFlow.handleSearch(code, 1, 'code');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleActressClick = (name: string) => {
    setJavSubMode('actress');
    searchFlow.setKeyword(name);
    searchFlow.handleSearch(name, 1, 'actress');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSubModeChange = (mode: JavSubMode) => {
    setJavSubMode(mode);
    programmaticUrlRef.current = true;
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('tab', 'jav');
      next.set('sub', mode);
      if (searchFlow.keyword.trim()) next.set('q', searchFlow.keyword.trim());
      else next.delete('q');
      // 子模式切换后磁力排序等控件不适用，清掉遗留参数
      next.delete('sort');
      next.delete('filter');
      return next;
    }, { replace: true });
  };

  const handleExitResults = useCallback(() => {
    searchFlow.resetResults();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchFlow.resetResults]);

  // 完整列表统一放在独立页面，首页只保留入口
  const handleOpenDiscover = useCallback((section: DiscoverSection) => {
    navigate(`/discover/${section}`);
  }, [navigate]);

  // 记录进入源看板前的搜索 Tab，供"返回搜索"回退（深链默认 jav）
  const lastSearchTabRef = useRef<SearchTabType>('jav');
  useEffect(() => {
    if (activeTab !== 'sources' && activeTab !== 'community') {
      lastSearchTabRef.current = activeTab;
    }
  }, [activeTab]);
  const handleBackToSearch = useCallback(() => {
    handleTabChange(lastSearchTabRef.current);
  }, [handleTabChange]);

  const showIdleHint = activeTab !== 'jav'
    && activeTab !== 'sources'
    && (!isAuthenticated || historyManager.searchHistory.length === 0);

  return (
    <AppShell onSearchTabChange={handleTabChange}>
    <div ref={pageRef} className={clsx('page-bg', !isDesktop && 'min-h-screen pb-[calc(3.5rem+env(safe-area-inset-bottom))] lg:pb-0')}>
      {!isDesktop ? (
        <UnifiedNavBar activeTab={activeTab} onTabChange={handleTabChange} isAuthenticated={isAuthenticated} user={user} isAdmin={isAdmin} />
      ) : null}

      <main className="mx-auto w-full max-w-[1440px] px-4 py-4 sm:px-6 sm:py-6 lg:px-8">
        <header className="mb-4 sm:mb-5">
          <h1 className="type-page-title text-heading">
            {t('home:javSubmode.greeting')}，<span className="bg-gradient-to-r from-primary-600 to-accent-600 bg-clip-text text-transparent">
              {isAuthenticated ? user?.username : t('home:javSubmode.guest')}
            </span> 👋
          </h1>
          <p className="type-meta mt-1">{t(SEARCH_TABS[activeTab].descriptionKey)}</p>
        </header>

        <Panel>
          <AnnouncementBar />

          {activeTab !== 'sources' ? (
            <SearchDock
              activeTab={activeTab}
              javSubMode={javSubMode}
              onSubModeChange={handleSubModeChange}
              keyword={searchFlow.keyword}
              setKeyword={searchFlow.setKeyword}
              isSearching={searchFlow.isSearching}
              onSubmit={() => searchFlow.handleSearch()}
              onKeyDown={searchFlow.handleKeyDown}
              suggestions={searchFlow.suggestions}
              isLoadingSuggestions={searchFlow.isLoadingSuggestions}
              showSuggestions={searchFlow.showSuggestions}
              onSuggestionSelect={searchFlow.handleSuggestionSelect}
              onCloseSuggestions={() => searchFlow.setShowSuggestions(false)}
              quotaRefreshKey={quotaRefreshKey}
              javFormatHintVisible={searchFlow.javFormatHintVisible}
            />
          ) : null}

          {activeTab === 'sources' ? (
            <SourceBoard onBackToSearch={handleBackToSearch} />
          ) : searchFlow.hasSearched ? (
            <SearchWorkspace
              activeTab={activeTab}
              javSubMode={javSubMode}
              searchFlow={searchFlow}
              javFlow={javFlow}
              favoritesManager={favoritesManager}
              sourceManager={sourceManager}
              isAuthenticated={isAuthenticated}
              isProxyEnabled={isProxyEnabled}
              navigate={navigate}
              onExit={handleExitResults}
              onActressWorkClick={handleActressWorkClick}
              onActressClick={handleActressClick}
              javRelatedSeed={javRelatedSeed}
              javExcludeCodes={javExcludeCodes}
            />
          ) : (
            <div className="border-t border-surface-100 dark:border-surface-800/70">
              {activeTab === 'jav' ? (
                isDesktop ? (
                  <div className="px-4 py-6 sm:px-5">
                    <p className="type-meta mb-3">{t('home:mobileHome.desktopHint')}</p>
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                      {([
                        ['recommend', Sparkles],
                        ['rankings', Trophy],
                        ['top250', Trophy],
                        ['genres', Tags],
                        ['actresses', Users],
                      ] as const).map(([key, Icon]) => (
                        <button
                          key={key}
                          type="button"
                          onClick={() => handleOpenDiscover(key)}
                          className="flex flex-col items-start gap-2 rounded-xl border border-surface-200/80 bg-white px-3 py-3 text-left transition-all hover:-translate-y-0.5 hover:border-primary-300 dark:border-surface-800/80 dark:bg-surface-900/40 dark:hover:border-primary-700"
                        >
                          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary-50 text-primary-600 dark:bg-primary-500/10 dark:text-primary-300">
                            <Icon className="h-4 w-4" />
                          </span>
                          <span className="text-xs font-semibold text-surface-700 dark:text-surface-300">
                            {t(`home:mobileHome.discoverPage.sections.${key}`)}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <MobileIdleHome
                    onOpenDiscover={handleOpenDiscover}
                    favoritesTotal={favoritesManager.favoritesTotal}
                    historyTotal={historyManager.historyTotal}
                  />
                )
              ) : showIdleHint ? (
                <PanelSection className="p-4 sm:p-5">
                  <EmptyBlock
                    icon={<Search className="h-8 w-8" />}
                    title={t(SEARCH_TABS[activeTab].placeholderKey)}
                    hint={t(SEARCH_TABS[activeTab].descriptionKey)}
                    className="bg-transparent"
                  />
                </PanelSection>
              ) : null}
            </div>
          )}
        </Panel>
      </main>

      <FeedbackButton />
    </div>
    </AppShell>
  );
};
