import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@/i18n';
import { FavoriteGroupManagerModal } from '../FavoriteGroupManagerModal';

const groups = [
  { id: 'g1', name: '合集', sortOrder: 0, favoriteCount: 2, createdAt: 1 },
  { id: 'g2', name: '稍后看', sortOrder: 1, favoriteCount: 0, createdAt: 2 },
];

const labels = {
  title: '管理分组',
  description: '删除分组不会删除收藏',
  newPlaceholder: '输入分组名称',
  create: '新建分组',
  rename: '重命名',
  save: '保存',
  cancel: '取消',
  delete: '删除分组',
  moveUp: '上移',
  moveDown: '下移',
  empty: '还没有分组',
};

function renderModal(overrides: Partial<React.ComponentProps<typeof FavoriteGroupManagerModal>> = {}) {
  const onCreate = vi.fn().mockResolvedValue(true);
  const onRename = vi.fn().mockResolvedValue(true);
  const onDelete = vi.fn();
  const onReorder = vi.fn();
  render(
    <FavoriteGroupManagerModal
      isOpen
      groups={groups}
      labels={labels}
      onClose={vi.fn()}
      onCreate={onCreate}
      onRename={onRename}
      onDelete={onDelete}
      onReorder={onReorder}
      {...overrides}
    />
  );
  return { onCreate, onRename, onDelete, onReorder };
}

describe('FavoriteGroupManagerModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('输入名称后新建分组，成功后清空输入', async () => {
    const { onCreate } = renderModal();

    const input = screen.getByPlaceholderText('输入分组名称');
    fireEvent.change(input, { target: { value: '  新分组  ' } });
    fireEvent.click(screen.getByRole('button', { name: '新建分组' }));

    await waitFor(() => expect(onCreate).toHaveBeenCalledWith('新分组'));
    await waitFor(() => expect(input).toHaveValue(''));
  });

  it('重命名时回填当前名称并提交', async () => {
    const { onRename } = renderModal();

    const renameButtons = screen.getAllByRole('button', { name: '重命名' });
    fireEvent.click(renameButtons[0]);

    const input = screen.getByDisplayValue('合集');
    fireEvent.change(input, { target: { value: '精选' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(onRename).toHaveBeenCalledWith('g1', '精选'));
  });

  it('删除分组只回调，不在此处自行删除列表项', () => {
    const { onDelete } = renderModal();

    const deleteButtons = screen.getAllByRole('button', { name: '删除分组' });
    fireEvent.click(deleteButtons[0]);

    expect(onDelete).toHaveBeenCalledWith(groups[0]);
  });

  it('上下移动按新顺序回调 reorder', () => {
    const { onReorder } = renderModal();

    const downButtons = screen.getAllByRole('button', { name: '下移' });
    fireEvent.click(downButtons[0]);
    expect(onReorder).toHaveBeenLastCalledWith(['g2', 'g1']);

    const upButtons = screen.getAllByRole('button', { name: '上移' });
    fireEvent.click(upButtons[1]);
    expect(onReorder).toHaveBeenLastCalledWith(['g2', 'g1']);
  });

  it('首项不可上移、末项不可下移', () => {
    renderModal();

    const upButtons = screen.getAllByRole('button', { name: '上移' });
    const downButtons = screen.getAllByRole('button', { name: '下移' });
    expect(upButtons[0]).toBeDisabled();
    expect(downButtons[downButtons.length - 1]).toBeDisabled();
  });
});
