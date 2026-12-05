import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Bell, BellRing, CheckCheck, ExternalLink, Mail, Moon, Send, ShieldCheck, Trash2 } from 'lucide-react';
import { clsx } from 'clsx';
import { Button, Card, EmptyState, Input, Loading, Switch, Tabs } from '@/components/ui';
import { Pagination, HelpLink } from '@/components/workbench';
import {
  useNotificationInbox, useMarkNotificationsRead, useRemoveNotifications,
  useNotificationPreferences, useNotificationPreferenceActions, useToast,
} from '@/hooks';
import { notificationApi } from '@/services/api';
import { describeNotification, notificationTargetPath } from '@/components/notifications/notificationView';
import { NotificationDetailModal } from '@/components/notifications/NotificationDetailModal';
import { formatRelativeTime } from '@/utils/relativeTime';
import { usePullToRefresh } from '@/components/layout/PullToRefresh';
import {
  classifyPushError,
  resolvePushUi,
  type PushErrorKey,
  type PushPermissionState,
} from './pushNotificationState';
import type { NotificationItem } from '@/types';

const PAGE_SIZE = 20;
/**
 * 设置页里展示的通知类型。
 * 即将发售提醒（T-7 / T-3 / T-1，release-reminder.ts）已在服务端合并归入 follow.new_work（payload.kind = 'release'），共用此处开关。
 */
const PREF_GROUPS = [
  { id: 'follow', types: ['follow.new_work'] },
  { id: 'community', types: ['community.like', 'community.comment', 'community.favorite', 'community.report_resolved'] },
  { id: 'feedback', types: ['feedback.reply'] },
  { id: 'site', types: ['site.announcement'] },
  { id: 'content', types: ['content.subscription'] },
] as const;
const PREF_TYPES = PREF_GROUPS.flatMap((group) => group.types);
/** 邮件渠道由业务模块单独发送（避免重复投递），设置页只保留站内开关 */
const PREF_EMAIL_MANAGED_ELSEWHERE = new Set<string>(['feedback.reply']);
const PREF_KEYS: Record<string, { label: string; desc: string }> = {
  'follow.new_work': { label: 'typeNewWork', desc: 'typeNewWorkDesc' },
  'community.like': { label: 'typeCommunityLike', desc: 'typeCommunityLikeDesc' },
  'community.comment': { label: 'typeCommunityComment', desc: 'typeCommunityCommentDesc' },
  'community.favorite': { label: 'typeCommunityFavorite', desc: 'typeCommunityFavoriteDesc' },
  'community.report_resolved': { label: 'typeCommunityReport', desc: 'typeCommunityReportDesc' },
  'feedback.reply': { label: 'typeFeedbackReply', desc: 'typeFeedbackReplyDesc' },
  'site.announcement': { label: 'typeSiteAnnouncement', desc: 'typeSiteAnnouncementDesc' },
  'content.subscription': { label: 'typeContentSubscription', desc: 'typeContentSubscriptionDesc' },
};

/** 收件箱类型筛选：与服务端 category 参数一一对应 */
const INBOX_CATEGORIES = [
  { id: 'all', key: 'notify:page.categoryAll' },
  { id: 'follow', key: 'notify:page.categoryFollow' },
  { id: 'community', key: 'notify:page.categoryCommunity' },
  { id: 'feedback', key: 'notify:page.categoryFeedback' },
  { id: 'site', key: 'notify:page.categorySite' },
  { id: 'content', key: 'notify:page.categoryContent' },
] as const;

const Inbox: React.FC = () => {
  const { t, i18n } = useTranslation(['notify', 'search']);
  const navigate = useNavigate();
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [category, setCategory] = useState<string>('all');
  const [page, setPage] = useState(1);
  const [detailItem, setDetailItem] = useState<NotificationItem | null>(null);

  const { data, isLoading, refetch } = useNotificationInbox(page, PAGE_SIZE, true, unreadOnly, category);
  usePullToRefresh(async () => {
    await refetch();
  });
  const markRead = useMarkNotificationsRead();
  const { remove, clearRead } = useRemoveNotifications();

  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const unread = data?.unread ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  useEffect(() => { setPage(1); }, [unreadOnly, category]);
  useEffect(() => { if (page > totalPages) setPage(totalPages); }, [page, totalPages]);

  return (
    <div className="space-y-4">
      <Card className="p-4 border-surface-200/50 dark:border-surface-700/50 shadow-lg">
        <div className="flex flex-col sm:flex-row sm:items-center gap-3">
          <Tabs
            tabs={[
              { id: 'all', label: t('notify:page.filterAll') },
              { id: 'unread', label: `${t('notify:page.filterUnread')}${unread > 0 ? ` (${unread})` : ''}` },
            ]}
            activeTab={unreadOnly ? 'unread' : 'all'}
            onChange={(id) => setUnreadOnly(id === 'unread')}
          />
          <div className="flex gap-2 sm:ml-auto">
            <HelpLink sectionId="notification-center" />
            <Button
              variant="outline" size="sm" leftIcon={<CheckCheck className="w-4 h-4" />}
              disabled={unread === 0} isLoading={markRead.isPending}
              onClick={() => markRead.mutate(undefined)}
            >
              {t('notify:markAllRead')}
            </Button>
            <Button
              variant="outline" size="sm" leftIcon={<Trash2 className="w-4 h-4" />}
              isLoading={clearRead.isPending}
              onClick={() => { if (confirm(t('notify:page.confirmClearRead'))) clearRead.mutate(); }}
            >
              {t('notify:page.clearRead')}
            </Button>
          </div>
        </div>
        {/* 类型筛选：切换后回到第一页，与未读/分页组合互不覆盖 */}
        <div className="mt-3 flex flex-wrap gap-1.5">
          {INBOX_CATEGORIES.map((item) => {
            const active = category === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setCategory(item.id)}
                aria-pressed={active}
                className={clsx(
                  'h-7 rounded-lg px-2.5 text-xs font-medium transition-colors',
                  active
                    ? 'bg-primary-500 text-white'
                    : 'bg-surface-100 text-surface-600 hover:bg-surface-200 dark:bg-surface-800/60 dark:text-surface-300 dark:hover:bg-surface-700'
                )}
              >
                {t(item.key)}
              </button>
            );
          })}
        </div>
      </Card>

      {isLoading ? (
        <div className="flex items-center justify-center py-16"><Loading size="lg" /></div>
      ) : items.length === 0 ? (
        <EmptyState icon={<Bell className="w-12 h-12" />} title={unreadOnly ? t('notify:page.emptyUnread') : t('notify:empty')} />
      ) : (
        <Card className="p-2 sm:p-4 border-surface-200/50 dark:border-surface-700/50 shadow-lg">
          <ul className="divide-y divide-surface-100 dark:divide-surface-800">
            {items.map((item) => {
              const view = describeNotification(item, t);
              const target = notificationTargetPath(view);
              return (
                <li key={item.id} className="flex items-start gap-3 px-2 py-3">
                  <span className={clsx('mt-2 h-2 w-2 shrink-0 rounded-full', item.isRead ? 'bg-transparent' : 'bg-rose-500')} />
                  <div className="min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={() => setDetailItem(item)}
                      className="block w-full text-left"
                      title={t('notify:detail.open')}
                      aria-label={t('notify:detail.open')}
                    >
                      <p className={clsx('text-sm leading-snug', item.isRead ? 'text-surface-600 dark:text-surface-400' : 'font-semibold text-surface-900 dark:text-surface-100')}>
                        {view.title}
                      </p>
                      {view.body ? <p className="mt-0.5 truncate text-xs text-surface-500">{view.body}</p> : null}
                      <p className="mt-0.5 text-xs text-surface-400">{formatRelativeTime(item.createdAt, i18n.language)}</p>
                    </button>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {target ? (
                      <button
                        type="button"
                        onClick={() => {
                          if (!item.isRead) markRead.mutate([item.id]);
                          navigate(target);
                        }}
                        className="rounded-lg p-2 text-surface-400 transition-colors hover:bg-surface-100 hover:text-surface-600 dark:hover:bg-surface-800"
                        title={t('notify:page.open')} aria-label={t('notify:page.open')}
                      >
                        <ExternalLink className="h-4 w-4" />
                      </button>
                    ) : null}
                    {!item.isRead ? (
                      <button
                        type="button"
                        onClick={() => markRead.mutate([item.id])}
                        className="rounded-lg p-2 text-surface-400 transition-colors hover:bg-surface-100 hover:text-surface-600 dark:hover:bg-surface-800"
                        title={t('notify:page.markRead')} aria-label={t('notify:page.markRead')}
                      >
                        <CheckCheck className="h-4 w-4" />
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => remove.mutate(item.id)}
                      className="rounded-lg p-2 text-surface-400 transition-colors hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-900/20"
                      title={t('notify:page.delete')} aria-label={t('notify:page.delete')}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
          <Pagination
            page={page} totalPages={totalPages} onChange={setPage}
            prevLabel={t('search:favorites.prevPage')} nextLabel={t('search:favorites.nextPage')}
            className="pt-3"
          />
        </Card>
      )}

      <NotificationDetailModal
        item={detailItem}
        onClose={() => setDetailItem(null)}
        onNavigate={(path) => {
          setDetailItem(null);
          navigate(path);
        }}
      />
    </div>
  );
};

/** VAPID 公钥是 base64url，PushManager 只接受 Uint8Array */
function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const normalized = (base64 + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(normalized);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/** Service Worker 未激活时 ready 会一直挂起，超时后按未订阅处理而不是卡在检查中 */
function waitForServiceWorker(): Promise<ServiceWorkerRegistration> {
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error('service worker timeout')), 10_000);
    }),
  ]);
}

/** 比较两份 applicationServerKey，用于识别 VAPID 密钥变更后的旧订阅 */
function sameApplicationServerKey(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

/** 浏览器推送订阅卡片：只管「这台设备」的 PushManager 订阅，类型开关在下方的渠道表里 */
const PushSettings: React.FC<{ config: { enabled: boolean; publicKey?: string } }> = ({ config }) => {
  const { t } = useTranslation(['notify']);
  const toast = useToast();
  const { subscribePush, unsubscribePush } = useNotificationPreferenceActions();
  const [permission, setPermission] = useState<PushPermissionState>('default');
  const [subscribed, setSubscribed] = useState(false);
  const [checking, setChecking] = useState(true);
  const [errorKey, setErrorKey] = useState<PushErrorKey | null>(null);

  const readPermission = useCallback((): PushPermissionState => {
    if (
      typeof window === 'undefined' ||
      !('Notification' in window) ||
      !('serviceWorker' in navigator) ||
      !('PushManager' in window)
    ) {
      return 'unsupported';
    }
    return Notification.permission;
  }, []);

  // 权限与订阅是两个独立状态，每次读取都同时刷新，避免授权后仍停留在旧值
  const refresh = useCallback(async () => {
    const nextPermission = readPermission();
    setPermission(nextPermission);
    if (nextPermission === 'unsupported' || nextPermission === 'denied') {
      setSubscribed(false);
      setChecking(false);
      return;
    }
    try {
      const registration = await waitForServiceWorker();
      const subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        setSubscribed(false);
        return;
      }
      // 本机有订阅不代表服务端已保存：第二台电脑保存失败时，本地仍会留下订阅，
      // 只查 PushManager 会显示假的「已开启」，所以以服务端登记状态为准。
      try {
        setSubscribed(await notificationApi.pushStatus(subscription.endpoint));
      } catch {
        // 网络异常时保留本机判断，避免把已开启误判成未开启
        setSubscribed(true);
      }
    } catch {
      setSubscribed(false);
    } finally {
      setChecking(false);
    }
  }, [readPermission]);

  useEffect(() => {
    if (!config.enabled) return;
    void refresh();
    // 用户在浏览器设置里改完权限再切回来时重新读取，无需刷新页面
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [config.enabled, refresh]);

  if (!config.enabled) return null;

  const ui = resolvePushUi(permission, subscribed);

  const enable = async () => {
    setErrorKey(null);
    if (!config.publicKey) {
      setErrorKey('pushConfigInvalid');
      return;
    }
    try {
      let nextPermission: NotificationPermission = Notification.permission;
      if (nextPermission !== 'granted') {
        nextPermission = await Notification.requestPermission();
      }
      if (nextPermission !== 'granted') {
        setPermission(nextPermission);
        setErrorKey('pushPermissionDenied');
        toast.error(t('notify:prefs.pushDenied'));
        return;
      }
      const registration = await waitForServiceWorker();
      const expectedKey = urlBase64ToUint8Array(config.publicKey);
      // VAPID 公钥必须是 65 字节未压缩 P-256 点；密钥误填成私钥时浏览器会直接拒绝
      if (expectedKey.length !== 65 || expectedKey[0] !== 4) {
        setErrorKey('pushConfigInvalid');
        return;
      }
      let subscription = await registration.pushManager.getSubscription();

      // 浏览器里可能残留上一套 VAPID 密钥的订阅：直接复用会导致保存后仍收不到通知，
      // 必须先退掉再按当前公钥重新订阅。
      if (subscription) {
        const currentKey = subscription.options.applicationServerKey;
        if (!currentKey || !sameApplicationServerKey(new Uint8Array(currentKey), expectedKey)) {
          await subscription.unsubscribe();
          subscription = null;
        }
      }

      let created = false;
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: expectedKey as BufferSource,
        });
        created = true;
      }

      const json = subscription.toJSON();
      if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) throw new Error('invalid subscription');

      // 进入服务端保存阶段后，失败提示由 mutation 统一处理（含设备上限）
      let posted = false;
      try {
        posted = true;
        await subscribePush.mutateAsync({
          endpoint: json.endpoint,
          keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
        });
        setPermission('granted');
        setSubscribed(true);
        setErrorKey(null);
      } catch (err) {
        // 服务端没有保存成功时，本地订阅也必须退掉，避免界面显示「已开启」但收不到
        if (created) await subscription.unsubscribe().catch(() => undefined);
        void refresh();
        setErrorKey('pushEnableFailed');
        if (!posted) throw err;
      }
    } catch (err) {
      // 订阅失败时重新读取真实状态，避免界面停在乐观值
      console.error('[push] subscribe failed', err);
      void refresh();
      setErrorKey(classifyPushError(err));
    }
  };

  const disable = async () => {
    try {
      const registration = await waitForServiceWorker();
      const subscription = await registration.pushManager.getSubscription();
      const endpoint = subscription?.endpoint;
      if (!endpoint) {
        setSubscribed(false);
        return;
      }
      // 只注销当前设备；其他电脑的订阅仍在
      await unsubscribePush.mutateAsync(endpoint);
      await subscription.unsubscribe().catch(() => undefined);
      setSubscribed(false);
      setErrorKey(null);
    } catch {
      void refresh();
      toast.error(t('notify:prefs.pushDisableFailed'));
    }
  };

  return (
    <Card className="p-5 border-surface-200/50 dark:border-surface-700/50 shadow-lg">
      <div className="flex items-start gap-3">
        <BellRing className="mt-0.5 h-5 w-5 shrink-0 text-surface-400" />
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-semibold text-surface-900 dark:text-surface-100">{t('notify:prefs.pushTitle')}</h3>
          <p className="mt-1 text-sm text-surface-600 dark:text-surface-300">{t('notify:prefs.pushDesc')}</p>
          {ui.showToggle ? (
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <Button
                size="sm"
                variant={ui.toggleAction === 'disable' ? 'outline' : 'primary'}
                isLoading={checking || subscribePush.isPending || unsubscribePush.isPending}
                onClick={() => void (ui.toggleAction === 'disable' ? disable() : enable())}
              >
                {ui.toggleAction === 'disable' ? t('notify:prefs.pushDisable') : t('notify:prefs.pushEnable')}
              </Button>
              <span className="text-xs text-surface-500">{t(`notify:prefs.${ui.messageKey}`)}</span>
            </div>
          ) : (
            <p className="mt-3 text-sm text-amber-600 dark:text-amber-400">{t(`notify:prefs.${ui.messageKey}`)}</p>
          )}
          {errorKey ? (
            <p role="alert" className="mt-2 text-xs text-red-600 dark:text-red-400">
              {t(`notify:prefs.${errorKey}`)}
            </p>
          ) : null}
          <p className="mt-2 text-xs text-surface-500">{t('notify:prefs.pushHint')}</p>
          <p className="mt-1 text-xs text-surface-500">{t('notify:prefs.pushTypesHint')}</p>
        </div>
      </div>
    </Card>
  );
};

const Preferences: React.FC = () => {
  const { t } = useTranslation(['notify']);
  const toast = useToast();
  const { data, isLoading } = useNotificationPreferences();
  const { setPreference, setSettings, sendTestEmail, sendVerifyCode, verifyEmail } = useNotificationPreferenceActions();
  const [verifyOpen, setVerifyOpen] = useState(false);
  const [verifyCode, setVerifyCode] = useState('');
  const [verifyMaskedEmail, setVerifyMaskedEmail] = useState('');

  if (isLoading || !data) {
    return <div className="flex items-center justify-center py-16"><Loading size="lg" /></div>;
  }

  const { email, settings } = data;
  const pushEnabled = data.push.enabled;
  const gridCols = pushEnabled ? 'sm:grid-cols-[1fr_auto_auto_auto]' : 'sm:grid-cols-[1fr_auto_auto]';
  const prefOf = (type: string) => data.preferences.find((p) => p.type === type);
  const anyEmailOn = PREF_TYPES.some((type) => !PREF_EMAIL_MANAGED_ELSEWHERE.has(type) && prefOf(type)?.email);

  const handleSendVerifyCode = async () => {
    const response = await sendVerifyCode.mutateAsync().catch(() => null);
    if (response?.success) {
      setVerifyMaskedEmail(response.data?.maskedEmail ?? '');
      setVerifyOpen(true);
    }
  };

  const handleVerifyEmail = () => {
    if (verifyCode.length !== 6) {
      toast.error(t('notify:prefs.verifyCodePlaceholder'));
      return;
    }
    verifyEmail.mutate(verifyCode, {
      onSuccess: () => {
        setVerifyOpen(false);
        setVerifyCode('');
      },
    });
  };

  return (
    <div className="space-y-4">
      <Card className="p-5 border-surface-200/50 dark:border-surface-700/50 shadow-lg">
        <div className="flex items-start gap-3">
          <Mail className="mt-0.5 h-5 w-5 shrink-0 text-surface-400" />
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-semibold text-surface-900 dark:text-surface-100">{t('notify:prefs.emailAddress')}</h3>
            <p className="mt-1 text-sm text-surface-600 dark:text-surface-300">
              {email.address || t('notify:prefs.noEmail')}
              <span className={clsx('ml-2 rounded px-1.5 py-0.5 text-xs font-medium', email.verified
                ? 'bg-green-50 text-green-600 dark:bg-green-900/30 dark:text-green-400'
                : 'bg-amber-50 text-amber-600 dark:bg-amber-900/30 dark:text-amber-400')}
              >
                {email.verified ? t('notify:prefs.verified') : t('notify:prefs.unverified')}
              </span>
            </p>
            {!email.verified ? (
              <div className="mt-3 space-y-3">
                <p className="text-sm text-amber-600 dark:text-amber-400">{t('notify:prefs.verifyHint')}</p>
                {!verifyOpen ? (
                  <Button
                    size="sm" variant="outline"
                    isLoading={sendVerifyCode.isPending}
                    onClick={handleSendVerifyCode}
                  >
                    {t('notify:prefs.verifyEmail')}
                  </Button>
                ) : (
                  <div className="max-w-sm space-y-2">
                    <p className="text-xs text-surface-500">
                      {t('notify:prefs.verifyCodeSentTo', { email: verifyMaskedEmail })}
                    </p>
                    <div className="flex items-start gap-2">
                      <Input
                        value={verifyCode}
                        onChange={(e) => setVerifyCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                        placeholder={t('notify:prefs.verifyCodePlaceholder')}
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        className="flex-1"
                      />
                      <Button
                        size="sm"
                        isLoading={verifyEmail.isPending}
                        disabled={verifyCode.length !== 6}
                        onClick={handleVerifyEmail}
                      >
                        {t('notify:prefs.verifySubmit')}
                      </Button>
                    </div>
                    <div className="flex items-center gap-3 text-xs">
                      <button
                        type="button"
                        className="text-primary-600 hover:underline disabled:cursor-not-allowed disabled:opacity-50"
                        disabled={sendVerifyCode.isPending}
                        onClick={handleSendVerifyCode}
                      >
                        {t('notify:prefs.verifyResend')}
                      </button>
                      <button
                        type="button"
                        className="text-surface-500 hover:underline"
                        onClick={() => { setVerifyOpen(false); setVerifyCode(''); }}
                      >
                        {t('notify:prefs.verifyCancel')}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : null}
          </div>
        </div>
      </Card>

      <PushSettings config={data.push} />

      <Card className="p-5 border-surface-200/50 dark:border-surface-700/50 shadow-lg">
        <h3 className="text-base font-semibold text-surface-900 dark:text-surface-100">{t('notify:prefs.channels')}</h3>
        <div className={`mt-1 hidden ${gridCols} gap-x-8 text-xs text-surface-500`}>
          <span />
          <span className="w-11 text-center">{t('notify:prefs.inApp')}</span>
          <span className="w-11 text-center">{t('notify:prefs.email')}</span>
          {pushEnabled ? <span className="w-11 text-center">{t('notify:prefs.push')}</span> : null}
        </div>
        <div className="mt-2 space-y-4">
          {PREF_GROUPS.map((group) => (
            <div key={group.id}>
              <p className="pb-1 pt-2 text-xs font-semibold uppercase tracking-wide text-surface-500">
                {t(`notify:prefs.groups.${group.id}`)}
              </p>
              <ul className="divide-y divide-surface-100 dark:divide-surface-800">
                {group.types.map((type) => {
                  const pref = prefOf(type);
                  const meta = PREF_KEYS[type];
                  const label = meta ? t(`notify:prefs.${meta.label}`) : type;
                  const desc = meta ? t(`notify:prefs.${meta.desc}`) : '';
                  return (
                    <li key={type} className={`grid grid-cols-1 ${gridCols} items-center gap-x-8 gap-y-3 py-4`}>
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-surface-900 dark:text-surface-100">{label}</p>
                        {desc ? <p className="mt-0.5 text-xs text-surface-500">{desc}</p> : null}
                      </div>
                      <div className="flex items-center justify-between sm:justify-center gap-3">
                        <span className="text-xs text-surface-500 sm:hidden">{t('notify:prefs.inApp')}</span>
                        <Switch
                          aria-label={`${label} · ${t('notify:prefs.inApp')}`}
                          checked={pref?.inApp ?? true}
                          disabled={setPreference.isPending}
                          onChange={(value) => setPreference.mutate({ type, inApp: value })}
                        />
                      </div>
                      <div className="flex items-center justify-between sm:justify-center gap-3">
                        <span className="text-xs text-surface-500 sm:hidden">{t('notify:prefs.email')}</span>
                        <Switch
                          aria-label={`${label} · ${t('notify:prefs.email')}`}
                          checked={PREF_EMAIL_MANAGED_ELSEWHERE.has(type) ? false : (pref?.email ?? false)}
                          disabled={!email.verified || setPreference.isPending || PREF_EMAIL_MANAGED_ELSEWHERE.has(type)}
                          onChange={(value) => setPreference.mutate({ type, email: value })}
                        />
                      </div>
                      {pushEnabled ? (
                        <div className="flex items-center justify-between sm:justify-center gap-3">
                          <span className="text-xs text-surface-500 sm:hidden">{t('notify:prefs.push')}</span>
                          <Switch
                            aria-label={`${label} · ${t('notify:prefs.push')}`}
                            checked={pref?.push ?? false}
                            disabled={setPreference.isPending}
                            onChange={(value) => setPreference.mutate({ type, push: value })}
                          />
                        </div>
                      ) : null}
                      {PREF_EMAIL_MANAGED_ELSEWHERE.has(type) ? (
                        <p className={`text-xs text-surface-400 ${pushEnabled ? 'sm:col-span-4' : 'sm:col-span-3'}`}>
                          {t('notify:prefs.emailManagedElsewhere')}
                        </p>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
        <p className="mt-2 text-xs text-surface-500">{t('notify:prefs.muteHint')}</p>
      </Card>

      <Card className="p-5 border-surface-200/50 dark:border-surface-700/50 shadow-lg">
        <div className="flex items-start gap-3">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-surface-400" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-4">
              <div>
                <h3 className="text-base font-semibold text-surface-900 dark:text-surface-100">{t('notify:prefs.hideDetails')}</h3>
                <p className="mt-0.5 text-xs text-surface-500">{t('notify:prefs.hideDetailsDesc')}</p>
              </div>
              <Switch
                aria-label={t('notify:prefs.hideDetails')}
                checked={settings.emailHideDetails}
                disabled={setSettings.isPending}
                onChange={(value) => setSettings.mutate({ emailHideDetails: value })}
              />
            </div>
            <p className="mt-3 text-xs text-surface-500">{t('notify:prefs.digestHint')}</p>
            <div className="mt-4">
              <Button
                variant="outline" size="sm" leftIcon={<Send className="w-4 h-4" />}
                disabled={!email.verified || !anyEmailOn}
                isLoading={sendTestEmail.isPending}
                onClick={() => sendTestEmail.mutate()}
              >
                {t('notify:prefs.testEmail')}
              </Button>
              {email.verified && !anyEmailOn ? (
                <span className="ml-3 text-xs text-surface-500">{t('notify:prefs.testNeedsEmailOn')}</span>
              ) : null}
            </div>
          </div>
        </div>
      </Card>

      <Card className="p-5 border-surface-200/50 dark:border-surface-700/50 shadow-lg">
        <div className="flex items-start gap-3">
          <Moon className="mt-0.5 h-5 w-5 shrink-0 text-surface-400" />
          <div className="min-w-0 flex-1 space-y-4">
            <div>
              <h3 className="text-base font-semibold text-surface-900 dark:text-surface-100">{t('notify:prefs.digestFrequency')}</h3>
              <p className="mt-0.5 text-xs text-surface-500">{t('notify:prefs.digestFrequencyDesc')}</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {(['instant', 'daily', 'weekly'] as const).map((frequency) => {
                  const active = settings.digestFrequency === frequency;
                  return (
                    <button
                      key={frequency}
                      type="button"
                      disabled={setSettings.isPending}
                      onClick={() => setSettings.mutate({ digestFrequency: frequency })}
                      aria-pressed={active}
                      className={clsx(
                        'h-7 rounded-lg px-2.5 text-xs font-medium transition-colors disabled:opacity-60',
                        active
                          ? 'bg-primary-500 text-white'
                          : 'bg-surface-100 text-surface-600 hover:bg-surface-200 dark:bg-surface-800/60 dark:text-surface-300 dark:hover:bg-surface-700'
                      )}
                    >
                      {t(`notify:prefs.freq_${frequency}`)}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="border-t border-surface-100 pt-4 dark:border-surface-800/70">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <h3 className="text-base font-semibold text-surface-900 dark:text-surface-100">{t('notify:prefs.quietHours')}</h3>
                  <p className="mt-0.5 text-xs text-surface-500">{t('notify:prefs.quietHoursDesc')}</p>
                </div>
                <Switch
                  aria-label={t('notify:prefs.quietHours')}
                  checked={settings.quietHoursStart != null && settings.quietHoursEnd != null && settings.quietHoursStart !== settings.quietHoursEnd}
                  disabled={setSettings.isPending}
                  onChange={(value) => setSettings.mutate({
                    quietHoursStart: value ? 22 : null,
                    quietHoursEnd: value ? 8 : null,
                    // 浏览器本地时区偏移（东八区为 480），服务端据此换算静默时段
                    utcOffsetMinutes: -new Date().getTimezoneOffset(),
                  })}
                />
              </div>
              {settings.quietHoursStart != null && settings.quietHoursEnd != null ? (
                <div className="mt-3 flex items-center gap-2 text-xs text-surface-600 dark:text-surface-300">
                  <select
                    aria-label={t('notify:prefs.quietHoursStart')}
                    value={settings.quietHoursStart}
                    disabled={setSettings.isPending}
                    onChange={(event) => setSettings.mutate({
                      quietHoursStart: Number(event.target.value),
                      quietHoursEnd: settings.quietHoursEnd,
                      utcOffsetMinutes: -new Date().getTimezoneOffset(),
                    })}
                    className="h-8 rounded-lg border border-surface-200 bg-white px-2 dark:border-surface-700 dark:bg-surface-900"
                  >
                    {Array.from({ length: 24 }, (_, hour) => (
                      <option key={hour} value={hour}>{`${hour}:00`}</option>
                    ))}
                  </select>
                  <span>{t('notify:prefs.quietHoursTo')}</span>
                  <select
                    aria-label={t('notify:prefs.quietHoursEnd')}
                    value={settings.quietHoursEnd}
                    disabled={setSettings.isPending}
                    onChange={(event) => setSettings.mutate({
                      quietHoursStart: settings.quietHoursStart,
                      quietHoursEnd: Number(event.target.value),
                      utcOffsetMinutes: -new Date().getTimezoneOffset(),
                    })}
                    className="h-8 rounded-lg border border-surface-200 bg-white px-2 dark:border-surface-700 dark:bg-surface-900"
                  >
                    {Array.from({ length: 24 }, (_, hour) => (
                      <option key={hour} value={hour}>{`${hour}:00`}</option>
                    ))}
                  </select>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </Card>
    </div>
  );
};

/** 控制台 · 通知：完整收件箱 + 通知设置（站内/邮件、隐私） */
export const NotificationsManager: React.FC = () => {
  const { t } = useTranslation(['notify']);
  const [tab, setTab] = useState<'inbox' | 'prefs'>('inbox');

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-primary-500 to-amber-500 flex items-center justify-center shadow-lg shadow-primary-500/25">
          <Bell className="w-6 h-6 text-white" />
        </div>
        <div>
          <h2 className="text-2xl font-bold text-surface-900 dark:text-surface-100">{t('notify:title')}</h2>
          <p className="text-surface-500 dark:text-surface-400">{t('notify:page.subtitle')}</p>
        </div>
      </div>

      <Tabs
        tabs={[
          { id: 'inbox', label: t('notify:page.tabInbox') },
          { id: 'prefs', label: t('notify:page.tabPrefs') },
        ]}
        activeTab={tab}
        onChange={(id) => setTab(id as 'inbox' | 'prefs')}
      />

      {tab === 'inbox' ? <Inbox /> : <Preferences />}
    </div>
  );
};
