/**
 * 动漫搜索类型契约：与 frontend/src/types/search.ts 保持同步，改任一端需同时改另一端。
 */
import type { SearchErrorKind } from '@/utils/error';
import type { SearchDiagnostics } from '@/utils/search-metrics';

export interface BangumiSubject {
  id: number;
  name: string;
  nameCN: string;
  cover: string;
  summary: string;
  airDate: string;
  airWeekday?: number;
  rating: number;
  ratingCount?: number;
  rank?: number;
  eps: number;
  url: string;
  type?: string;
  studio?: string;
  tags?: string[];
  collection?: { wish: number; collect: number; doing: number; dropped: number };
  status?: string;
  /** 全语种别名（v0 的 infobox「别名」）：归组候选，解决罗马音资源归不进去 */
  aliases?: string[];
}

export interface NyaaTorrent {
  id: string;
  title: string;
  magnet: string;
  torrentUrl: string;
  size: string;
  date: string;
  seeders: number;
  leechers: number;
  completed: number;
  trusted: boolean;
  category: string;
  source?: string;
  sourceLabel?: string;
  hasSeedData?: boolean;
  detailUrl?: string;
}

export interface MikanItem {
  title: string;
  magnet: string;
  size: string;
  pubDate: string;
  group: string;
  /** 原站番剧页（未解析磁力的条目靠它落地） */
  detailUrl: string;
}


/** DMHY（动漫花园）单条资源 */
export interface DmhyItem {
  title: string;
  magnet: string;
  size: string;
  pubDate: string;
  group: string;
  detailUrl: string;
}

/** 统一资源类型（归组用，合并各源资源） */
export interface AnimeUnifiedResource {
  /** 来源标识：nyaa | mikan | animetosho | dmhy */
  source: 'nyaa' | 'mikan' | 'animetosho' | 'dmhy';
  /** 来源显示名 */
  sourceLabel: string;
  /** 资源标题 */
  title: string;
  /** 磁力链接 */
  magnet: string;
  /** 文件大小 */
  size: string;
  /** 发布日期 */
  date: string;
  /** 做种数（DMHY/Mikan 无此数据） */
  seeders: number;
  /** 下载者数（DMHY/Mikan 无此数据） */
  leechers: number;
  /** 字幕组 */
  group?: string;
  /** 可信标记（仅 nyaa） */
  trusted?: boolean;
  /** 原站详情页 */
  detailUrl?: string;
}

/** 归组结果项 */
export interface AnimeGroupedItem {
  /** 关联的 Bangumi 作品 */
  subject: BangumiSubject;
  /** 该作品下所有匹配的资源 */
  resources: AnimeUnifiedResource[];
}

export interface AnimeSearchResult {
  keyword: string;
  page: number;
  bgm: BangumiSubject[];
  nyaa: NyaaTorrent[];
  mikan: MikanItem[];
  animetosho: NyaaTorrent[];
  dmhy: DmhyItem[];
  total: number;
  /** 是否还有下一页（Bangumi 分页结果 > 当前页末尾） */
  hasMore?: boolean;
  errors: {
    bangumi: string | null;
    nyaa: string | null;
    mikan: string | null;
    animetosho: string | null;
    dmhy: string | null;
  };
  /** 按源的失败语义（与漫画/影视/小说对齐） */
  errorKinds?: Record<string, SearchErrorKind>;
  /** 作品级归组结果（v1.3.0 新增） */
  grouped?: {
    groups: AnimeGroupedItem[];
    ungrouped: AnimeUnifiedResource[];
  };
  /** 诊断指标：耗时、预算、各源状态、可操作率。前端不渲染 */
  diagnostics?: SearchDiagnostics;
}
