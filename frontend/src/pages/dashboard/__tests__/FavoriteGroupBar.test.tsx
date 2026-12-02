import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { FavoriteGroupBar } from '../FavoriteGroupBar';

const groups = [
  { id: 'g1', name: '合集', sortOrder: 0, favoriteCount: 2, createdAt: 1 },
  { id: 'g2', name: '稍后看', sortOrder: 1, favoriteCount: 0, createdAt: 2 },
];

const labels = {
  all: '全部',
  ungrouped: '未分组',
  manage: '管理分组',
  create: '新建分组',
  ariaLabel: '收藏分组筛选',
};

function renderBar(activeGroup = 'all') {
  const onChange = vi.fn();
  const onManage = vi.fn();
  const onCreate = vi.fn();
  render(
    <FavoriteGroupBar
      groups={groups}
      total={5}
      ungroupedCount={3}
      activeGroup={activeGroup}
      labels={labels}
      onChange={onChange}
      onManage={onManage}
      onCreate={onCreate}
    />
  );
  return { onChange, onManage, onCreate };
}

describe('FavoriteGroupBar', () => {
  it('渲染全部/未分组/自定义分组及各自计数', () => {
    renderBar();

    expect(screen.getByRole('tab', { name: /全部/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: /未分组/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /合集/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /稍后看/ })).toBeInTheDocument();
    expect(screen.getByText('5')).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
  });

  it('窄屏使用横向滚动容器，标签保持单行并满足点按高度', () => {
    renderBar();

    const tablist = screen.getByRole('tablist');
    expect(tablist.className).toContain('overflow-x-auto');
    expect(tablist.className).not.toContain('flex-wrap');

    for (const tab of screen.getAllByRole('tab')) {
      expect(tab.className).toContain('h-9');
      expect(tab.className).toContain('shrink-0');
    }
  });

  it('点击分组触发切换，新建与管理分别回调', () => {
    const { onChange, onManage, onCreate } = renderBar();

    fireEvent.click(screen.getByRole('tab', { name: /合集/ }));
    expect(onChange).toHaveBeenCalledWith('g1');

    fireEvent.click(screen.getByRole('button', { name: '新建分组' }));
    fireEvent.click(screen.getByRole('button', { name: '管理分组' }));
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onManage).toHaveBeenCalledTimes(1);
  });

  it('当前分组高亮由 activeGroup 决定', () => {
    renderBar('g2');

    expect(screen.getByRole('tab', { name: /稍后看/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: /全部/ })).toHaveAttribute('aria-selected', 'false');
  });
});
