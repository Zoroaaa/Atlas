/**
 * 浏览器推送卡片的状态推导：把权限与订阅两个来源合成单一展示状态。
 *
 * 权限已授予但本设备没有订阅（订阅失败、被浏览器清理等）必须单独提示，
 * 不能简单显示「未开启」，否则用户会以为授权没有生效。
 */
export type PushPermissionState = 'granted' | 'denied' | 'default' | 'unsupported';
export type PushUiState = 'unsupported' | 'blocked' | 'subscribed' | 'ready';

export interface PushUiModel {
  state: PushUiState;
  /** 状态文案的 i18n key（notify:prefs 命名空间） */
  messageKey: 'pushUnsupported' | 'pushDenied' | 'pushOn' | 'pushGrantedUnsubscribed' | 'pushOff';
  /** 是否展示开启 / 关闭按钮 */
  showToggle: boolean;
  toggleAction: 'enable' | 'disable' | null;
}

export type PushErrorKey =
  | 'pushPermissionDenied'
  | 'pushConfigInvalid'
  | 'pushServiceUnavailable'
  | 'pushEnableFailed';

/**
 * 归类 PushManager.subscribe 的失败原因。
 *
 * Chrome/Edge 的 Web Push 依赖 Google FCM；网络无法访问 FCM 时 subscribe 会以
 * AbortError 失败，此时服务端不会收到任何请求，必须提示网络原因而不是让用户反复重试。
 */
export function classifyPushError(error: unknown): PushErrorKey {
  const err = error as { name?: string; message?: string } | null;
  if (err?.name === 'NotAllowedError') return 'pushPermissionDenied';
  if (err?.name === 'InvalidAccessError' || err?.name === 'NotSupportedError' || err?.name === 'TypeError') {
    return 'pushConfigInvalid';
  }
  if (
    err?.name === 'AbortError' ||
    /push service|registration failed|network|fetch/i.test(err?.message ?? '')
  ) {
    return 'pushServiceUnavailable';
  }
  return 'pushEnableFailed';
}

/** 根据浏览器权限与当前设备订阅推导卡片展示状态 */
export function resolvePushUi(permission: PushPermissionState, subscribed: boolean): PushUiModel {
  if (permission === 'unsupported') {
    return { state: 'unsupported', messageKey: 'pushUnsupported', showToggle: false, toggleAction: null };
  }
  if (permission === 'denied') {
    return { state: 'blocked', messageKey: 'pushDenied', showToggle: false, toggleAction: null };
  }
  if (subscribed) {
    return { state: 'subscribed', messageKey: 'pushOn', showToggle: true, toggleAction: 'disable' };
  }
  return {
    state: 'ready',
    messageKey: permission === 'granted' ? 'pushGrantedUnsubscribed' : 'pushOff',
    showToggle: true,
    toggleAction: 'enable',
  };
}
