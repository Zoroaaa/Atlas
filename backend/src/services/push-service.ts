/**
 * Web Push 发送服务：VAPID 签名 + RFC8291 aes128gcm 载荷加密。
 *
 * 约束：
 * - VAPID 公私钥都是 base64url 原始值（公钥为 65 字节未压缩 P-256 点，私钥为 32 字节），
 *   不是 PEM/PKCS8；未同时配置时不启用推送，前端自动隐藏入口。
 * - 推送失败按状态码处理：410/404 删除订阅，401/403 只记日志（多半是密钥配置错误），
 *   其余累计 fail_count，下次成功自动清零。
 * - 单次调用最多 5 个并发，避免一次 fan-out 打满子请求配额。
 */
import { SignJWT } from 'jose';
import type { Env } from '@/types';
import {
  deletePushSubscriptionByEndpoint,
  listFollowPushTargets,
  markPushSubscriptionFailure,
  markPushSubscriptionSuccess,
  type PushSubscriptionRow,
} from '@/repositories/push-repository';

export interface PushMessage {
  title: string;
  body?: string;
  /** 点击通知后的站内路径 */
  url: string;
  /** 相同 tag 的通知会覆盖而不是叠加，用 dedupKey 保证幂等 */
  tag?: string;
}

const VAPID_EXPIRY_SECONDS = 12 * 60 * 60;
const PUSH_TTL_SECONDS = 24 * 60 * 60;
const MAX_CONCURRENCY = 5;

/** 是否同时配置了 VAPID 公钥与私钥 */
export function isPushConfigured(env: Env): boolean {
  return Boolean(env.VAPID_PUBLIC_KEY?.trim() && env.VAPID_PRIVATE_KEY?.trim());
}

/** 下发给前端的推送配置；未配置时 enabled=false 且不暴露任何密钥 */
export function getPushPublicConfig(env: Env): { enabled: boolean; publicKey?: string } {
  if (!isPushConfigured(env)) return { enabled: false };
  // Secret 末尾可能带换行，浏览器对 applicationServerKey 的 Base64URL 解析不接受空白
  return { enabled: true, publicKey: env.VAPID_PUBLIC_KEY!.trim() };
}

// ── 编码工具 ─────────────────────────────────────────────

function base64UrlToBytes(value: string): Uint8Array {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const result = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

// ── VAPID 签名 ───────────────────────────────────────────

/**
 * 用原始 VAPID 私钥构造 ES256 签名密钥。
 * 私钥本身不含公钥坐标，坐标从 VAPID_PUBLIC_KEY（未压缩点）里取。
 */
async function importVapidPrivateKey(env: Env): Promise<CryptoKey> {
  const publicBytes = base64UrlToBytes(env.VAPID_PUBLIC_KEY!);
  const privateBytes = base64UrlToBytes(env.VAPID_PRIVATE_KEY!);
  if (publicBytes.length !== 65 || privateBytes.length !== 32) {
    throw new Error('VAPID 密钥格式无效：公钥需 65 字节、私钥需 32 字节');
  }
  const jwk: JsonWebKey = {
    kty: 'EC',
    crv: 'P-256',
    d: bytesToBase64Url(privateBytes),
    x: bytesToBase64Url(publicBytes.slice(1, 33)),
    y: bytesToBase64Url(publicBytes.slice(33, 65)),
  };
  return crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
}

async function buildVapidHeaders(env: Env, endpoint: string): Promise<Record<string, string>> {
  const audience = new URL(endpoint).origin;
  const subject = env.VAPID_SUBJECT || 'https://atlas.wort.uk';
  const key = await importVapidPrivateKey(env);
  const jwt = await new SignJWT({})
    .setProtectedHeader({ alg: 'ES256', typ: 'JWT' })
    .setAudience(audience)
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime(`${VAPID_EXPIRY_SECONDS}s`)
    .sign(key);

  return {
    Authorization: `vapid t=${jwt},k=${env.VAPID_PUBLIC_KEY}`,
    'Content-Encoding': 'aes128gcm',
    'Content-Type': 'application/octet-stream',
    TTL: String(PUSH_TTL_SECONDS),
  };
}

// ── RFC8291 载荷加密 ─────────────────────────────────────

async function encryptPayload(subscription: PushSubscriptionRow, payload: Uint8Array): Promise<Uint8Array> {
  const uaPublic = base64UrlToBytes(subscription.p256dh);
  const authSecret = base64UrlToBytes(subscription.auth);

  const asKeys = (await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  )) as CryptoKeyPair;
  const asPublic = new Uint8Array((await crypto.subtle.exportKey('raw', asKeys.publicKey)) as ArrayBuffer);
  const uaKey = await crypto.subtle.importKey(
    'raw',
    uaPublic,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  const ecdhSecret = new Uint8Array(
    // Workers 的 CryptoKey 类型把 ECDH 公钥参数命名为 $public（与 DOM 类型不同）
    await crypto.subtle.deriveBits({ name: 'ECDH', $public: uaKey }, asKeys.privateKey, 256)
  );

  // RFC8291：ikm = HKDF(auth_secret, ecdh_secret, "WebPush: info" || 0x00 || ua_public || as_public)
  const authInfo = concatBytes(
    new TextEncoder().encode('WebPush: info\x00'),
    uaPublic,
    asPublic
  );
  const ecdhKey = await crypto.subtle.importKey('raw', ecdhSecret, 'HKDF', false, ['deriveBits']);
  const ikm = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'HKDF', hash: 'SHA-256', salt: authSecret, info: authInfo },
      ecdhKey,
      256
    )
  );

  // RFC8188：用随机 salt 再派生内容密钥与 nonce
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const ikmKey = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  const cek = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt,
        info: new TextEncoder().encode('Content-Encoding: aes128gcm\x00'),
      },
      ikmKey,
      128
    )
  );
  const nonce = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt,
        info: new TextEncoder().encode('Content-Encoding: nonce\x00'),
      },
      ikmKey,
      96
    )
  );

  const aesKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  // 0x02 是最后一条记录的 padding 分隔符
  const plaintext = concatBytes(payload, new Uint8Array([0x02]));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, plaintext)
  );

  const recordSize = new Uint8Array(4);
  new DataView(recordSize.buffer).setUint32(0, 4096, false);
  const idLength = new Uint8Array([asPublic.length]);

  return concatBytes(salt, recordSize, idLength, asPublic, ciphertext);
}

// ── 发送 ────────────────────────────────────────────────

async function sendToSubscription(
  env: Env,
  subscription: PushSubscriptionRow,
  message: PushMessage
): Promise<void> {
  const payload = new TextEncoder().encode(
    JSON.stringify({
      title: message.title,
      body: message.body ?? '',
      url: message.url,
      tag: message.tag,
    })
  );

  try {
    const body = await encryptPayload(subscription, payload);
    const headers = await buildVapidHeaders(env, subscription.endpoint);
    const response = await fetch(subscription.endpoint, { method: 'POST', headers, body });

    if (response.ok) {
      await markPushSubscriptionSuccess(env.DB, subscription.endpoint, Date.now());
      return;
    }
    if (response.status === 404 || response.status === 410) {
      // 设备已退订或端点永久失效：删除，避免后续每轮都重试
      await deletePushSubscriptionByEndpoint(env.DB, subscription.endpoint);
      return;
    }
    if (response.status === 401 || response.status === 403) {
      console.error(`[push] VAPID 鉴权失败 status=${response.status} endpoint=${subscription.endpoint}`);
      return;
    }
    await markPushSubscriptionFailure(env.DB, subscription.endpoint);
    console.error(`[push] 发送失败 status=${response.status} endpoint=${subscription.endpoint}`);
  } catch (err) {
    // 网络/加密异常多为临时问题；记录后累计失败，不阻塞业务
    await markPushSubscriptionFailure(env.DB, subscription.endpoint).catch(() => undefined);
    console.error(`[push] 发送异常 endpoint=${subscription.endpoint}:`, err);
  }
}

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  let index = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const current = items[index++];
      await worker(current);
    }
  });
  await Promise.all(runners);
}

/**
 * 向某用户的所有设备推送一条消息。
 * 调用方负责判断类型开关（emitNotification 读推送偏好）；这里只负责发送与清理失效端点。
 */
export async function sendPushToUser(
  db: D1Database,
  env: Env,
  userId: string,
  message: PushMessage
): Promise<void> {
  if (!isPushConfigured(env)) return;

  const rows = await db
    .prepare('SELECT * FROM push_subscriptions WHERE user_id = ? ORDER BY created_at ASC')
    .bind(userId)
    .all<PushSubscriptionRow>();
  const subscriptions = rows.results || [];
  if (subscriptions.length === 0) return;

  await runWithConcurrency(subscriptions, MAX_CONCURRENCY, (sub) => sendToSubscription(env, sub, message));
}

/**
 * 关注新作批量推送：一次查询所有关注者的订阅，最多 20 条、5 并发。
 * 与站内/邮件写入相互独立，推送失败不影响通知落库。
 */
export async function sendPushToFollowUsers(
  db: D1Database,
  env: Env,
  watchKey: string,
  type: string,
  message: PushMessage
): Promise<void> {
  if (!isPushConfigured(env)) return;
  const targets = await listFollowPushTargets(db, watchKey, type, 20);
  if (targets.length === 0) return;
  await runWithConcurrency(targets, MAX_CONCURRENCY, (sub) => sendToSubscription(env, sub, message));
}
