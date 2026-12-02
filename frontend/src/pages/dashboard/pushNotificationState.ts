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
