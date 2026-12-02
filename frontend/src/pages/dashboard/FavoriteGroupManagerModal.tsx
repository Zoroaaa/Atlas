/**
 * 收藏分组管理弹窗：新建、重命名、排序与删除集中在一处。
 *
 * 约束：删除分组只解除归属，收藏本身保留并回到「未分组」（由服务端保证）；
 * 这里的回调只负责发起请求，失败提示与确认框由页面统一处理。
 */
import React, { useEffect, useState } from 'react';
import { ChevronUp, ChevronDown, Pencil, Trash2, Check, X, FolderPlus } from 'lucide-react';
import { Modal, Button, Input } from '@/components/ui';
import type { FavoriteGroup } from '@/types';

export interface FavoriteGroupManagerModalProps {
  isOpen: boolean;
  groups: FavoriteGroup[];
  pending?: boolean;
  labels: {
    title: string;
    description: string;
    newPlaceholder: string;
    create: string;
    rename: string;
    save: string;
    cancel: string;
    delete: string;
    moveUp: string;
    moveDown: string;
    empty: string;
  };
  onClose: () => void;
  onCreate: (name: string) => Promise<boolean>;
  onRename: (id: string, name: string) => Promise<boolean>;
  onDelete: (group: FavoriteGroup) => void;
  onReorder: (ids: string[]) => void;
}

/** 分组管理弹窗：桌面与移动端共用，列表项按钮保持 36px 命中区 */
export const FavoriteGroupManagerModal: React.FC<FavoriteGroupManagerModalProps> = ({
  isOpen,
  groups,
  pending = false,
  labels,
  onClose,
  onCreate,
  onRename,
  onDelete,
  onReorder,
}) => {
  const [newName, setNewName] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');

  // 弹窗关闭后清空临时输入，避免下次打开残留上一次的编辑内容
  useEffect(() => {
    if (!isOpen) {
      setNewName('');
      setEditingId(null);
      setEditingName('');
    }
  }, [isOpen]);

  const submitCreate = async () => {
    const name = newName.trim();
    if (!name) return;
    const ok = await onCreate(name);
    if (ok) setNewName('');
  };

  const submitRename = async () => {
    const name = editingName.trim();
    if (!editingId || !name) return;
    const ok = await onRename(editingId, name);
    if (ok) {
      setEditingId(null);
      setEditingName('');
    }
  };

  const move = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= groups.length) return;
    const ids = groups.map((group) => group.id);
    [ids[index], ids[target]] = [ids[target], ids[index]];
    onReorder(ids);
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={labels.title} size="md">
      <div className="space-y-4">
        <p className="text-sm text-surface-500 dark:text-surface-400">{labels.description}</p>

        <div className="flex items-center gap-2">
          <Input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder={labels.newPlaceholder}
            maxLength={30}
            fullWidth
            onKeyDown={(e) => {
              if (e.key === 'Enter') void submitCreate();
            }}
          />
          <Button
            variant="primary"
            leftIcon={<FolderPlus className="h-4 w-4" />}
            onClick={() => void submitCreate()}
            disabled={pending || !newName.trim()}
          >
            {labels.create}
          </Button>
        </div>

        {groups.length === 0 ? (
          <p className="rounded-lg bg-surface-50 px-3 py-6 text-center text-sm text-surface-500 dark:bg-surface-800/50 dark:text-surface-400">
            {labels.empty}
          </p>
        ) : (
          <ul className="divide-y divide-surface-200 overflow-hidden rounded-lg border border-surface-200 dark:divide-surface-700 dark:border-surface-700">
            {groups.map((group, index) => {
              const editing = editingId === group.id;
              return (
                <li key={group.id} className="flex items-center gap-2 px-2 py-2 sm:px-3">
                  {editing ? (
                    <>
                      <Input
                        value={editingName}
                        onChange={(e) => setEditingName(e.target.value)}
                        maxLength={30}
                        fullWidth
                        autoFocus
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void submitRename();
                          if (e.key === 'Escape') setEditingId(null);
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => void submitRename()}
                        disabled={pending || !editingName.trim()}
                        aria-label={labels.save}
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-success-600 hover:bg-success-50 disabled:opacity-40 dark:hover:bg-success-900/20"
                      >
                        <Check className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        aria-label={labels.cancel}
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-surface-500 hover:bg-surface-100 dark:text-surface-400 dark:hover:bg-surface-800"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </>
                  ) : (
                    <>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-surface-900 dark:text-surface-100">{group.name}</p>
                        <p className="text-xs text-surface-500 dark:text-surface-400">{group.favoriteCount}</p>
                      </div>
                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => move(index, -1)}
                          disabled={pending || index === 0}
                          aria-label={labels.moveUp}
                          className="flex h-9 w-9 items-center justify-center rounded-lg text-surface-500 hover:bg-surface-100 disabled:opacity-30 dark:text-surface-400 dark:hover:bg-surface-800"
                        >
                          <ChevronUp className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => move(index, 1)}
                          disabled={pending || index === groups.length - 1}
                          aria-label={labels.moveDown}
                          className="flex h-9 w-9 items-center justify-center rounded-lg text-surface-500 hover:bg-surface-100 disabled:opacity-30 dark:text-surface-400 dark:hover:bg-surface-800"
                        >
                          <ChevronDown className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(group.id);
                            setEditingName(group.name);
                          }}
                          disabled={pending}
                          aria-label={labels.rename}
                          className="flex h-9 w-9 items-center justify-center rounded-lg text-surface-500 hover:bg-surface-100 disabled:opacity-40 dark:text-surface-400 dark:hover:bg-surface-800"
                        >
                          <Pencil className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDelete(group)}
                          disabled={pending}
                          aria-label={labels.delete}
                          className="flex h-9 w-9 items-center justify-center rounded-lg text-error-500 hover:bg-error-50 disabled:opacity-40 dark:hover:bg-error-900/20"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        <div className="flex justify-end">
          <Button variant="outline" onClick={onClose}>
            {labels.cancel}
          </Button>
        </div>
      </div>
    </Modal>
  );
};
