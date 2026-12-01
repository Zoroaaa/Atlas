/**
 * 聚合搜索失败语义汇总：把后端 errors + errorKinds 归一成
 * 「源不可用 / 限流 / 真正无结果」，供提示文案选择。
 *
 * 约束：有结果时不能弹全失败提示；errorKinds 缺失的源按源不可用处理，
 * 避免把源故障误报成「没有资源」。
 */

export type SearchErrorKind = 'NOT_FOUND' | 'SOURCE_UNAVAILABLE' | 'RATE_LIMITED' | 'PARSE_FAILED';

export interface SearchOutcome {
  /** 有错误文案的源数量 */
  failedSourceCount: number;
  unavailableSourceCount: number;
  rateLimitedSourceCount: number;
  notFoundSourceCount: number;
  /** 有源失败且没有任何结果：应提示源故障而不是「无结果」 */
  allFailed: boolean;
  /** 有结果但仍有源失败：部分成功 */
  partial: boolean;
}

/** 汇总分源失败语义；hasResults 由调用方按各类响应契约判断（通常 total > 0）。 */
export function summarizeSearchOutcome(
  errors: Record<string, string | null> | undefined,
  errorKinds: Record<string, SearchErrorKind> | undefined,
  hasResults: boolean,
): SearchOutcome {
  let unavailable = 0;
  let rateLimited = 0;
  let notFound = 0;
  let failed = 0;

  for (const [key, message] of Object.entries(errors ?? {})) {
    if (!message) continue;
    failed += 1;
    const kind = errorKinds?.[key];
    if (kind === 'NOT_FOUND') notFound += 1;
    else if (kind === 'RATE_LIMITED') rateLimited += 1;
    else unavailable += 1;
  }

  return {
    failedSourceCount: failed,
    unavailableSourceCount: unavailable,
    rateLimitedSourceCount: rateLimited,
    notFoundSourceCount: notFound,
    allFailed: failed > 0 && !hasResults,
    partial: failed > 0 && hasResults,
  };
}

/** 全失败时选择提示类型：限流优先于源不可用，纯 NOT_FOUND 才提示无结果。 */
export function chooseFailureNotice(outcome: SearchOutcome): 'rateLimited' | 'sourceUnavailable' | 'notFound' | null {
  if (!outcome.allFailed) return null;
  if (outcome.rateLimitedSourceCount > 0) return 'rateLimited';
  if (outcome.unavailableSourceCount > 0) return 'sourceUnavailable';
  if (outcome.notFoundSourceCount > 0) return 'notFound';
  return null;
}

/**
 * 从各类聚合响应中收集分源错误。
 * 动漫/漫画/小说用 errors 字段；影视把错误拆成 tmdbError/tpbError/eztvError。
 */
export function collectSourceErrors(data: unknown): Record<string, string | null> {
  const record = data as Record<string, unknown> | null | undefined;
  if (!record) return {};

  const direct = record.errors;
  if (direct && typeof direct === 'object') {
    return direct as Record<string, string | null>;
  }

  const result: Record<string, string | null> = {};
  const movieFields: Array<[string, unknown]> = [
    ['tmdb', record.tmdbError],
    ['tpb', record.tpbError],
    ['eztv', record.eztvError],
  ];
  for (const [key, value] of movieFields) {
    if (typeof value === 'string' && value) result[key] = value;
  }
  return result;
}
