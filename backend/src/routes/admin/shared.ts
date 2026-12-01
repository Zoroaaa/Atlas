/**
 * 管理后台子路由共享配置。
 *
 * 分页默认值与上限统一从此读取，避免各子路由各写一份常量。
 */
import { VALIDATION_RULES } from '@/constants';

const { PAGINATION } = VALIDATION_RULES;

/** 管理后台分页配置（默认页大小 / 列表上限 / 日志上限）。 */
export function getPaginationConfig() {
  return {
    defaultPageSize: PAGINATION.DEFAULT_PAGE_SIZE,
    maxPageSize: PAGINATION.MAX_PAGE_SIZE,
    maxLogPageSize: PAGINATION.MAX_LOG_PAGE_SIZE,
  };
}
