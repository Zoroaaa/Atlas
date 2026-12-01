/**
 * 聚合搜索响应的缓存键构造与读取决策。
 *
 * 约束：JAV / 小说响应含按用户过滤的源列表，键必须带用户与源版本；
 * refresh 只跳过读取、不改变键，刷新结果写回同一键才能替换旧缓存。
 */

export interface SearchCacheKeyInput {
  categoryId: string;
  keyword: string;
  page: number;
  /** 子模式（JAV 的 code/title/actress），不同子模式结果不同 */
  subMode?: string;
  userId?: string;
  /** Provider 是否注入用户态源列表 */
  userScoped: boolean;
  /** 用户禁用的源 id 集合；null 表示未登录 */
  disabledSources?: Set<string> | null;
  userRevision: number;
  systemRevision: number;
  /** 响应体结构版本，字段或判定逻辑变化时递增 */
  version: number;
}

/** 构造搜索缓存键；用户态与源开关任何变化都会生成不同键。 */
export function buildSearchCacheKey(input: SearchCacheKeyInput): string {
  const { categoryId, keyword, page, subMode, userId, userScoped, disabledSources, userRevision, systemRevision, version } = input;
  const subModeKey = subMode ? `&sub=${encodeURIComponent(subMode)}` : '';
  const userKey = userScoped ? `&u=${encodeURIComponent(userId || 'anonymous')}` : '';
  // 排序保证同一禁用集合始终生成同一个键
  const sourceKey = userScoped && disabledSources && disabledSources.size > 0
    ? `&ds=${encodeURIComponent([...disabledSources].sort().join(','))}`
    : '';
  const revisionKey = `&sr=${userRevision}&gsr=${systemRevision}`;
  return `https://internal/search/${encodeURIComponent(categoryId)}/${encodeURIComponent(keyword)}?page=${page}${subModeKey}${userKey}${sourceKey}${revisionKey}&v=${version}`;
}

/** refresh=true 时跳过 cache.match，但仍以同一键写回。 */
export function shouldReadSearchCache(refresh: boolean | undefined): boolean {
  return refresh !== true;
}
