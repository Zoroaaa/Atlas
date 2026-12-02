/**
 * 收藏分组筛选栏：全部 / 未分组 / 各分组的横向标签。
 *
 * 约束：窄屏用横向滚动而不是换行堆叠，保证分组多时不挤压内容；
 * 标签最小高度 36px，移动端可直接点按。
 */
import React from 'react';
import { Settings2, FolderPlus, Layers, Inbox } from 'lucide-react';
import { clsx } from 'clsx';
import type { FavoriteGroup } from '@/types';

export interface FavoriteGroupBarProps {
  groups: FavoriteGroup[];
  total: number;
  ungroupedCount: number;
  /** 'all' | 'ungrouped' | 分组 id */
  activeGroup: string;
  labels: {
    all: string;
    ungrouped: string;
    manage: string;
    create: string;
    ariaLabel: string;
  };
  onChange: (groupId: string) => void;
  onManage: () => void;
  onCreate: () => void;
}

interface GroupChipProps {
  active: boolean;
  label: string;
  count: number;
  icon: React.ReactNode;
  onClick: () => void;
}

const GroupChip: React.FC<GroupChipProps> = ({ active, label, count, icon, onClick }) => (
  <button
    type="button"
    role="tab"
    aria-selected={active}
    onClick={onClick}
    className={clsx(
      'flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors',
      active
        ? 'bg-primary-500 text-white shadow-sm shadow-primary-500/20'
        : 'bg-surface-100 text-surface-600 hover:bg-surface-200 dark:bg-surface-800 dark:text-surface-300 dark:hover:bg-surface-700'
    )}
  >
    {icon}
    <span className="max-w-[9rem] truncate">{label}</span>
    <span
      className={clsx(
        'rounded px-1 text-[10px] font-semibold tabular-nums',
        active ? 'bg-white/20 text-white' : 'bg-surface-200 text-surface-500 dark:bg-surface-700 dark:text-surface-400'
      )}
    >
      {count}
    </span>
  </button>
);

/** 分组筛选栏：横向滚动 + 新建/管理入口 */
export const FavoriteGroupBar: React.FC<FavoriteGroupBarProps> = ({
  groups,
  total,
  ungroupedCount,
  activeGroup,
  labels,
  onChange,
  onManage,
  onCreate,
}) => (
  <section className="rounded-xl border border-surface-200/60 bg-white p-2 shadow-sm dark:border-surface-700/50 dark:bg-surface-900/40 sm:p-3">
    <div className="flex items-center gap-2">
      <div
        role="tablist"
        aria-label={labels.ariaLabel}
        className="min-w-0 flex-1 overflow-x-auto [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        <div className="flex w-max items-center gap-1.5">
          <GroupChip
            active={activeGroup === 'all'}
            label={labels.all}
            count={total}
            icon={<Layers className="h-3.5 w-3.5" />}
            onClick={() => onChange('all')}
          />
          <GroupChip
            active={activeGroup === 'ungrouped'}
            label={labels.ungrouped}
            count={ungroupedCount}
            icon={<Inbox className="h-3.5 w-3.5" />}
            onClick={() => onChange('ungrouped')}
          />
          {groups.map((group) => (
            <GroupChip
              key={group.id}
              active={activeGroup === group.id}
              label={group.name}
              count={group.favoriteCount}
              icon={null}
              onClick={() => onChange(group.id)}
            />
          ))}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          onClick={onCreate}
          aria-label={labels.create}
          title={labels.create}
          className="flex h-9 w-9 items-center justify-center rounded-lg text-surface-500 transition-colors hover:bg-surface-100 hover:text-primary-600 dark:text-surface-400 dark:hover:bg-surface-800 dark:hover:text-primary-300"
        >
          <FolderPlus className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={onManage}
          aria-label={labels.manage}
          title={labels.manage}
          className="flex h-9 w-9 items-center justify-center rounded-lg text-surface-500 transition-colors hover:bg-surface-100 hover:text-primary-600 dark:text-surface-400 dark:hover:bg-surface-800 dark:hover:text-primary-300"
        >
          <Settings2 className="h-4 w-4" />
        </button>
      </div>
    </div>
  </section>
);
