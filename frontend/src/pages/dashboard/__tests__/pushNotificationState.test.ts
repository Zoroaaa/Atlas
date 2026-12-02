import { describe, expect, it } from 'vitest';
import { classifyPushError, resolvePushUi } from '../pushNotificationState';

describe('resolvePushUi 推送状态展示', () => {
  it('未授权且无订阅：显示未开启，可开启', () => {
    expect(resolvePushUi('default', false)).toMatchObject({
      state: 'ready',
      messageKey: 'pushOff',
      showToggle: true,
      toggleAction: 'enable',
    });
  });

  it('已授权且已订阅：显示已开启，可关闭', () => {
    expect(resolvePushUi('granted', true)).toMatchObject({
      state: 'subscribed',
      messageKey: 'pushOn',
      showToggle: true,
      toggleAction: 'disable',
    });
  });

  it('已授权但本设备未订阅：单独提示，仍可开启', () => {
    expect(resolvePushUi('granted', false)).toMatchObject({
      state: 'ready',
      messageKey: 'pushGrantedUnsubscribed',
      showToggle: true,
      toggleAction: 'enable',
    });
  });

  it('权限被拒：显示拒绝说明且不展示开关', () => {
    expect(resolvePushUi('denied', false)).toMatchObject({
      state: 'blocked',
      messageKey: 'pushDenied',
      showToggle: false,
      toggleAction: null,
    });
  });

  it('FCM 不可达的 AbortError 归类为推送服务不可用', () => {
    expect(classifyPushError(new DOMException('Registration failed - push service error', 'AbortError')))
      .toBe('pushServiceUnavailable');
  });

  it('权限拒绝与 VAPID 密钥无效分别归类', () => {
    expect(classifyPushError(new DOMException('denied', 'NotAllowedError'))).toBe('pushPermissionDenied');
    expect(classifyPushError(new DOMException('bad key', 'InvalidAccessError'))).toBe('pushConfigInvalid');
  });

  it('未知错误保持通用提示', () => {
    expect(classifyPushError(new Error('boom'))).toBe('pushEnableFailed');
  });

  it('浏览器不支持：显示不支持', () => {
    expect(resolvePushUi('unsupported', false)).toMatchObject({
      state: 'unsupported',
      messageKey: 'pushUnsupported',
      showToggle: false,
      toggleAction: null,
    });
  });
});
