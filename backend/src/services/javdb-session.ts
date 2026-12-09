/**
 * JavDB 网页会话存储：cookie 加解密、一次性上传令牌与读写。
 *
 * 约束：
 *   - cookie 只以 AES-GCM 密文落库，密钥由 RANKINGS_IMPORT_SECRET 派生；
 *   - 一次性令牌只存 SHA-256 哈希，10 分钟过期且只能使用一次；
 *   - RANKINGS_IMPORT_SECRET 未配置时整条链路关闭。
 */

const SESSION_ID = 1;
const TOKEN_TTL_MS = 10 * 60 * 1000;

export interface JavdbSession {
  cookie: string;
  updatedAt: number;
  expiresAt: number | null;
}

interface SessionRow {
  cookie_enc: string;
  updated_at: number;
  expires_at: number | null;
}

function toBytes(buffer: ArrayBuffer | Uint8Array): Uint8Array {
  return buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
}

function toBase64(value: ArrayBuffer | Uint8Array): string {
  let binary = '';
  for (const byte of toBytes(value)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function toHex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** 会话加密密钥：由榜单导入密钥派生，避免再引入一个必须运维的 secret */
async function deriveKey(secret: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`atlas:javdb-cookie:${secret}`)
  );
  return crypto.subtle.importKey('raw', digest, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function encryptCookie(secret: string, cookie: string): Promise<string> {
  const key = await deriveKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(cookie)
  );
  const combined = new Uint8Array(iv.length + ciphertext.byteLength);
  combined.set(iv, 0);
  combined.set(new Uint8Array(ciphertext), iv.length);
  return toBase64(combined);
}

async function decryptCookie(secret: string, payload: string): Promise<string> {
  const key = await deriveKey(secret);
  const combined = fromBase64(payload);
  const iv = combined.slice(0, 12);
  const ciphertext = combined.slice(12);
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
  return new TextDecoder().decode(plaintext);
}

async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return toHex(digest);
}

/** 读取当前会话；未配置或解密失败时返回 null（解密失败视为需要重新登录） */
export async function loadJavdbSession(
  db: D1Database,
  secret: string
): Promise<JavdbSession | null> {
  const row = await db
    .prepare('SELECT cookie_enc, updated_at, expires_at FROM javdb_session WHERE id = ?')
    .bind(SESSION_ID)
    .first<SessionRow>();
  if (!row) return null;
  try {
    const cookie = await decryptCookie(secret, row.cookie_enc);
    return { cookie, updatedAt: row.updated_at, expiresAt: row.expires_at };
  } catch (error) {
    console.error('[javdb-session] decrypt failed:', error);
    return null;
  }
}

/** 写入会话；expiresAt 由本地助手按 cookie 实际过期时间上报 */
export async function saveJavdbSession(
  db: D1Database,
  secret: string,
  input: { cookie: string; expiresAt?: number | null }
): Promise<void> {
  const encrypted = await encryptCookie(secret, input.cookie);
  const now = Date.now();
  await db
    .prepare(
      `INSERT INTO javdb_session (id, cookie_enc, updated_at, expires_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         cookie_enc = excluded.cookie_enc,
         updated_at = excluded.updated_at,
         expires_at = excluded.expires_at`
    )
    .bind(SESSION_ID, encrypted, now, input.expiresAt ?? null)
    .run();
}

/** 清除会话；cookie 过期或账号退出时调用 */
export async function clearJavdbSession(db: D1Database): Promise<void> {
  await db.prepare('DELETE FROM javdb_session WHERE id = ?').bind(SESSION_ID).run();
}

/** 过期提醒所需的会话状态：只读过期时间与上次提醒时间，不解密 cookie */
export async function getJavdbSessionNoticeState(
  db: D1Database
): Promise<{ expiresAt: number | null; noticeSentAt: number | null } | null> {
  const row = await db
    .prepare('SELECT expires_at, notice_sent_at FROM javdb_session WHERE id = ?')
    .bind(SESSION_ID)
    .first<{ expires_at: number | null; notice_sent_at: number | null }>();
  if (!row) return null;
  return { expiresAt: row.expires_at, noticeSentAt: row.notice_sent_at };
}

/** 记录本次提醒时间，用于 8 小时重复提醒去重 */
export async function markJavdbSessionNotice(db: D1Database, at: number): Promise<void> {
  await db.prepare('UPDATE javdb_session SET notice_sent_at = ? WHERE id = ?').bind(at, SESSION_ID).run();
}

/** 生成一次性上传令牌，返回明文令牌（只在此处出现一次） */
export async function createJavdbUploadToken(
  db: D1Database
): Promise<{ token: string; expiresAt: number }> {
  const random = crypto.getRandomValues(new Uint8Array(24));
  const token = toBase64(random).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const expiresAt = Date.now() + TOKEN_TTL_MS;
  await db
    .prepare('INSERT INTO javdb_upload_token (token_hash, expires_at, used_at) VALUES (?, ?, NULL)')
    .bind(await hashToken(token), expiresAt)
    .run();
  return { token, expiresAt };
}

/** 消费一次性令牌；返回是否有效。过期、已使用或不存在都视为无效 */
export async function consumeJavdbUploadToken(db: D1Database, token: string): Promise<boolean> {
  const now = Date.now();
  const result = await db
    .prepare(
      `UPDATE javdb_upload_token SET used_at = ?
       WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?`
    )
    .bind(now, await hashToken(token), now)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}
