/**
 * 在线播放平台管理页：个人中心维护自己的平台，管理后台维护系统平台。
 *
 * scope=user：系统平台只读 + 我的平台增删改；scope=admin：只操作系统平台。
 * 平台列表决定 JAV 详情「在线播放」弹窗展示哪些站点，因此按展示顺序统一排序。
 */
import React, { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Edit, LockKeyhole, Play, Plus, Trash2 } from 'lucide-react';
import { clsx } from 'clsx';
import { useTranslation } from 'react-i18next';
import { Badge, Button, Card, EmptyState, Input, Loading, Modal } from '@/components/ui';
import { useToast } from '@/hooks/useNotification';
import { useAdminPlayPlatforms, useMyPlayPlatforms, playPlatformKeys } from '@/hooks';
import { playPlatformApi } from '@/services/api';
import type { PlayPlatform } from '@/types';

type Scope = 'user' | 'admin';

interface PlayPlatformManagementPageProps {
  scope: Scope;
}

interface PlatformFormState {
  name: string;
  urlTemplate: string;
  trailingSlash: boolean;
  displayOrder: number;
}

const emptyForm: PlatformFormState = {
  name: '',
  urlTemplate: '',
  trailingSlash: false,
  displayOrder: 100,
};

export const PlayPlatformManagementPage: React.FC<PlayPlatformManagementPageProps> = ({ scope }) => {
  const { t } = useTranslation(['dashboard']);
  const toast = useToast();
  const queryClient = useQueryClient();

  const isUserScope = scope === 'user';
  const mineQuery = useMyPlayPlatforms(isUserScope);
  const adminQuery = useAdminPlayPlatforms(!isUserScope);
  const isLoading = isUserScope ? mineQuery.isLoading : adminQuery.isLoading;

  const [tab, setTab] = useState<'mine' | 'system'>('mine');
  const [modal, setModal] = useState<{
    open: boolean;
    mode: 'create' | 'edit';
    item: PlayPlatform | null;
  }>({ open: false, mode: 'create', item: null });
  const [form, setForm] = useState<PlatformFormState>(emptyForm);

  const systemPlatforms = isUserScope ? (mineQuery.data?.system || []) : (adminQuery.data || []);
  const myPlatforms = isUserScope ? (mineQuery.data?.mine || []) : [];

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: playPlatformKeys.mine });
    queryClient.invalidateQueries({ queryKey: playPlatformKeys.admin });
  };

  // ── 表单 ─────────────────────────────────────────────

  const openCreate = () => {
    setForm(emptyForm);
    setModal({ open: true, mode: 'create', item: null });
  };

  const openEdit = (item: PlayPlatform) => {
    setForm({
      name: item.name,
      urlTemplate: item.urlTemplate,
      trailingSlash: item.trailingSlash,
      displayOrder: item.displayOrder,
    });
    setModal({ open: true, mode: 'edit', item });
  };

  const closeModal = () => setModal({ open: false, mode: 'create', item: null });

  const save = async () => {
    if (!form.name.trim() || !form.urlTemplate.trim()) {
      toast.error(t('dashboard:playPlatforms.requiredFields'));
      return;
    }
    const payload = {
      name: form.name.trim(),
      urlTemplate: form.urlTemplate.trim(),
      trailingSlash: form.trailingSlash,
      displayOrder: form.displayOrder,
    };
    try {
      if (modal.mode === 'create') {
        if (isUserScope) {
          await playPlatformApi.createMine(payload);
        } else {
          await playPlatformApi.createSystem(payload);
        }
        toast.success(t('dashboard:categories.createSuccess'));
      } else if (modal.item) {
        if (isUserScope) {
          await playPlatformApi.updateMine(modal.item.id, payload);
        } else {
          await playPlatformApi.updateSystem(modal.item.id, payload);
        }
        toast.success(t('dashboard:categories.updateSuccess'));
      }
      closeModal();
      invalidate();
    } catch (err) {
      toast.error(
        t(modal.mode === 'create'
          ? 'dashboard:categories.createFailedTitle'
          : 'dashboard:categories.updateFailedTitle'),
        err instanceof Error ? err.message : t('dashboard:categories.retryLater')
      );
    }
  };

  const remove = async (item: PlayPlatform) => {
    if (!window.confirm(t('dashboard:playPlatforms.deleteConfirm', { name: item.name }))) return;
    try {
      if (isUserScope) {
        await playPlatformApi.deleteMine(item.id);
      } else {
        await playPlatformApi.deleteSystem(item.id);
      }
      toast.success(t('dashboard:categories.deleteSuccess'));
      invalidate();
    } catch {
      toast.error(t('dashboard:categories.deleteFailedTitle'));
    }
  };

  // ── 渲染 ─────────────────────────────────────────────

  if (isLoading) {
    return <Loading text={t('dashboard:playPlatforms.loading')} />;
  }

  const renderRow = (platform: PlayPlatform, readOnly: boolean) => (
    <div
      key={platform.id}
      className="flex flex-col gap-2 rounded-xl border border-stone-200/70 bg-white px-3 py-2.5 transition-colors dark:border-stone-700/60 dark:bg-stone-900/60 sm:flex-row sm:items-center"
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-400">
          <Play className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-sm font-medium text-stone-800 dark:text-stone-100">
              {platform.name}
            </span>
            <Badge variant={platform.isSystem ? 'primary' : 'accent'} className="text-[10px]">
              {platform.isSystem ? t('dashboard:playPlatforms.system') : t('dashboard:playPlatforms.mine')}
            </Badge>
            {platform.trailingSlash && (
              <Badge variant="info" className="text-[10px]">
                {t('dashboard:playPlatforms.trailingSlash')}
              </Badge>
            )}
            <span className="text-[11px] tabular-nums text-stone-400">
              {t('dashboard:playPlatforms.orderValue', { order: platform.displayOrder })}
            </span>
          </div>
          <p className="mt-0.5 truncate text-xs text-stone-500 dark:text-stone-400">
            {platform.urlTemplate}
          </p>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1 self-end sm:self-auto">
        {readOnly ? (
          <span
            title={t('dashboard:playPlatforms.systemLocked')}
            className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] text-stone-400"
          >
            <LockKeyhole className="h-3.5 w-3.5" />
            {t('dashboard:playPlatforms.systemLockedShort')}
          </span>
        ) : (
          <>
            <IconButton title={t('dashboard:sources.actionEdit')} onClick={() => openEdit(platform)}>
              <Edit className="h-3.5 w-3.5" />
            </IconButton>
            <IconButton danger title={t('dashboard:sources.actionDelete')} onClick={() => remove(platform)}>
              <Trash2 className="h-3.5 w-3.5" />
            </IconButton>
          </>
        )}
      </div>
    </div>
  );

  const renderList = (items: PlayPlatform[], readOnly: boolean, emptyText: string) => (
    <Card className="overflow-hidden">
      <div className="space-y-1.5 p-3">
        {items.length > 0 ? (
          items.map((item) => renderRow(item, readOnly))
        ) : (
          <p className="px-1 py-6 text-center text-xs text-stone-400">{emptyText}</p>
        )}
      </div>
    </Card>
  );

  const statsCards = isUserScope
    ? [
        { label: t('dashboard:playPlatforms.systemCount'), value: systemPlatforms.length },
        { label: t('dashboard:playPlatforms.myCount'), value: myPlatforms.length },
      ]
    : [{ label: t('dashboard:playPlatforms.systemCount'), value: systemPlatforms.length }];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-stone-900 dark:text-stone-100">
            {isUserScope ? t('dashboard:playPlatforms.title') : t('dashboard:playPlatforms.adminTitle')}
          </h1>
          <p className="mt-1 text-sm text-stone-500 dark:text-stone-400">
            {isUserScope
              ? t('dashboard:playPlatforms.subtitle')
              : t('dashboard:playPlatforms.adminSubtitle')}
          </p>
        </div>
        {(!isUserScope || tab === 'mine') && (
          <Button variant="primary" size="sm" leftIcon={<Plus className="h-4 w-4" />} onClick={openCreate}>
            {t('dashboard:playPlatforms.add')}
          </Button>
        )}
      </div>

      <div className={clsx('grid gap-2 sm:gap-3', isUserScope ? 'grid-cols-2' : 'grid-cols-1')}>
        {statsCards.map((item) => (
          <div
            key={item.label}
            className="rounded-2xl border border-stone-200/70 bg-white px-3 py-2.5 dark:border-stone-700/60 dark:bg-stone-900/70"
          >
            <p className="text-[11px] font-medium text-stone-500 dark:text-stone-400">{item.label}</p>
            <p className="mt-0.5 text-lg font-bold tabular-nums text-stone-900 dark:text-stone-100">
              {item.value}
            </p>
          </div>
        ))}
      </div>

      {isUserScope ? (
        <div className="space-y-3">
          <div className="flex gap-1 rounded-xl bg-stone-100 p-1 dark:bg-stone-800/60">
            <TabButton active={tab === 'mine'} onClick={() => setTab('mine')}>
              {t('dashboard:playPlatforms.tabMine')}
            </TabButton>
            <TabButton active={tab === 'system'} onClick={() => setTab('system')}>
              {t('dashboard:playPlatforms.tabSystem')}
            </TabButton>
          </div>

          {tab === 'mine' ? (
            myPlatforms.length === 0 ? (
              <EmptyState
                icon={<Play className="h-12 w-12" />}
                title={t('dashboard:playPlatforms.emptyMineTitle')}
                description={t('dashboard:playPlatforms.emptyMineDesc')}
                action={
                  <Button variant="primary" onClick={openCreate} leftIcon={<Plus className="h-4 w-4" />}>
                    {t('dashboard:playPlatforms.add')}
                  </Button>
                }
              />
            ) : (
              renderList(myPlatforms, false, t('dashboard:playPlatforms.emptyMineTitle'))
            )
          ) : (
            renderList(systemPlatforms, true, t('dashboard:playPlatforms.emptySystem'))
          )}
        </div>
      ) : (
        renderList(systemPlatforms, false, t('dashboard:playPlatforms.emptySystem'))
      )}

      <Modal
        isOpen={modal.open}
        onClose={closeModal}
        title={modal.mode === 'create'
          ? t('dashboard:playPlatforms.add')
          : t('dashboard:playPlatforms.edit')}
        footer={(
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={closeModal}>
              {t('dashboard:sources.cancel')}
            </Button>
            <Button variant="primary" onClick={save}>
              {modal.mode === 'create'
                ? t('dashboard:sources.create')
                : t('dashboard:sources.saveChanges')}
            </Button>
          </div>
        )}
      >
        <div className="space-y-3">
          <Input
            label={t('dashboard:playPlatforms.nameLabel')}
            value={form.name}
            onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))}
            placeholder={t('dashboard:playPlatforms.namePlaceholder')}
            fullWidth
          />
          <Input
            label={t('dashboard:playPlatforms.urlTemplateLabel')}
            value={form.urlTemplate}
            onChange={(event) => setForm((prev) => ({ ...prev, urlTemplate: event.target.value }))}
            placeholder="https://example.com/search/{code}"
            fullWidth
          />
          <p className="text-xs text-stone-500 dark:text-stone-400">
            {t('dashboard:playPlatforms.urlTemplateHint')}
          </p>
          <div className="grid grid-cols-2 gap-3">
            <Input
              label={t('dashboard:playPlatforms.displayOrder')}
              type="number"
              min={0}
              max={9999}
              value={form.displayOrder}
              onChange={(event) => setForm((prev) => ({ ...prev, displayOrder: Number(event.target.value) }))}
              fullWidth
            />
            <label className="flex items-center gap-2 pt-6 text-sm text-stone-700 dark:text-stone-300">
              <input
                type="checkbox"
                checked={form.trailingSlash}
                onChange={(event) => setForm((prev) => ({ ...prev, trailingSlash: event.target.checked }))}
                className="h-4 w-4 rounded border-stone-300 text-amber-500"
              />
              {t('dashboard:playPlatforms.trailingSlash')}
            </label>
          </div>
        </div>
      </Modal>
    </div>
  );
};

// ── 小组件 ───────────────────────────────────────────

const IconButton: React.FC<{
  title: string;
  onClick?: () => void;
  danger?: boolean;
  children: React.ReactNode;
}> = ({ title, onClick, danger, children }) => (
  <button
    type="button"
    title={title}
    onClick={onClick}
    className={clsx(
      'inline-flex h-7 w-7 items-center justify-center rounded-lg transition-colors',
      danger
        ? 'text-red-500 hover:bg-red-50 dark:hover:bg-red-500/10'
        : 'text-stone-500 hover:bg-stone-100 dark:text-stone-400 dark:hover:bg-stone-800'
    )}
  >
    {children}
  </button>
);

const TabButton: React.FC<{
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}> = ({ active, onClick, children }) => (
  <button
    type="button"
    onClick={onClick}
    className={clsx(
      'flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium transition-all',
      active
        ? 'bg-white text-stone-900 shadow-sm dark:bg-stone-900 dark:text-stone-100'
        : 'text-stone-500 hover:text-stone-700 dark:text-stone-400 dark:hover:text-stone-200'
    )}
  >
    {children}
  </button>
);

PlayPlatformManagementPage.displayName = 'PlayPlatformManagementPage';
