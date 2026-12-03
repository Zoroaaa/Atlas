import type { FavoriteItem as SharedFavoriteItem } from '@codeseek/shared';

/** 控制台搜索历史统计（服务端聚合，覆盖全部记录） */
export interface SearchHistoryStats {
  total: number;
  todayCount: number;
  uniqueKeywords: number;
  activeDays: number;
  topKeywords: Array<{ keyword: string; count: number }>;
}

/** 收藏轻量引用：仅用于判断"是否已收藏"，无需拉取完整详情 */
export type FavoriteRef = Pick<SharedFavoriteItem, 'id' | 'url' | 'code'>;

// API 契约类型 - 从共享包导入
export type {
  SearchHistoryItem,
  FavoriteItem,
  FavoriteGroup,
  SearchResult,
  SearchRequest,
  SearchResponse,
  SearchSuggestion,
  AddFavoriteRequest,
  SaveSearchHistoryRequest,
  SearchStats,
} from '@codeseek/shared';

// ─── 聚合搜索结果类型（anime / movie enriched response）───
//
// ⚠️ 类型同步契约：
//   以下接口与后端 service 文件保持 1:1 结构对应：
//     BangumiSubject  ←→ backend/src/services/anime-search.ts
//     NyaaTorrent      ←→ backend/src/services/anime-search.ts
//     MikanItem         ←→ backend/src/services/anime-search.ts
//     DmhyItem          ←→ backend/src/services/anime-search.ts
//     AnimeEnrichedData ←→ backend/src/routes/search.ts (聚合响应)
//     TMDBResult        ←→ backend/src/services/movie-search.ts
//     ResourceItem      ←→ backend/src/services/movie-search.ts
//     MovieEnrichedData ←→ backend/src/routes/search.ts (聚合响应)
//
//   修改任一端字段时，必须同步更新另一端，否则运行时可能出现静默错误。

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
  /** 作品类型：TV(2)/OVA/Movie(6)/Web(4)/Music(3) — 数字或字符串 */
  type?: string | number;
  /** 制作公司/工作室 */
  studio?: string;
  /** 标签（最多5个热门标签） */
  tags?: string[];
  /** 收藏数据 */
  collection?: { wish: number; collect: number; doing: number; dropped: number };
  /** 放送状态：连载中 / 已完结 / 未开播 */
  status?: string;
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
  /** 原站详情页链接 */
  detailUrl?: string;
}

export interface MikanItem {
  title: string;
  magnet: string;
  size: string;
  pubDate: string;
  group: string;
  /** 原站详情页链接（未解析出磁力的条目用） */
  detailUrl: string;
}

export interface DmhyItem {
  title: string;
  magnet: string;
  size: string;
  pubDate: string;
  group: string;
  detailUrl: string;
}

/** 女优资料（JavBus star 页抓取） */
export interface ActressProfile {
  /** JavBus star slug（如 2xi） */
  id: string;
  /** 显示名（日文名） */
  name: string;
  /** 生日（如 1990-08-14） */
  birthday?: string;
  /** 年龄 */
  age?: number;
  /** 身高 cm */
  height?: number;
  /** 胸围 cm */
  bust?: number;
  /** 罩杯 */
  cup?: string;
  /** 腰围 cm */
  waist?: number;
  /** 臀围 cm */
  hip?: number;
  /** 出身地 */
  prefecture?: string;
  /** 爱好 */
  hobby?: string;
  /** 头像图 URL */
  cover?: string;
  /** 详情页 URL（JavBus star 页） */
  detailUrl: string;
}

/** 女优详情展开结果：资料只在第 1 页返回，翻页沿用 */
export interface ActressDetailResult {
  profile?: ActressProfile;
  works: import('./jav').JavItem[];
  page: number;
  maxPage: number;
  hasMore: boolean;
  normalizedKeyword: string;
}

/** 统一资源类型（归组用，合并各源资源） */
export interface AnimeUnifiedResource {
  source: 'nyaa' | 'mikan' | 'animetosho' | 'dmhy';
  sourceLabel: string;
  title: string;
  magnet: string;
  size: string;
  date: string;
  seeders: number;
  leechers: number;
  group?: string;
  trusted?: boolean;
  /** 原站详情页 */
  detailUrl?: string;
}

/** 归组结果项 */
export interface AnimeGroupedItem {
  subject: BangumiSubject;
  resources: AnimeUnifiedResource[];
}

export interface AnimeEnrichedData {
  resultType: 'anime';
  keyword: string;
  page: number;
  bgm: BangumiSubject[];
  nyaa: NyaaTorrent[];
  mikan: MikanItem[];
  animetosho: NyaaTorrent[];
  dmhy: DmhyItem[];
  total: number;
  /** 是否还有下一页（后端 Bangumi 分页结果） */
  hasMore?: boolean;
  errors: { bangumi: string | null; nyaa: string | null; mikan: string | null; animetosho: string | null; dmhy: string | null };
  /** 按源的失败语义（与后端 SearchResultBase.errorKinds 对应） */
  errorKinds?: Record<string, 'NOT_FOUND' | 'SOURCE_UNAVAILABLE' | 'RATE_LIMITED' | 'PARSE_FAILED'>;
  /** 作品级归组结果 */
  grouped?: {
    groups: AnimeGroupedItem[];
    ungrouped: AnimeUnifiedResource[];
  };
}

export interface TMDBResult {
  id: number;
  title: string;
  originalTitle: string;
  overview: string;
  poster: string | null;
  backdrop: string | null;
  releaseDate: string;
  year: string;
  rating: number;
  voteCount: number;
  mediaType: 'movie' | 'tv';
  source: 'tmdb';
}

export interface ResourceItem {
  title: string;
  magnet: string;
  size: string;
  date: string;
  source: string;
  sourceLabel: string;
  resourceType?: 'magnet' | 'drive' | 'direct';
  driveUrl?: string;
  driveCode?: string;
  /** 原站详情页链接 */
  detailUrl?: string;
  /** 做种数（TPB/EZTV 提供） */
  seeders?: number;
  /** 下载者数（TPB/EZTV 提供） */
  leechers?: number;
  /** 季号（EZTV 直接返回；TPB 无） */
  season?: number;
  /** 集号（同上） */
  episode?: number;
}

export interface MovieEnrichedData {
  resultType: 'movie';
  keyword: string;
  page: number;
  results: TMDBResult[];
  resources: ResourceItem[];
  total: number;
  resourceTotal: number;
  tmdbError: string | null;
  tpbError: string | null;
  eztvError: string | null;     // NEW
  /** 按源的失败语义（与后端 SearchResultBase.errorKinds 对应） */
  errorKinds?: Record<string, 'NOT_FOUND' | 'SOURCE_UNAVAILABLE' | 'RATE_LIMITED' | 'PARSE_FAILED'>;
  resourceSources?: string[];
  /** 作品级归组结果 */
  grouped?: {
    groups: Array<{ subject: TMDBResult; resources: ResourceItem[] }>;
    ungrouped: ResourceItem[];
  };
}

export interface JavEnrichedData {
  resultType: 'jav';
  keyword: string;
  /** 归一化后的日文名（actress 子模式）：供「JavBus 女优搜索」链接使用 */
  normalizedKeyword?: string;
  page: number;
  total: number;
  errors: Record<string, string | null>;
  detail?: {
    code: string;
    title: string;
    cover?: string;
    releaseDate?: string;
    duration?: string;
    publisher?: string;
    director?: string;
    maker?: string;
    series?: string;
    tags: string[];
    actresses: string[];
    detailUrl: string;
    magnets: import('./jav').MagnetItem[];
    /** true 表示详情来自本地库（磁力校验命中），前端提供回源 JavBus 按钮 */
    fromLibrary?: boolean;
  };
  /** 多源搜索结果（与通用模式格式一致，用于 SearchResultsPanel） */
  results?: Array<{
    id: string;
    name: string;
    subtitle?: string;
    icon?: string;
    url: string;
    siteType: string;
    category: string;
    description?: string;
  }>;
  /** 女优资料（actress 子模式，JavBus star 页抓取） */
  actresses?: ActressProfile[];
  /** 女优作品列表（actress 子模式，JavBus 搜索抓取，与女优资料抓取解耦） */
  actressWorks?: import('./jav').JavItem[];
  /** code 模式：未识别为番号（title）或识别但无 JavBus 详情（sources-only） */
  fallback?: 'title' | 'sources-only';
  /** 搜索失败语义：区分「查无此号」与「源暂时不可用」，避免解析文案 */
  searchErrorKind?: 'NOT_FOUND' | 'SOURCE_UNAVAILABLE';
}

export interface MangaEnrichedData {
  resultType: 'manga';
  keyword: string;
  page: number;
  total: number;
  /** 是否还有下一页（后端 hasMore，前端加载更多依据） */
  hasMore?: boolean;
  errors: Record<string, string | null>;
  /** 按源的失败语义（与后端 SearchResultBase.errorKinds 对应） */
  errorKinds?: Record<string, 'NOT_FOUND' | 'SOURCE_UNAVAILABLE' | 'RATE_LIMITED' | 'PARSE_FAILED'>;
  manga: Array<{
    id: string;
    title: string;
    /** 源站原始主标题，用于排查「为什么显示这个名字」 */
    rawTitle?: string;
    cover: string;
    status: string;
    tags: string[];
    year?: string;
    rating?: number;
    description?: string;
    /** 可读语言标签（MangaDex availableTranslatedLanguages） */
    readableLanguages?: string[];
    /** 已知章节数；0 表示源站没有章节 */
    chapterCount?: number;
    /** 没有中文译本：前端应提示，而不是让用户点进去空手而归 */
    noChineseChapters?: boolean;
    lastUpdated?: string;
    officialLinks?: Array<{ label: string; url: string }>;
    source?: 'mangadex' | 'mangaupdates';
    detailUrl?: string;
  }>;
}

export interface NovelItem {
  /** MD5 */
  id: string;
  /** 书名 */
  title: string;
  /** 作者 */
  author: string;
  /** 图书描述 / 简介（从详情页抓取） */
  description: string;
  /** 出版社 / 来源机构（含年份，如 "shu.im, 2011"） */
  publisher: string;
  /** 封面图 URL */
  cover: string;
  /** 语言（如 "中文 [zh]"） */
  language: string;
  /** 文件格式（如 "PDF" / "EPUB" / "MOBI"） */
  format: string;
  /** 文件大小（如 "1.4MB"） */
  size: string;
  /** 出版年份 */
  year: string;
  /** 分类标签（如 "小说类图书"） */
  category: string;
  /** 来源标识（如 "lgli/upload/zlib"） */
  source: string;
  /** 详情页/下载页 URL */
  detailUrl: string;
  /** 源站书籍详情页（与 detailUrl 的 txt 直链区分） */
  siteUrl?: string;
  /** 跨站合并后的其他下载入口 */
  mirrors?: Array<{ source: string; detailUrl: string; size?: string; format?: string }>;
}

export interface NovelEnrichedData {
  resultType: 'novel';
  keyword: string;
  page: number;
  total: number;
  /** 是否还有下一页（后端分页契约） */
  hasMore?: boolean;
  errors: Record<string, string | null>;
  /** 按源的失败语义（与后端 SearchResultBase.errorKinds 对应） */
  errorKinds?: Record<string, 'NOT_FOUND' | 'SOURCE_UNAVAILABLE' | 'RATE_LIMITED' | 'PARSE_FAILED'>;
  novels: NovelItem[];
  /** 多源跳转卡片（与 JAV 的 results 结构一致，由后端从数据库注入） */
  results?: Array<{
    id: string;
    name: string;
    subtitle?: string;
    icon?: string;
    url: string;
    siteType: string;
    category: string;
    description?: string;
  }>;
}

export type EnrichedSearchData = AnimeEnrichedData | MovieEnrichedData | JavEnrichedData | MangaEnrichedData | NovelEnrichedData;
