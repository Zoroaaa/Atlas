/**
 * 聚合结果面板通用外壳：统计区 + 工具栏操作 + 分源错误提示 / 空态 / 列表 + 分页。
 *
 * 只抽四类面板结构一致的部分；动漫 / 影视的分组视图与排序仍在各自面板内实现。
 */
import React from 'react';
import { ExternalLink } from 'lucide-react';
import { PanelSection } from './Workbench';
import { Toolbar } from './Toolbar';
import { Pagination } from './Pagination';

export interface ResultPanelPagination {
  page: number;
  totalPages: number;
  onChange: (page: number) => void;
  prevLabel: string;
  nextLabel: string;
}

interface ResultPanelShellProps {
  /** 工具栏左侧统计文案 */
  summary: React.ReactNode;
  /** 工具栏右侧操作（分享 / 刷新等） */
  actions?: React.ReactNode;
  /** 列表上方的分源错误提示 */
  notices?: React.ReactNode;
  isEmpty: boolean;
  empty: React.ReactNode;
  children: React.ReactNode;
  pagination: ResultPanelPagination;
  /** 服务端还有下一页时展示「加载更多」 */
  onLoadMore?: () => void;
  loadMoreLabel?: string;
}

export const ResultPanelShell: React.FC<ResultPanelShellProps> = ({
  summary,
  actions,
  notices,
  isEmpty,
  empty,
  children,
  pagination,
  onLoadMore,
  loadMoreLabel,
}) => (
  <PanelSection>
    <Toolbar left={<span className="type-meta">{summary}</span>} right={actions} />

    <div className="px-4 pb-4 pt-3 sm:px-5 sm:pb-5">
      {notices}

      {isEmpty ? empty : children}

      <Pagination
        page={pagination.page}
        totalPages={pagination.totalPages}
        onChange={pagination.onChange}
        prevLabel={pagination.prevLabel}
        nextLabel={pagination.nextLabel}
      />

      {onLoadMore ? (
        <div className="flex justify-center">
          <button
            type="button"
            onClick={onLoadMore}
            className="inline-flex h-8 items-center gap-1 rounded-lg px-3 text-[11px] text-primary-600 transition-colors hover:bg-primary-50 dark:hover:bg-primary-900/20"
          >
            {loadMoreLabel}
            <ExternalLink className="h-3 w-3" />
          </button>
        </div>
      ) : null}
    </div>
  </PanelSection>
);
