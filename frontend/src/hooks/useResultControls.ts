/**
 * 搜索结果排序/筛选的 URL 状态：读写 `sort` / `filter` 查询参数。
 *
 * 约束：只做参数合并，保留 tab/q/sub 等既有参数；非法值回退默认，
 * 避免切换类别后沿用上一类别的枚举值导致筛选失效。
 */
import { useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';

interface ResultControlsOptions<T extends string, F extends string> {
  sortValues: readonly T[];
  defaultSort: T;
  filterValues?: readonly F[];
  defaultFilter?: F;
}

/**
 * @param options 可选排序/筛选枚举与默认值；不传 filterValues 表示该类别无筛选
 * @returns 当前 effective 的 sort/filter 与写回 URL 的 setter
 */
export function useResultControls<T extends string, F extends string = never>(
  options: ResultControlsOptions<T, F>
) {
  const { sortValues, defaultSort, filterValues, defaultFilter } = options;
  const [params, setParams] = useSearchParams();

  const rawSort = params.get('sort');
  const sort: T = rawSort && (sortValues as readonly string[]).includes(rawSort)
    ? (rawSort as T)
    : defaultSort;

  const rawFilter = params.get('filter');
  const filter: F | undefined = filterValues && rawFilter && (filterValues as readonly string[]).includes(rawFilter)
    ? (rawFilter as F)
    : defaultFilter;

  const setParam = useCallback((key: 'sort' | 'filter', value: string) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set(key, value);
      return next;
    }, { replace: true });
  }, [setParams]);

  const setSort = useCallback((value: T) => setParam('sort', value), [setParam]);
  const setFilter = useCallback((value: F) => setParam('filter', value), [setParam]);

  return { sort, filter, setSort, setFilter };
}
