/**
 * 源看板：浏览已收录源并按大类/分类两级分组，支持单源与批量的启停、健康检查与详情查看。
 *
 * 约束：本组件不参与搜索链路；启停走用户源配置接口，写入成功后仅做本地状态同步，不回改服务端数据。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  Activity,
  ArrowLeft,
  ExternalLink,
  Loader2,
  Power,
  RefreshCw,
  Search,
  Settings2,
  X,
} from 'lucide-react';
import { clsx } from 'clsx';
import { sourceApi } from '@/services/api';
import { HelpLink } from '@/components/workbench';
import { useNotification } from '@/hooks/useNotification';
import { useProxyUrl } from '@/hooks';
import type {
  Category,
  MajorCategory,
  SourceBoardStats,
  SourceCatalogItem,
  SourceDetailPayload,
  UserSourceConfig,
} from '@/types';

const PAGE_SIZE = 24;

const siteTypeKey: Record<string, string> = {
  search: 'sourceBoard:siteTypes.search',
  browse: 'sourceBoard:siteTypes.browse',
  reference: 'sourceBoard:siteTypes.reference',
  enriched: 'sourceBoard:siteTypes.enriched',
};

type ScopeValue = 'all' | 'mine' | 'enabled' | 'searchable';
type SortValue = 'default' | 'name' | 'usage';

interface CheckResult {
  available: boolean;
  status: string;
  responseTime: number;
  note: string;
}

interface AvailabilitySummary {
  totalChecks: number;
  availableCount: number;
  availabilityRate: number;
  avgResponseTime: number;
}

interface AvailabilityPoint {
  status: string;
  available: boolean;
  responseTime: number;
  checkedAt: string;
  error: string | null;
}

interface GroupedCategory {
  id: string;
  name: string;
  icon?: string;
  items: SourceCatalogItem[];
}

interface GroupedMajor {
  id: string;
  name: string;
  categories: GroupedCategory[];
}

export interface SourceBoardProps {
  /** 返回搜索：由父级决定回到上一个搜索 Tab，缺省回退到 jav */
  onBackToSearch?: () => void;
}

/** 源看板：浏览已收录源并管理启用状态与健康检查，不参与搜索请求编排 */
export const SourceBoard: React.FC<SourceBoardProps> = ({ onBackToSearch }) => {
  const { t } = useTranslation(['sourceBoard', 'tabs']);
  const navigate = useNavigate();
  const notification = useNotification();
  const toProxyUrl = useProxyUrl();

  // 所有写操作共用同一失败提示：避免各 handler 只写 finally 导致 Promise rejection 静默丢失
  const notifyActionFailed = useCallback(() => {
    notification.error(t('sourceBoard:actions.failedTitle'), t('sourceBoard:actions.failedMessage'));
  }, [notification, t]);

  const [stats, setStats] = useState<SourceBoardStats | null>(null);
  const [majorCategories, setMajorCategories] = useState<MajorCategory[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);

  const [keywordInput, setKeywordInput] = useState('');
  const [keyword, setKeyword] = useState('');
  const [majorCategoryId, setMajorCategoryId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [siteType, setSiteType] = useState('');
  const [scope, setScope] = useState<ScopeValue>('all');
  const [sort, setSort] = useState<SortValue>('default');

  const [items, setItems] = useState<SourceCatalogItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  const [checkMap, setCheckMap] = useState<Record<string, CheckResult>>({});
  const [checkingIds, setCheckingIds] = useState<Set<string>>(new Set());
  const [togglingIds, setTogglingIds] = useState<Set<string>>(new Set());

  const [detailId, setDetailId] = useState<string | null>(null);
  const [detail, setDetail] = useState<SourceDetailPayload | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailChecking, setDetailChecking] = useState(false);
  const [detailCheck, setDetailCheck] = useState<CheckResult | null>(null);
  const [availability, setAvailability] = useState<AvailabilitySummary | null>(null);
  const [availabilityHistory, setAvailabilityHistory] = useState<AvailabilityPoint[]>([]);
  const [availabilityLoading, setAvailabilityLoading] = useState(false);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchToggling, setBatchToggling] = useState(false);
  const [draftName, setDraftName] = useState('');
  const [draftSubtitle, setDraftSubtitle] = useState('');
  const [draftNotes, setDraftNotes] = useState('');
  const [savingCustom, setSavingCustom] = useState(false);
  const [customSaved, setCustomSaved] = useState(false);

  // 请求序号：分页追加与筛选并发时，只接受最后一次请求的响应，避免慢响应覆盖新列表
  const requestIdRef = useRef(0);

  const loadStats = useCallback(async () => {
    try {
      const response = await sourceApi.getSourceStats();
      if (response.success && response.data) setStats(response.data);
    } catch (err) {
      // 统计只是辅助信息：失败不阻塞源列表，也不弹 toast
      console.error('加载源统计失败:', err);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [majorRes] = await Promise.all([
          sourceApi.getMajorCategories(),
          loadStats(),
        ]);
        if (cancelled) return;
        if (majorRes.success) setMajorCategories(majorRes.data);
      } catch (err) {
        console.error('加载源大类失败:', err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadStats]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await sourceApi.getCategories(majorCategoryId || undefined);
        if (cancelled) return;
        if (response.success) setCategories(response.data);
      } catch (err) {
        console.error('加载源分类失败:', err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [majorCategoryId]);

  // 关键词输入防抖 300ms，避免逐字触发列表请求
  useEffect(() => {
    const timer = setTimeout(() => setKeyword(keywordInput.trim()), 300);
    return () => clearTimeout(timer);
  }, [keywordInput]);

  const fetchPage = useCallback(
    async (targetPage: number) => {
      const requestId = ++requestIdRef.current;
      setLoading(true);
      setError(null);
      try {
        const response = await sourceApi.getSourceCatalog({
          keyword: keyword || undefined,
          majorCategoryId: majorCategoryId || undefined,
          categoryId: categoryId || undefined,
          siteType: siteType || undefined,
          scope,
          sort,
          page: targetPage,
          pageSize: PAGE_SIZE,
        });
        if (requestId !== requestIdRef.current) return;
        if (!response.success) {
          setError(t('sourceBoard:list.error'));
          return;
        }
        setItems((prev) =>
          targetPage === 1 ? response.data.items : [...prev, ...response.data.items]
        );
        setTotal(response.data.total);
        setHasMore(response.data.hasMore);
        setPage(targetPage);
      } catch {
        if (requestId === requestIdRef.current) setError(t('sourceBoard:list.error'));
      } finally {
        if (requestId === requestIdRef.current) setLoading(false);
      }
    },
    [keyword, majorCategoryId, categoryId, siteType, scope, sort, t]
  );

  useEffect(() => {
    void fetchPage(1);
  }, [fetchPage, refreshKey]);

  // 后端返回扁平分页数据，这里按「大类 → 分类」两级分组；顺序沿用接口返回，不额外排序
  const groups = useMemo<GroupedMajor[]>(() => {
    const majors = new Map<string, GroupedMajor>();
    items.forEach((item) => {
      const majorKey = item.majorCategoryId || 'uncategorized';
      let major = majors.get(majorKey);
      if (!major) {
        major = {
          id: majorKey,
          name: item.majorCategoryName || t('sourceBoard:uncategorized'),
          categories: [],
        };
        majors.set(majorKey, major);
      }
      const categoryKey = item.categoryId;
      let category = major.categories.find((c) => c.id === categoryKey);
      if (!category) {
        category = {
          id: categoryKey,
          name: item.categoryName || t('sourceBoard:uncategorized'),
          icon: item.categoryIcon,
          items: [],
        };
        major.categories.push(category);
      }
      category.items.push(item);
    });
    return Array.from(majors.values());
  }, [items, t]);

  const handleRefresh = useCallback(() => {
    void loadStats();
    setRefreshKey((key) => key + 1);
  }, [loadStats]);

  const openDetail = useCallback(async (id: string) => {
    setDetailId(id);
    setDetail(null);
    setDetailCheck(null);
    setAvailability(null);
    setAvailabilityHistory([]);
    setDetailLoading(true);
    setAvailabilityLoading(true);
    setCustomSaved(false);
    try {
      const response = await sourceApi.getSourceById(id);
      if (response.success && response.data) {
        setDetail(response.data);
        setDraftName(response.data.userConfig?.customName || '');
        setDraftSubtitle(response.data.userConfig?.customSubtitle || '');
        setDraftNotes(response.data.userConfig?.notes || '');
      } else {
        setDetailId(null);
        notifyActionFailed();
      }
    } catch (err) {
      console.error('加载源详情失败:', err);
      setDetailId(null);
      notifyActionFailed();
    } finally {
      setDetailLoading(false);
    }
    try {
      // 可用率取最近 24 小时、最多 50 次的检查记录，避免陈旧的探测结果长期拉低展示
      const history = await sourceApi.getSourceStatusHistory(id, 50, 24);
      if (history.success && history.data) {
        setAvailability(history.data.summary);
        setAvailabilityHistory(history.data.history ?? []);
      }
    } catch (err) {
      console.error('加载源可用率失败:', err);
    } finally {
      setAvailabilityLoading(false);
    }
  }, [notifyActionFailed]);

  const handleDetailCheck = useCallback(async () => {
    if (!detailId) return;
    setDetailChecking(true);
    try {
      const response = await sourceApi.checkSourceStatus(detailId);
      if (response.success && response.data) setDetailCheck(response.data);
      else notifyActionFailed();
    } catch (err) {
      console.error('源可用性检测失败:', err);
      notifyActionFailed();
    } finally {
      setDetailChecking(false);
    }
  }, [detailId, notifyActionFailed]);

  const handleInlineCheck = useCallback(async (id: string) => {
    setCheckingIds((prev) => new Set(prev).add(id));
    try {
      const response = await sourceApi.checkSourceStatus(id);
      if (response.success && response.data) {
        setCheckMap((prev) => ({ ...prev, [id]: response.data }));
      } else {
        notifyActionFailed();
      }
    } catch (err) {
      console.error('源可用性检测失败:', err);
      notifyActionFailed();
    } finally {
      setCheckingIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  }, [notifyActionFailed]);

  const handleToggle = useCallback(
    async (id: string, enabled: boolean) => {
      setTogglingIds((prev) => new Set(prev).add(id));
      try {
        const response = await sourceApi.updateUserSourceConfig(id, { isEnabled: !enabled });
        if (response.success) {
          // 写入成功后才同步列表与详情抽屉，避免回滚时两处状态不一致
          setItems((prev) =>
            prev.map((item) =>
              item.id === id
                ? {
                    ...item,
                    enabled: !enabled,
                    userConfig: item.userConfig
                      ? { ...item.userConfig, isEnabled: !enabled }
                      : item.userConfig,
                  }
                : item
            )
          );
          setDetail((prev) =>
            prev && prev.source.id === id
              ? {
                  ...prev,
                  enabled: !enabled,
                  userConfig: prev.userConfig
                    ? { ...prev.userConfig, isEnabled: !enabled }
                    : prev.userConfig,
                }
              : prev
          );
          void loadStats();
        } else {
          notifyActionFailed();
        }
      } catch (err) {
        console.error('切换源启用状态失败:', err);
        notifyActionFailed();
      } finally {
        setTogglingIds((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
    },
    [loadStats, notifyActionFailed]
  );

  const toggleSelected = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleBatchToggle = useCallback(
    async (enabled: boolean) => {
      if (selectedIds.size === 0) return;
      // 个人源没有启停语义，批量操作只作用于系统源
      const systemIds = Array.from(selectedIds).filter(
        (id) => items.find((item) => item.id === id)?.isSystem
      );
      if (systemIds.length === 0) return;
      setBatchToggling(true);
      try {
        const response = await sourceApi.batchUpdateUserSourceConfigs({
          configs: systemIds.map((sourceId) => ({ sourceId, isEnabled: enabled })),
        });
        if (response.success) {
          setItems((prev) =>
            prev.map((item) =>
              systemIds.includes(item.id)
                ? {
                    ...item,
                    enabled,
                    userConfig: item.userConfig
                      ? { ...item.userConfig, isEnabled: enabled }
                      : item.userConfig,
                  }
                : item
            )
          );
          setSelectedIds(new Set());
          void loadStats();
        } else {
          notifyActionFailed();
        }
      } catch (err) {
        console.error('批量切换源状态失败:', err);
        notifyActionFailed();
      } finally {
        setBatchToggling(false);
      }
    },
    [selectedIds, items, loadStats, notifyActionFailed]
  );

  const handleSaveCustom = useCallback(async () => {
    if (!detail) return;
    setSavingCustom(true);
    try {
      const response = await sourceApi.updateUserSourceConfig(detail.source.id, {
        customName: draftName.trim() || undefined,
        customSubtitle: draftSubtitle.trim() || undefined,
        notes: draftNotes.trim() || undefined,
      });
      if (response.success) {
        const base: UserSourceConfig = detail.userConfig ?? {
          id: '',
          userId: '',
          sourceId: detail.source.id,
          isEnabled: detail.enabled,
          customPriority: null,
          customName: null,
          customSubtitle: null,
          customIcon: null,
          notes: null,
        };
        const nextConfig: UserSourceConfig = {
          ...base,
          customName: draftName.trim() || null,
          customSubtitle: draftSubtitle.trim() || null,
          notes: draftNotes.trim() || null,
        };
        setDetail({ ...detail, userConfig: nextConfig });
        setItems((prev) =>
          prev.map((item) =>
            item.id === detail.source.id ? { ...item, userConfig: nextConfig } : item
          )
        );
        setCustomSaved(true);
      } else {
        notifyActionFailed();
      }
    } catch (err) {
      console.error('保存源自定义信息失败:', err);
      notifyActionFailed();
    } finally {
      setSavingCustom(false);
    }
  }, [detail, draftName, draftSubtitle, draftNotes, notifyActionFailed]);

  const resetFilters = () => {
    setKeywordInput('');
    setKeyword('');
    setMajorCategoryId('');
    setCategoryId('');
    setSiteType('');
    setScope('all');
    setSort('default');
  };

  const statCards = [
    { key: 'total', label: t('sourceBoard:stats.total'), value: stats?.totalSources ?? 0 },
    { key: 'categories', label: t('sourceBoard:stats.categories'), value: stats?.totalCategories ?? 0 },
    { key: 'enabled', label: t('sourceBoard:stats.enabled'), value: stats?.enabledSources ?? 0 },
    { key: 'available', label: t('sourceBoard:stats.available'), value: stats?.availableSources ?? 0 },
  ];

  return (
    <div className="border-t border-surface-100 dark:border-surface-800/70">
      {/* 页头统计 */}
      <div className="flex flex-col gap-3 px-4 py-4 sm:px-5 sm:py-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <button
                onClick={() => (onBackToSearch ? onBackToSearch() : navigate('/main?tab=jav'))}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-stone-500 transition-colors hover:bg-stone-100 dark:text-stone-400 dark:hover:bg-stone-800"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                {t('sourceBoard:backToSearch')}
              </button>
            </div>
            <h2 className="mt-1 text-lg font-bold text-heading">{t('sourceBoard:title')}</h2>
            <p className="type-meta mt-1">{t('sourceBoard:subtitle')}</p>
          </div>
          <div className="flex items-center gap-2">
            <HelpLink sectionId="sources" />
            <button
              onClick={handleRefresh}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 px-3 py-1.5 text-sm font-medium text-stone-600 transition-colors hover:bg-stone-50 disabled:opacity-60 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
            >
              <RefreshCw className={clsx('h-4 w-4', loading && 'animate-spin')} />
              {t('sourceBoard:refresh')}
            </button>
            <button
              onClick={() => navigate('/dashboard/sources')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 px-3 py-1.5 text-sm font-medium text-stone-600 transition-colors hover:bg-stone-50 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
            >
              <Settings2 className="h-4 w-4" />
              {t('sourceBoard:manage')}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {statCards.map((card) => (
            <div
              key={card.key}
              className="rounded-xl border border-stone-200 bg-stone-50/60 px-3 py-2.5 dark:border-stone-800 dark:bg-stone-900/40"
            >
              <div className="text-xl font-bold text-stone-800 dark:text-stone-100">{card.value}</div>
              <div className="mt-0.5 text-xs text-stone-500 dark:text-stone-400">{card.label}</div>
            </div>
          ))}
        </div>
      </div>

      {/* 筛选 */}
      <div className="flex flex-wrap items-center gap-2 border-t border-stone-100 px-4 py-3 dark:border-stone-800 sm:px-5">
        <div className="relative min-w-[180px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-400" />
          <input
            value={keywordInput}
            onChange={(event) => setKeywordInput(event.target.value)}
            placeholder={t('sourceBoard:filters.keywordPlaceholder')}
            aria-label={t('sourceBoard:filters.keyword')}
            className="w-full rounded-lg border border-stone-200 bg-white py-2 pl-9 pr-3 text-sm text-stone-700 outline-none transition-colors focus:border-amber-400 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-200"
          />
        </div>

        <select
          value={majorCategoryId}
          aria-label={t('sourceBoard:filters.majorCategory')}
          onChange={(event) => {
            setMajorCategoryId(event.target.value);
            setCategoryId('');
          }}
          className="rounded-lg border border-stone-200 bg-white px-2.5 py-2 text-sm text-stone-700 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-200"
        >
          <option value="">{t('sourceBoard:filters.allMajorCategories')}</option>
          {majorCategories.map((category) => (
            <option key={category.id} value={category.id}>
              {category.name}
            </option>
          ))}
        </select>

        <select
          value={categoryId}
          aria-label={t('sourceBoard:filters.category')}
          onChange={(event) => setCategoryId(event.target.value)}
          className="rounded-lg border border-stone-200 bg-white px-2.5 py-2 text-sm text-stone-700 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-200"
        >
          <option value="">{t('sourceBoard:filters.allCategories')}</option>
          {categories.map((category) => (
            <option key={category.id} value={category.id}>
              {category.name}
            </option>
          ))}
        </select>

        <select
          value={siteType}
          aria-label={t('sourceBoard:filters.siteType')}
          onChange={(event) => setSiteType(event.target.value)}
          className="rounded-lg border border-stone-200 bg-white px-2.5 py-2 text-sm text-stone-700 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-200"
        >
          <option value="">{t('sourceBoard:filters.allSiteTypes')}</option>
          <option value="search">{t('sourceBoard:siteTypes.search')}</option>
          <option value="browse">{t('sourceBoard:siteTypes.browse')}</option>
          <option value="reference">{t('sourceBoard:siteTypes.reference')}</option>
          <option value="enriched">{t('sourceBoard:siteTypes.enriched')}</option>
        </select>

        <select
          value={scope}
          aria-label={t('sourceBoard:filters.scope')}
          onChange={(event) => setScope(event.target.value as ScopeValue)}
          className="rounded-lg border border-stone-200 bg-white px-2.5 py-2 text-sm text-stone-700 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-200"
        >
          <option value="all">{t('sourceBoard:filters.scopeAll')}</option>
          <option value="mine">{t('sourceBoard:filters.scopeMine')}</option>
          <option value="enabled">{t('sourceBoard:filters.scopeEnabled')}</option>
          <option value="searchable">{t('sourceBoard:filters.scopeSearchable')}</option>
        </select>

        <select
          value={sort}
          aria-label={t('sourceBoard:filters.sort')}
          onChange={(event) => setSort(event.target.value as SortValue)}
          className="rounded-lg border border-stone-200 bg-white px-2.5 py-2 text-sm text-stone-700 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-200"
        >
          <option value="default">{t('sourceBoard:filters.sortDefault')}</option>
          <option value="name">{t('sourceBoard:filters.sortName')}</option>
          <option value="usage">{t('sourceBoard:filters.sortUsage')}</option>
        </select>

        <button
          onClick={resetFilters}
          className="rounded-lg px-2.5 py-2 text-sm text-stone-500 transition-colors hover:bg-stone-100 dark:text-stone-400 dark:hover:bg-stone-800"
        >
          {t('sourceBoard:filters.reset')}
        </button>
      </div>

      {/* 列表 */}
      <div className="border-t border-stone-100 px-4 py-4 dark:border-stone-800 sm:px-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs text-stone-500 dark:text-stone-400">
            {t('sourceBoard:list.total', { count: total })}
          </div>
          {selectedIds.size > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50/70 px-2 py-1.5 dark:border-amber-800/60 dark:bg-amber-900/20">
              <span className="px-1 text-xs font-medium text-amber-700 dark:text-amber-300">
                {t('sourceBoard:batch.selected', { count: selectedIds.size })}
              </span>
              <button
                onClick={() => void handleBatchToggle(true)}
                disabled={batchToggling}
                className="rounded-lg bg-white px-2 py-1 text-xs font-medium text-emerald-600 transition-colors hover:bg-emerald-50 disabled:opacity-60 dark:bg-stone-900 dark:text-emerald-300 dark:hover:bg-emerald-900/20"
              >
                {t('sourceBoard:batch.enable')}
              </button>
              <button
                onClick={() => void handleBatchToggle(false)}
                disabled={batchToggling}
                className="rounded-lg bg-white px-2 py-1 text-xs font-medium text-stone-600 transition-colors hover:bg-stone-100 disabled:opacity-60 dark:bg-stone-900 dark:text-stone-300 dark:hover:bg-stone-800"
              >
                {t('sourceBoard:batch.disable')}
              </button>
              <button
                onClick={() => setSelectedIds(new Set())}
                disabled={batchToggling}
                className="rounded-lg px-2 py-1 text-xs text-stone-500 transition-colors hover:bg-white disabled:opacity-60 dark:text-stone-400 dark:hover:bg-stone-800"
              >
                {t('sourceBoard:batch.clear')}
              </button>
              {batchToggling ? <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-600" /> : null}
            </div>
          ) : null}
        </div>

        {error ? (
          <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-6 text-center text-sm text-red-600 dark:border-red-900/60 dark:bg-red-900/20 dark:text-red-300">
            {error}
          </div>
        ) : null}

        {!error && !loading && items.length === 0 ? (
          <div className="rounded-xl border border-dashed border-stone-200 px-4 py-10 text-center text-sm text-stone-500 dark:border-stone-700 dark:text-stone-400">
            {scope === 'mine' ? t('sourceBoard:list.emptyMine') : t('sourceBoard:list.empty')}
          </div>
        ) : null}

        <div className="space-y-5">
          {groups.map((major) => (
            <section key={major.id}>
              <h3 className="mb-2 text-sm font-bold text-stone-700 dark:text-stone-200">{major.name}</h3>
              <div className="space-y-3">
                {major.categories.map((category) => (
                  <div key={category.id}>
                    <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-stone-500 dark:text-stone-400">
                      {category.icon ? <span>{category.icon}</span> : null}
                      <span>{category.name}</span>
                      <span className="text-stone-400 dark:text-stone-500">· {category.items.length}</span>
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
                      {category.items.map((item) => {
                        const inlineCheck = checkMap[item.id];
                        const isChecking = checkingIds.has(item.id);
                        const isToggling = togglingIds.has(item.id);
                        return (
                          <div
                            key={item.id}
                            className="group relative flex flex-col rounded-xl border border-stone-200 bg-white transition-all hover:border-amber-300 hover:shadow-sm dark:border-stone-800 dark:bg-stone-900/50 dark:hover:border-amber-700/60"
                          >
                            <label className="absolute right-2 top-2 z-10 flex h-5 w-5 cursor-pointer items-center justify-center rounded border border-stone-200 bg-white/90 dark:border-stone-700 dark:bg-stone-900/90">
                              <input
                                type="checkbox"
                                checked={selectedIds.has(item.id)}
                                onChange={() => toggleSelected(item.id)}
                                aria-label={t('sourceBoard:batch.select', {
                                  name: item.userConfig?.customName || item.name,
                                })}
                                className="h-3.5 w-3.5 cursor-pointer accent-amber-500"
                              />
                            </label>
                            <button
                              onClick={() => void openDetail(item.id)}
                              className="flex items-start gap-2.5 px-3 pt-2.5 pr-7 text-left"
                            >
                              <span className="mt-0.5 text-lg leading-none">
                                {item.userConfig?.customIcon || item.icon || '🔗'}
                              </span>
                              <span className="min-w-0 flex-1">
                                <span className="flex items-center gap-1.5">
                                  <span className="truncate text-sm font-semibold text-stone-800 dark:text-stone-100">
                                    {item.userConfig?.customName || item.name}
                                  </span>
                                  {!item.isSystem ? (
                                    <span className="shrink-0 rounded bg-amber-100 px-1 py-0.5 text-[10px] font-medium text-amber-700 dark:bg-amber-900/40 dark:text-amber-300">
                                      {t('sourceBoard:badges.custom')}
                                    </span>
                                  ) : null}
                                  {!item.enabled ? (
                                    <span className="shrink-0 rounded bg-stone-200 px-1 py-0.5 text-[10px] font-medium text-stone-600 dark:bg-stone-700 dark:text-stone-300">
                                      {t('sourceBoard:badges.disabled')}
                                    </span>
                                  ) : null}
                                </span>
                                <span className="mt-0.5 block truncate text-xs text-stone-500 dark:text-stone-400">
                                  {item.userConfig?.customSubtitle || item.subtitle || item.description}
                                </span>
                                <span className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-stone-400 dark:text-stone-500">
                                  <span className="rounded bg-stone-100 px-1 py-0.5 dark:bg-stone-800">
                                    {t(siteTypeKey[item.siteType] || siteTypeKey.browse)}
                                  </span>
                                  {item.searchable ? (
                                    <span className="rounded bg-emerald-50 px-1 py-0.5 text-emerald-600 dark:bg-emerald-900/30 dark:text-emerald-300">
                                      {t('sourceBoard:badges.searchable')}
                                    </span>
                                  ) : null}
                                  <span>{t('sourceBoard:usage', { count: item.usageCount })}</span>
                                  {inlineCheck ? (
                                    <span
                                      className={clsx(
                                        'rounded px-1 py-0.5',
                                        inlineCheck.available
                                          ? 'bg-emerald-50 text-emerald-600 dark:bg-emerald-900/30 dark:text-emerald-300'
                                          : 'bg-red-50 text-red-500 dark:bg-red-900/30 dark:text-red-300'
                                      )}
                                    >
                                      {inlineCheck.available
                                        ? t('sourceBoard:detail.statusAvailable')
                                        : t('sourceBoard:detail.statusUnavailable')}
                                      {` · ${inlineCheck.responseTime}ms`}
                                    </span>
                                  ) : null}
                                </span>
                              </span>
                            </button>

                            {/* 行内操作 */}
                            <div className="mt-2 flex items-center justify-between gap-1 border-t border-stone-100 px-2 py-1.5 dark:border-stone-800">
                              <div className="flex items-center gap-0.5">
                                <button
                                  onClick={() => void handleInlineCheck(item.id)}
                                  disabled={isChecking}
                                  title={t('sourceBoard:actions.check')}
                                  aria-label={t('sourceBoard:actions.check')}
                                  className="rounded-lg p-1.5 text-stone-400 transition-colors hover:bg-stone-100 hover:text-stone-600 disabled:opacity-60 dark:hover:bg-stone-800 dark:hover:text-stone-300"
                                >
                                  {isChecking ? (
                                    <Loader2 className="h-4 w-4 animate-spin" />
                                  ) : (
                                    <Activity className="h-4 w-4" />
                                  )}
                                </button>
                                {/* 个人源由用户直接维护，没有启停语义，不渲染无效开关 */}
                                {item.isSystem && (
                                  <button
                                    onClick={() => void handleToggle(item.id, item.enabled)}
                                    disabled={isToggling}
                                    title={
                                      item.enabled
                                        ? t('sourceBoard:actions.disable')
                                        : t('sourceBoard:actions.enable')
                                    }
                                    aria-label={
                                      item.enabled
                                        ? t('sourceBoard:actions.disable')
                                        : t('sourceBoard:actions.enable')
                                    }
                                    className={clsx(
                                      'rounded-lg p-1.5 transition-colors disabled:opacity-60',
                                      item.enabled
                                        ? 'text-emerald-500 hover:bg-emerald-50 dark:hover:bg-emerald-900/20'
                                        : 'text-stone-400 hover:bg-stone-100 hover:text-stone-600 dark:hover:bg-stone-800'
                                    )}
                                  >
                                    {isToggling ? (
                                      <Loader2 className="h-4 w-4 animate-spin" />
                                    ) : (
                                      <Power className="h-4 w-4" />
                                    )}
                                  </button>
                                )}
                              </div>
                              <a
                                href={item.isSystem
                                  ? toProxyUrl(item.homepageUrl || item.urlTemplate?.replace('{keyword}', '') || '#')
                                  : item.homepageUrl || item.urlTemplate?.replace('{keyword}', '') || '#'}
                                target="_blank"
                                rel="noopener noreferrer"
                                title={t('sourceBoard:actions.open')}
                                aria-label={t('sourceBoard:actions.open')}
                                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-stone-500 transition-colors hover:bg-stone-100 hover:text-stone-700 dark:text-stone-400 dark:hover:bg-stone-800 dark:hover:text-stone-200"
                              >
                                <ExternalLink className="h-3.5 w-3.5" />
                                {t('sourceBoard:actions.open')}
                              </a>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-6 text-sm text-stone-500">
            <Loader2 className="h-4 w-4 animate-spin" />
            {t('sourceBoard:list.loading')}
          </div>
        ) : null}

        {!loading && hasMore ? (
          <div className="mt-4 flex justify-center">
            <button
              onClick={() => void fetchPage(page + 1)}
              className="rounded-lg border border-stone-200 px-4 py-2 text-sm font-medium text-stone-600 transition-colors hover:bg-stone-50 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
            >
              {t('sourceBoard:list.loadMore')}
            </button>
          </div>
        ) : null}
      </div>

      {/* 详情抽屉 */}
      {detailId ? (
        <div className="fixed inset-0 z-50">
          <div
            className="absolute inset-0 bg-black/40"
            onClick={() => setDetailId(null)}
            aria-hidden="true"
          />
          <aside className="absolute right-0 top-0 flex h-full w-full max-w-md flex-col overflow-y-auto bg-white shadow-2xl dark:bg-stone-900">
            <div className="flex items-center justify-between border-b border-stone-200 px-4 py-3 dark:border-stone-800">
              <span className="text-sm font-semibold text-stone-700 dark:text-stone-200">
                {t('sourceBoard:detail.title')}
              </span>
              <button
                onClick={() => setDetailId(null)}
                className="rounded-lg p-1.5 text-stone-400 hover:bg-stone-100 dark:hover:bg-stone-800"
                aria-label={t('sourceBoard:detail.close')}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {detailLoading ? (
              <div className="flex flex-1 items-center justify-center gap-2 text-sm text-stone-500">
                <Loader2 className="h-4 w-4 animate-spin" />
                {t('sourceBoard:list.loading')}
              </div>
            ) : detail ? (
              <div className="flex-1 space-y-4 px-4 py-4">
                <div className="flex items-start gap-3">
                  <span className="text-2xl leading-none">
                    {detail.userConfig?.customIcon || detail.source.icon || '🔗'}
                  </span>
                  <div className="min-w-0">
                    <h3 className="text-base font-bold text-stone-800 dark:text-stone-100">
                      {detail.userConfig?.customName || detail.source.name}
                    </h3>
                    <p className="mt-0.5 text-xs text-stone-500 dark:text-stone-400">
                      {detail.userConfig?.customSubtitle || detail.source.subtitle || detail.source.description}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  {detail.categoryPath.map((node) => (
                    <span
                      key={`${node.type}-${node.id}`}
                      className="rounded bg-stone-100 px-1.5 py-0.5 text-stone-600 dark:bg-stone-800 dark:text-stone-300"
                    >
                      {node.name}
                    </span>
                  ))}
                  <span
                    className={clsx(
                      'rounded px-1.5 py-0.5',
                      detail.enabled
                        ? 'bg-emerald-50 text-emerald-600 dark:bg-emerald-900/30 dark:text-emerald-300'
                        : 'bg-stone-200 text-stone-600 dark:bg-stone-700 dark:text-stone-300'
                    )}
                  >
                    {detail.enabled
                      ? t('sourceBoard:badges.enabled')
                      : t('sourceBoard:badges.disabled')}
                  </span>
                </div>

                <dl className="space-y-2 text-sm">
                  <div className="flex justify-between gap-3">
                    <dt className="text-stone-500 dark:text-stone-400">{t('sourceBoard:detail.siteType')}</dt>
                    <dd className="text-stone-700 dark:text-stone-200">
                      {t(siteTypeKey[detail.source.siteType] || siteTypeKey.browse)}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-stone-500 dark:text-stone-400">{t('sourceBoard:detail.usage')}</dt>
                    <dd className="text-stone-700 dark:text-stone-200">
                      {t('sourceBoard:detail.usageValue', { count: detail.source.usageCount })}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-stone-500 dark:text-stone-400">{t('sourceBoard:detail.status')}</dt>
                    <dd
                      className={clsx(
                        detailCheck
                          ? detailCheck.available
                            ? 'text-emerald-600 dark:text-emerald-300'
                            : 'text-red-500 dark:text-red-300'
                          : detail.status
                            ? detail.status.available
                              ? 'text-emerald-600 dark:text-emerald-300'
                              : 'text-red-500 dark:text-red-300'
                            : 'text-stone-400 dark:text-stone-500'
                      )}
                    >
                      {detailCheck
                        ? detailCheck.available
                          ? t('sourceBoard:detail.statusAvailable')
                          : t('sourceBoard:detail.statusUnavailable')
                        : detail.status
                          ? detail.status.available
                            ? t('sourceBoard:detail.statusAvailable')
                            : t('sourceBoard:detail.statusUnavailable')
                          : t('sourceBoard:detail.statusUnknown')}
                      {detailCheck ? ` · ${detailCheck.responseTime}ms` : null}
                    </dd>
                  </div>
                  {detailCheck && (
                    <div className="flex justify-between gap-3">
                      <dt className="text-stone-500 dark:text-stone-400">{t('sourceBoard:detail.statusNote')}</dt>
                      <dd className="max-w-[60%] text-right text-stone-700 dark:text-stone-200">{detailCheck.note}</dd>
                    </div>
                  )}
                  <div className="flex justify-between gap-3">
                    <dt className="text-stone-500 dark:text-stone-400">{t('sourceBoard:detail.availability')}</dt>
                    <dd className="text-stone-700 dark:text-stone-200">
                      {availabilityLoading
                        ? t('sourceBoard:detail.availabilityLoading')
                        : availability && availability.totalChecks > 0
                          ? t('sourceBoard:detail.availabilityValue', {
                              rate: availability.availabilityRate,
                              count: availability.totalChecks,
                            })
                          : t('sourceBoard:detail.availabilityNone')}
                    </dd>
                  </div>
                  {availabilityHistory.length > 0 ? (
                    <div>
                      <dt className="text-stone-500 dark:text-stone-400">{t('sourceBoard:detail.trendTitle')}</dt>
                      <dd className="mt-1 space-y-1.5">
                        {/* 由旧到新渲染，柱高按响应时间缩放；失败为红色，方便一眼看出近期波动 */}
                        <div className="flex h-8 items-end gap-0.5" aria-hidden="true">
                          {availabilityHistory.slice().reverse().map((point, index) => (
                            <span
                              key={`${point.checkedAt}-${index}`}
                              title={`${new Date(point.checkedAt).toLocaleString()} · ${point.responseTime}ms${point.error ? ` · ${point.error}` : ''}`}
                              className={clsx(
                                'min-w-[3px] flex-1 rounded-sm',
                                point.available ? 'bg-emerald-500/60' : 'bg-red-500/60'
                              )}
                              style={{ height: `${Math.min(100, Math.max(25, point.responseTime / 20))}%` }}
                            />
                          ))}
                        </div>
                        {availabilityHistory.filter((point) => point.error).slice(0, 3).map((point, index) => (
                          <p
                            key={`${point.checkedAt}-err-${index}`}
                            className="type-micro truncate text-red-500 dark:text-red-300"
                            title={point.error ?? ''}
                          >
                            {new Date(point.checkedAt).toLocaleString()} · {point.error}
                          </p>
                        ))}
                      </dd>
                    </div>
                  ) : null}
                  <div>
                    <dt className="text-stone-500 dark:text-stone-400">{t('sourceBoard:detail.urlTemplate')}</dt>
                    <dd className="mt-0.5 break-all rounded bg-stone-100 px-2 py-1 font-mono text-xs text-stone-700 dark:bg-stone-800 dark:text-stone-200">
                      {detail.source.urlTemplate}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-stone-500 dark:text-stone-400">{t('sourceBoard:detail.homepage')}</dt>
                    <dd className="min-w-0 truncate text-right">
                      {detail.source.homepageUrl ? (
                        <a
                          href={detail.source.isSystem
                            ? toProxyUrl(detail.source.homepageUrl)
                            : detail.source.homepageUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-amber-600 hover:underline dark:text-amber-400"
                        >
                          {detail.source.homepageUrl}
                        </a>
                      ) : (
                        <span className="text-stone-400 dark:text-stone-500">-</span>
                      )}
                    </dd>
                  </div>
                </dl>

                <div className="space-y-2 rounded-xl border border-stone-200 p-3 dark:border-stone-700">
                  <div className="text-xs font-semibold text-stone-600 dark:text-stone-300">
                    {t('sourceBoard:detail.customize')}
                  </div>
                  <input
                    value={draftName}
                    onChange={(event) => {
                      setDraftName(event.target.value);
                      setCustomSaved(false);
                    }}
                    placeholder={t('sourceBoard:detail.customName')}
                    aria-label={t('sourceBoard:detail.customName')}
                    className="w-full rounded-lg border border-stone-200 px-2.5 py-1.5 text-sm text-stone-700 outline-none focus:border-amber-400 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200"
                  />
                  <input
                    value={draftSubtitle}
                    onChange={(event) => {
                      setDraftSubtitle(event.target.value);
                      setCustomSaved(false);
                    }}
                    placeholder={t('sourceBoard:detail.customSubtitle')}
                    aria-label={t('sourceBoard:detail.customSubtitle')}
                    className="w-full rounded-lg border border-stone-200 px-2.5 py-1.5 text-sm text-stone-700 outline-none focus:border-amber-400 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200"
                  />
                  <textarea
                    value={draftNotes}
                    onChange={(event) => {
                      setDraftNotes(event.target.value);
                      setCustomSaved(false);
                    }}
                    rows={2}
                    placeholder={t('sourceBoard:detail.notesPlaceholder')}
                    aria-label={t('sourceBoard:detail.notes')}
                    className="w-full resize-none rounded-lg border border-stone-200 px-2.5 py-1.5 text-sm text-stone-700 outline-none focus:border-amber-400 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200"
                  />
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => void handleSaveCustom()}
                      disabled={savingCustom}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-amber-600 disabled:opacity-60"
                    >
                      {savingCustom ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : null}
                      {savingCustom
                        ? t('sourceBoard:detail.saving')
                        : t('sourceBoard:detail.save')}
                    </button>
                    {customSaved ? (
                      <span className="text-xs text-emerald-600 dark:text-emerald-300">
                        {t('sourceBoard:detail.saved')}
                      </span>
                    ) : null}
                  </div>
                </div>

                {detail.source.description ? (
                  <div>
                    <div className="mb-1 text-xs font-medium text-stone-500 dark:text-stone-400">
                      {t('sourceBoard:detail.description')}
                    </div>
                    <p className="text-sm text-stone-700 dark:text-stone-200">{detail.source.description}</p>
                  </div>
                ) : null}

                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    onClick={() => void handleDetailCheck()}
                    disabled={detailChecking}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 px-3 py-1.5 text-sm font-medium text-stone-600 transition-colors hover:bg-stone-50 disabled:opacity-60 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
                  >
                    {detailChecking ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Activity className="h-4 w-4" />
                    )}
                    {detailChecking
                      ? t('sourceBoard:detail.checking')
                      : t('sourceBoard:detail.check')}
                  </button>
                  {detail.source.isSystem && (
                    <button
                      onClick={() => void handleToggle(detail.source.id, detail.enabled)}
                      disabled={togglingIds.has(detail.source.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 px-3 py-1.5 text-sm font-medium text-stone-600 transition-colors hover:bg-stone-50 disabled:opacity-60 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
                    >
                      {togglingIds.has(detail.source.id) ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Power className="h-4 w-4" />
                      )}
                      {detail.enabled
                        ? t('sourceBoard:actions.disable')
                        : t('sourceBoard:actions.enable')}
                    </button>
                  )}
                  <a
                    href={
                      detail.source.isSystem
                        ? toProxyUrl(
                            detail.source.homepageUrl ||
                              detail.source.urlTemplate?.replace('{keyword}', '') || ''
                          )
                        : detail.source.homepageUrl ||
                          detail.source.urlTemplate?.replace('{keyword}', '') || ''
                    }
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-sm font-semibold text-white transition-colors hover:bg-amber-600"
                  >
                    <ExternalLink className="h-4 w-4" />
                    {t('sourceBoard:detail.visit')}
                  </a>
                  <button
                    onClick={() => navigate('/dashboard/sources')}
                    className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm text-stone-500 transition-colors hover:bg-stone-100 dark:text-stone-400 dark:hover:bg-stone-800"
                  >
                    <Settings2 className="h-4 w-4" />
                    {t('sourceBoard:detail.manage')}
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-1 items-center justify-center text-sm text-stone-500">
                {t('sourceBoard:list.error')}
              </div>
            )}
          </aside>
        </div>
      ) : null}
    </div>
  );
};

SourceBoard.displayName = 'SourceBoard';
