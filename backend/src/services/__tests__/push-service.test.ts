/**
 * Web Push 配置开关回归：只有公私钥同时存在才启用，且未启用时不向前端暴露任何密钥。
 */
import { describe, it, expect } from 'vitest';
import { getPushPublicConfig, isPushConfigured } from '../push-service';
import type { Env } from '@/types';

function createEnv(extra: Partial<Env> = {}): Env {
  return { DB: {} as D1Database, JWT_SECRET: 'secret', ...extra };
}

describe('push config', () => {
  it('两个密钥都没有时未启用', () => {
    const env = createEnv();
    expect(isPushConfigured(env)).toBe(false);
    expect(getPushPublicConfig(env)).toEqual({ enabled: false });
  });

  it('只有公钥时仍未启用，避免前端订阅后无法发送', () => {
    const env = createEnv({ VAPID_PUBLIC_KEY: 'public-key' });
    expect(isPushConfigured(env)).toBe(false);
    expect(getPushPublicConfig(env).enabled).toBe(false);
  });

  it('公私钥齐全时启用并返回公钥', () => {
    const env = createEnv({ VAPID_PUBLIC_KEY: 'public-key', VAPID_PRIVATE_KEY: 'private-key' });
    expect(isPushConfigured(env)).toBe(true);
    expect(getPushPublicConfig(env)).toEqual({ enabled: true, publicKey: 'public-key' });
  });
});
