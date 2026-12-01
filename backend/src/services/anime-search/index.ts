/**
 * 动漫搜索服务入口：Bangumi 提供元数据，Nyaa / Mikan / AnimeTosho / DMHY 提供磁力。
 *
 * 磁力源统一走 RSS/HTML 解析：Workers 出站 IP 请求搜索页会触发 bot protection，
 * 必须把「被拦截」与「确实无结果」区分开；Nyaa 因无法通过验证当前禁用。
 */
import type {
  AnimeSearchResult,
  AnimeUnifiedResource,
  BangumiSubject,
  DmhyItem,
  MikanItem,
  NyaaTorrent,
} from './types';
import { sanitizeError, classifySearchError, type SearchErrorKind } from '@/utils/error';
import { createDeadline, budgetFor } from '@/utils';
import { buildDiagnostics, logSearchDiagnostics, type SearchDiagnostics, type SourceStat } from '@/utils/search-metrics';
import { isAnimeResourceActionable } from '@/services/search-actionable';
import { groupResourcesBySubject } from '@/utils/title-grouping';
import { groupResourcesBySubjectV2, USE_SCORED_MATCHER } from '@/utils/subject-resolver';
import { compareGrouping, logMatcherShadow } from '@/services/matcher-shadow';
import { fetchBangumi, BGM_PAGE_SIZE } from './bangumi';
import { fetchMikan } from './mikan';
import { fetchAnimeTosho } from './animetosho';
import { fetchDmhy } from './dmhy';

export * from './types';
export { fetchNyaa } from './nyaa';
export type { BgmV0Subject } from './bangumi';
export { mapBgmV0Subject } from './bangumi';

// ── 主入口 ───────────────────────────────────────────────

/** 动漫搜索总预算（ms），超时后返回已有结果 + 标记未完成的源 */
const ANIME_SEARCH_TIMEOUT_MS = budgetFor('anime_sources');

/**
 * 动漫搜索主入口：并发抓取元数据与磁力源，整体超时时保留已完成源的结果。
 *
 * 磁力源没有真正的翻页，只有第 1 页抓取；skip 用于跳过用户禁用或已失败的源。
 */
export async function searchAnime(
  keyword: string,
  page = 1,
  skip: Set<string> = new Set(),
): Promise<AnimeSearchResult> {
  const safePage = Math.max(1, page);
  const deadline = createDeadline(ANIME_SEARCH_TIMEOUT_MS);
  const sourceKeys = ['bangumi', 'nyaa', 'mikan', 'animetosho', 'dmhy'] as const;
  type SourceKey = typeof sourceKeys[number];

  // 磁力源（Mikan/AnimeTosho/DMHY）只有「最新 N 条」，没有真正的翻页，
  // 深页只重复第 1 页的同一批资源 → 只在第 1 页抓，避免做「点了没变化」的按钮。
  const wantTorrents = safePage === 1;

  // 各源自身已有请求超时；这里只做整体兜底。
  // 关键差异：整体超时不再清空结果，已完成的源照常返回，只把未完成的源标记为超时。
  const sources: Record<SourceKey, Promise<unknown>> = {
    bangumi: skip.has('bangumi') ? Promise.resolve([]) : fetchBangumi(keyword, safePage),
    // nyaa 源在 Cloudflare Workers 出站 IP 下无法通过 bot 验证（RSS/HTML 均为 403 或 JS challenge），
    // 先保持禁用并固定返回空，不产生错误提示；后续有代理方案再恢复 fetchNyaa。
    nyaa: Promise.resolve([] as NyaaTorrent[]),
    mikan: wantTorrents && !skip.has('mikan') ? fetchMikan(keyword) : Promise.resolve([]),
    animetosho: wantTorrents && !skip.has('animetosho') ? fetchAnimeTosho(keyword) : Promise.resolve([]),
    dmhy: wantTorrents && !skip.has('dmhy') ? fetchDmhy(keyword) : Promise.resolve([]),
  };

  const settled: Partial<Record<SourceKey, PromiseSettledResult<unknown>>> = {};
  const allSettled = Promise.all(
    sourceKeys.map(async (key) => {
      try {
        settled[key] = { status: 'fulfilled', value: await sources[key] };
      } catch (reason) {
        settled[key] = { status: 'rejected', reason };
      }
    })
  );

  await Promise.race([
    allSettled,
    new Promise<void>(resolve => setTimeout(resolve, ANIME_SEARCH_TIMEOUT_MS)),
  ]);

  const timedOut = sourceKeys.filter(key => !settled[key]);
  if (timedOut.length) {
    console.warn('[anime-search] source timeout:', timedOut.join(','));
  }

  const values = <T>(key: SourceKey): T[] => {
    const s = settled[key];
    return s && s.status === 'fulfilled' ? (s.value as T[]) : [];
  };

  const bangumiPayload = (() => {
    const s = settled.bangumi;
    return s && s.status === 'fulfilled'
      ? s.value as { items: BangumiSubject[]; total: number }
      : { items: [], total: 0 };
  })();
  const bgm   = bangumiPayload.items;
  const nyaa  = values<NyaaTorrent>('nyaa');
  const mikan = values<MikanItem>('mikan');
  const atos  = values<NyaaTorrent>('animetosho');
  const dmhy  = values<DmhyItem>('dmhy');

  const errors: AnimeSearchResult['errors'] = {
    bangumi: null, nyaa: null, mikan: null, animetosho: null, dmhy: null,
  };
  const errorKinds: Record<string, SearchErrorKind> = {};

  for (const key of sourceKeys) {
    // nyaa 已禁用（部署环境无法解决 nyaa.si 验证）：不产生任何错误提示
    if (key === 'nyaa') continue;

    const s = settled[key];
    if (!s) {
      // 整体兜底超时：该源尚未返回
      errors[key] = '搜索超时，请稍后重试';
      errorKinds[key] = 'SOURCE_UNAVAILABLE';
      continue;
    }
    if (s.status === 'rejected') {
      const raw = String(s.reason);
      errors[key] = sanitizeError(raw);
      errorKinds[key] = classifySearchError(raw) ?? 'SOURCE_UNAVAILABLE';
      console.error(`[anime-search] ${key} failed:`, raw);
    }
  }

  // 各磁力源独立返回，只在本源内按做种数排序，不跨源合并去重
  const sortedNyaa = [...nyaa].sort((a, b) => (b.seeders ?? 0) - (a.seeders ?? 0));
  const sortedAtos = [...atos].sort((a, b) => (b.seeders ?? 0) - (a.seeders ?? 0));

  // ── 作品级归组 ────────────────────────────────────────
  // 将四源资源统一为 AnimeUnifiedResource，按 Bangumi 作品归组
  const unifiedResources: AnimeUnifiedResource[] = [
    ...sortedNyaa.map(r => ({
      source: 'nyaa' as const, sourceLabel: 'Nyaa', title: r.title, magnet: r.magnet,
      size: r.size, date: r.date, seeders: r.seeders, leechers: r.leechers, trusted: r.trusted,
    })),
    ...mikan.map(r => ({
      source: 'mikan' as const, sourceLabel: 'Mikan', title: r.title, magnet: r.magnet,
      size: r.size, date: r.pubDate, seeders: 0, leechers: 0, group: r.group, detailUrl: r.detailUrl,
    })),
    ...sortedAtos.map(r => ({
      source: 'animetosho' as const, sourceLabel: 'AnimeTosho', title: r.title, magnet: r.magnet,
      size: r.size, date: r.date, seeders: r.seeders, leechers: r.leechers,
    })),
    ...dmhy.map(r => ({
      source: 'dmhy' as const, sourceLabel: 'DMHY', title: r.title, magnet: r.magnet,
      size: r.size, date: r.pubDate, seeders: 0, leechers: 0, group: r.group, detailUrl: r.detailUrl,
    })),
  ];

  const bgmForGrouping = bgm;
  const subjectTitles = (s: BangumiSubject) => [s.nameCN, s.name, ...(s.aliases ?? [])];
  const legacyGrouped = groupResourcesBySubject(bgmForGrouping, unifiedResources, {
    subjectTitles,
    resourceTitle: (r) => r.title,
    resourceId: (r) => r.magnet,
  });
  const scoredGrouped = groupResourcesBySubjectV2(bgmForGrouping, unifiedResources, {
    subjectId: (s) => `bangumi:${s.id}`,
    subjectTitles,
    // Bangumi 的 airDate 是 YYYY-MM-DD；只取年份，用于同名不同季的取舍
    subjectYear: (s) => (s.airDate ? s.airDate.slice(0, 4) : undefined),
    subjectTotalEpisodes: (s) => (s.eps > 0 ? s.eps : undefined),
    resourceTitle: (r) => r.title,
    // 空磁力的 Mikan 条目磁力为 ''，不能当 key（会全部撞成一条）
    resourceId: (r) => `${r.source}|${r.title}`,
  });
  // 两套实现都跑：只为了拿差异数据，返回哪一套由 USE_SCORED_MATCHER 决定
  const shadow = compareGrouping(
    legacyGrouped,
    scoredGrouped,
    (s) => `bangumi:${s.id}`,
    (r) => `${r.source}|${r.title}`,
  );
  logMatcherShadow('anime', keyword, shadow);
  const groupedResult = USE_SCORED_MATCHER ? scoredGrouped : legacyGrouped;

  // ── 源状态 ────────────────────────────────────────────
  const countOf: Record<SourceKey, number> = {
    bangumi: bgm.length,
    nyaa: nyaa.length,
    mikan: mikan.length,
    animetosho: atos.length,
    dmhy: dmhy.length,
  };
  const sourceStats: Record<string, SourceStat> = {};
  for (const key of sourceKeys) {
    const s = settled[key];
    // nyaa 是主动禁用（Workers 出口被拦），不是失败也不是空结果
    if (key === 'nyaa') {
      sourceStats[key] = { state: 'skipped', count: 0 };
      continue;
    }
    if (!s) { sourceStats[key] = { state: 'timeout', count: 0 }; continue; }
    if (s.status === 'rejected') { sourceStats[key] = { state: 'failed', count: 0 }; continue; }
    sourceStats[key] = { state: countOf[key] > 0 ? 'ok' : 'empty', count: countOf[key] };
  }
  // Mikan 返回了条目但一条磁力都没解析出来：这是降级（.torrent 下载失败/超预算），
  // 不是「没有资源」，否则「点不动」会被算成成功。
  if (sourceStats.mikan?.state === 'ok' && mikan.every(m => !m.magnet)) {
    sourceStats.mikan.state = 'degraded';
  }

  const diagnostics: SearchDiagnostics = buildDiagnostics({
    category: 'anime_sources',
    keyword,
    page: safePage,
    elapsedMs: deadline.elapsed(),
    budgetMs: ANIME_SEARCH_TIMEOUT_MS,
    deadlineHit: timedOut.length > 0,
    works: bgm.length,
    resources: unifiedResources.length,
    actionable: unifiedResources.filter(isAnimeResourceActionable).length,
    ungrouped: groupedResult.ungrouped.length,
    sources: sourceStats,
  });
  logSearchDiagnostics(diagnostics);

  return {
    keyword,
    page: safePage,
    bgm:   bgmForGrouping,
    nyaa:  sortedNyaa,
    mikan: mikan,
    animetosho: sortedAtos,
    dmhy,
    total: sortedNyaa.length + mikan.length + sortedAtos.length + dmhy.length,
    // 只有 Bangumi 有真实分页；磁力源只有第 1 页，深页仍返回作品卡但无新资源
    hasMore: bangumiPayload.total > safePage * BGM_PAGE_SIZE,
    errors,
    errorKinds,
    grouped: {
      groups: groupedResult.groups.map(g => ({
        subject: g.subject,
        resources: g.resources,
      })),
      ungrouped: groupedResult.ungrouped,
    },
    diagnostics,
  };
}
