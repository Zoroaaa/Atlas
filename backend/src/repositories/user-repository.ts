/**
 * 用户与账号数据访问层
 *
 * 收口 users 与 user_sessions 的读写以及角色联表查询，
 * 使 auth / user / admin 路由不再直接持有 SQL。
 */
import type { User, UserSession } from '@/types';

/** 用户 + 角色信息（登录 / 鉴权场景） */
export type UserWithRole = User & {
  role_name?: string | null;
  role_display_name?: string | null;
};

const USER_WITH_ROLE_SELECT = `SELECT u.*, r.name as role_name, r.display_name as role_display_name
  FROM users u
  LEFT JOIN roles r ON u.role_id = r.id`;

/** 会话写入语句：token_hash 为 SHA-256 摘要，明文 token 不落库 */
const SESSION_INSERT = `INSERT INTO user_sessions (id, user_id, token_hash, expires_at, created_at, last_activity, ip_address, user_agent)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;

// ── users ───────────────────────────────────────────────────────────

/** 按登录标识（用户名或邮箱）查询用户（含角色） */
export async function findUserForLogin(
  db: D1Database,
  field: 'username' | 'email',
  value: string
): Promise<UserWithRole | null> {
  // 列名只能来自联合类型的两个白名单值，实际值走参数绑定，避免拼接注入
  const column = field === 'email' ? 'u.email' : 'u.username';
  return db.prepare(`${USER_WITH_ROLE_SELECT} WHERE ${column} = ?`).bind(value).first<UserWithRole>();
}

/** 按 id 查询用户（含角色） */
export async function findUserWithRoleById(db: D1Database, id: string): Promise<UserWithRole | null> {
  return db.prepare(`${USER_WITH_ROLE_SELECT} WHERE u.id = ?`).bind(id).first<UserWithRole>();
}

/** 列出启用状态的管理员邮箱，用于运维告警 */
export async function listAdminEmails(db: D1Database): Promise<string[]> {
  const rows = await db
    .prepare(
      `SELECT u.email FROM users u
       JOIN roles r ON u.role_id = r.id
       WHERE u.is_active = 1 AND r.name IN ('admin', 'super_admin') AND u.email IS NOT NULL`
    )
    .all<{ email: string }>();
  return (rows.results ?? []).map((row) => row.email).filter(Boolean);
}

// ── OAuth 账号 ──────────────────────────────────────────────────────

export type OAuthProvider = 'github' | 'google';

/** OAuth 三方 id 列名只能来自联合类型白名单，避免拼接注入 */
function oauthColumns(provider: OAuthProvider): { idColumn: string; nameColumn: string } {
  return provider === 'github'
    ? { idColumn: 'github_id', nameColumn: 'github_username' }
    : { idColumn: 'google_id', nameColumn: 'google_username' };
}

/** 按三方账号 id 查询本地用户（含角色） */
export async function findUserByOAuthId(
  db: D1Database,
  provider: OAuthProvider,
  oauthId: string
): Promise<UserWithRole | null> {
  const { idColumn } = oauthColumns(provider);
  return db
    .prepare(`${USER_WITH_ROLE_SELECT} WHERE u.${idColumn} = ?`)
    .bind(oauthId)
    .first<UserWithRole>();
}

/** 按邮箱查询用户（含角色），用于 OAuth 邮箱命中后自动绑定 */
export async function findUserWithRoleByEmail(
  db: D1Database,
  email: string
): Promise<UserWithRole | null> {
  return db.prepare(`${USER_WITH_ROLE_SELECT} WHERE u.email = ?`).bind(email).first<UserWithRole>();
}

/** 邮箱命中已有账号时补绑三方 id，下次可直接按三方 id 命中 */
export async function linkOAuthAccount(
  db: D1Database,
  provider: OAuthProvider,
  oauthId: string,
  oauthUsername: string | null,
  userId: string,
  now: number
): Promise<void> {
  const { idColumn, nameColumn } = oauthColumns(provider);
  await db
    .prepare(`UPDATE users SET ${idColumn} = ?, ${nameColumn} = ?, updated_at = ? WHERE id = ?`)
    .bind(oauthId, oauthUsername, now, userId)
    .run();
}

export interface OAuthUserInput {
  id: string;
  username: string;
  email: string;
  passwordHash: string;
  oauthId: string;
  oauthUsername: string | null;
  now: number;
}

/** 新建 OAuth 用户：邮箱视为已验证，登录信息在 code 兑换时再更新 */
export async function insertOAuthUser(
  db: D1Database,
  provider: OAuthProvider,
  input: OAuthUserInput
): Promise<void> {
  const { idColumn, nameColumn } = oauthColumns(provider);
  await db
    .prepare(
      `INSERT INTO users
        (id, username, email, password_hash, ${idColumn}, ${nameColumn},
         created_at, updated_at, settings, is_active, last_login, login_count, email_verified)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      input.id,
      input.username,
      input.email,
      input.passwordHash,
      input.oauthId,
      input.oauthUsername,
      input.now,
      input.now,
      JSON.stringify({}),
      1,
      input.now,
      1,
      1
    )
    .run();
}

/** 按 id 查询完整用户行 */
export async function findUserById(db: D1Database, id: string): Promise<User | null> {
  return db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first<User>();
}

/** 按邮箱查询启用中的用户 */
export async function findActiveUserByEmail(db: D1Database, email: string): Promise<User | null> {
  return db.prepare('SELECT * FROM users WHERE email = ? AND is_active = 1').bind(email).first<User>();
}

/** 用户基础字段子集；查询只 SELECT 三列，返回类型不能声明为完整 User */
/** 查询用户名（用于验证码邮件展示） */
export async function findUsernameById(db: D1Database, id: string): Promise<string | null> {
  const row = await db
    .prepare('SELECT username FROM users WHERE id = ?')
    .bind(id)
    .first<{ username: string }>();
  return row?.username ?? null;
}

/** 注册时被占用的字段；调用方据此把错误准确落到对应用户名/邮箱输入框 */
export type RegistrationConflict = 'username' | 'email' | null;

/**
 * 检测注册所需的用户名 / 邮箱是否已被占用。
 *
 * 约束：username 允许为 undefined —— 旧客户端发码请求只带 email，此时退化为只查邮箱。
 * 分两次查而不是 `username = ? OR email = ?`：OR 查询只能取回一行，
 * 两个字段分别被不同用户占用时无法判断到底哪个冲突。
 */
export async function findRegistrationConflict(
  db: D1Database,
  username: string | undefined,
  email: string
): Promise<RegistrationConflict> {
  if (username) {
    const byUsername = await db.prepare('SELECT id FROM users WHERE username = ?').bind(username).first();
    if (byUsername) return 'username';
  }

  const byEmail = await db.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
  return byEmail ? 'email' : null;
}

/** 邮箱是否被其他用户占用 */
export async function existsUserByEmailExcluding(
  db: D1Database,
  email: string,
  excludeUserId: string
): Promise<boolean> {
  const row = await db
    .prepare('SELECT id FROM users WHERE email = ? AND id != ?')
    .bind(email, excludeUserId)
    .first();
  return !!row;
}

/** 记录一次成功登录（更新最后登录时间并累加次数） */
export async function recordLogin(db: D1Database, userId: string, now: number): Promise<void> {
  await db
    .prepare('UPDATE users SET last_login = ?, login_count = login_count + 1, updated_at = ? WHERE id = ?')
    .bind(now, now, userId)
    .run();
}

/** 查询发邮件所需的最小用户字段（邮箱、验证状态、语言设置） */
export async function findUserEmailInfo(
  db: D1Database,
  id: string
): Promise<{ email: string | null; email_verified: number; settings: string | null } | null> {
  return db
    .prepare('SELECT email, email_verified, settings FROM users WHERE id = ?')
    .bind(id)
    .first<{ email: string | null; email_verified: number; settings: string | null }>();
}

/** 保存用户设置（JSON 字符串） */
export async function updateUserSettings(
  db: D1Database,
  userId: string,
  settings: string,
  now: number
): Promise<void> {
  await db
    .prepare('UPDATE users SET settings = ?, updated_at = ? WHERE id = ?')
    .bind(settings, now, userId)
    .run();
}

/** 更新用户密码（单独执行） */
export async function updateUserPassword(
  db: D1Database,
  userId: string,
  passwordHash: string,
  now: number
): Promise<void> {
  await db
    .prepare('UPDATE users SET password_hash = ?, last_password_change = ?, updated_at = ? WHERE id = ?')
    .bind(passwordHash, now, now, userId)
    .run();
}

/** 更新用户名；唯一性由调用方先行校验（users.username 有 UNIQUE 约束兜底）。 */
export async function updateUsername(
  db: D1Database,
  userId: string,
  username: string,
  now: number
): Promise<void> {
  await db
    .prepare('UPDATE users SET username = ?, updated_at = ? WHERE id = ?')
    .bind(username, now, userId)
    .run();
}

/** 判断用户名是否被其他账号占用 */
export async function existsUsernameExcluding(
  db: D1Database,
  username: string,
  excludeUserId: string
): Promise<boolean> {
  const row = await db
    .prepare('SELECT 1 AS hit FROM users WHERE username = ? AND id <> ? LIMIT 1')
    .bind(username, excludeUserId)
    .first();
  return !!row;
}

/** 标记邮箱为已验证 */
export async function markUserEmailVerified(
  db: D1Database,
  userId: string,
  now: number
): Promise<void> {
  await db
    .prepare('UPDATE users SET email_verified = 1, updated_at = ? WHERE id = ?')
    .bind(now, userId)
    .run();
}

/** 更新用户邮箱 */
export async function updateUserEmail(
  db: D1Database,
  userId: string,
  email: string,
  now: number
): Promise<void> {
  await db
    .prepare('UPDATE users SET email = ?, updated_at = ? WHERE id = ?')
    .bind(email, now, userId)
    .run();
}

/** 注册：原子写入用户与首个会话 */
export async function createUserWithSession(
  db: D1Database,
  params: {
    userId: string;
    username: string;
    email: string;
    passwordHash: string;
    settings: string;
    emailVerified: number;
    sessionId: string;
    tokenHash: string;
    expiresAt: number;
    now: number;
    ipAddress: string;
    userAgent: string;
  }
): Promise<void> {
  await db.batch([
    db
      .prepare(
        `INSERT INTO users (id, username, email, password_hash, created_at, updated_at, settings, is_active, login_count, email_verified)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        params.userId,
        params.username,
        params.email,
        params.passwordHash,
        params.now,
        params.now,
        params.settings,
        1,
        0,
        params.emailVerified
      ),
    db
      .prepare(SESSION_INSERT)
      .bind(
        params.sessionId,
        params.userId,
        params.tokenHash,
        params.expiresAt,
        params.now,
        params.now,
        params.ipAddress,
        params.userAgent
      ),
  ]);
}

/** 重置密码：原子更新密码并注销该用户全部会话 */
export async function resetPasswordAndRevokeSessions(
  db: D1Database,
  userId: string,
  passwordHash: string,
  now: number
): Promise<void> {
  await db.batch([
    db
      .prepare('UPDATE users SET password_hash = ?, last_password_change = ?, updated_at = ? WHERE id = ?')
      .bind(passwordHash, now, now, userId),
    db.prepare('DELETE FROM user_sessions WHERE user_id = ?').bind(userId),
  ]);
}

/** 删除账户：级联清理该用户的全部关联数据 */
export async function deleteAccountCascade(db: D1Database, userId: string): Promise<void> {
  // 逐表显式删除，不依赖 D1 是否开启 foreign_keys；审计类表（SET NULL）保留记录。
  // 顺序要求：先删「引用用户帖子」的互动数据，再删帖子本身，最后删用户自己的互动。
  await db.batch([
    db.prepare('DELETE FROM email_verifications WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM email_change_requests WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM password_reset_logs WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM user_sessions WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM user_favorite_group_items WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM user_favorite_groups WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM user_favorites WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM user_search_history WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM user_search_source_configs WHERE user_id = ?').bind(userId),

    db.prepare('DELETE FROM community_comments WHERE post_id IN (SELECT id FROM community_posts WHERE user_id = ?)').bind(userId),
    db.prepare('DELETE FROM community_likes WHERE post_id IN (SELECT id FROM community_posts WHERE user_id = ?)').bind(userId),
    db.prepare('DELETE FROM community_post_views WHERE post_id IN (SELECT id FROM community_posts WHERE user_id = ?)').bind(userId),
    db.prepare('DELETE FROM community_reports WHERE post_id IN (SELECT id FROM community_posts WHERE user_id = ?)').bind(userId),
    db.prepare('DELETE FROM community_posts WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM community_comments WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM community_likes WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM community_post_views WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM community_reports WHERE reporter_user_id = ?').bind(userId),

    db.prepare('DELETE FROM notifications WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM notification_preferences WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM notification_settings WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM user_announcement_reads WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM user_follows WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM email_queue WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM email_log WHERE user_id = ?').bind(userId),

    db.prepare('DELETE FROM users WHERE id = ?').bind(userId),
  ]);
}

// ── user_sessions ───────────────────────────────────────────────────

/** 写入一条会话（登录成功） */
export async function insertSession(
  db: D1Database,
  params: {
    sessionId: string;
    userId: string;
    tokenHash: string;
    expiresAt: number;
    now: number;
    ipAddress: string;
    userAgent: string;
  }
): Promise<void> {
  await db
    .prepare(SESSION_INSERT)
    .bind(
      params.sessionId,
      params.userId,
      params.tokenHash,
      params.expiresAt,
      params.now,
      params.now,
      params.ipAddress,
      params.userAgent
    )
    .run();
}

/** 按 token 查询未过期会话 */
export async function findActiveSessionByToken(
  db: D1Database,
  userId: string,
  tokenHash: string,
  now: number
): Promise<UserSession | null> {
  // 必须同时匹配 user_id：token_hash 只在用户内唯一，跨用户重放会被拒绝
  return db
    .prepare('SELECT * FROM user_sessions WHERE user_id = ? AND token_hash = ? AND expires_at > ?')
    .bind(userId, tokenHash, now)
    .first<UserSession>();
}

/** 按会话 id 查询未过期会话；代理顶层导航用于确认登录态仍然有效 */
export async function findActiveSessionById(
  db: D1Database,
  sessionId: string,
  now: number
): Promise<{ id: string } | null> {
  return db
    .prepare('SELECT id FROM user_sessions WHERE id = ? AND expires_at > ?')
    .bind(sessionId, now)
    .first<{ id: string }>();
}

/** 刷新会话最后活跃时间 */
export async function touchSession(db: D1Database, sessionId: string, now: number): Promise<void> {
  await db.prepare('UPDATE user_sessions SET last_activity = ? WHERE id = ?').bind(now, sessionId).run();
}

/** 轮换会话 token（刷新令牌） */
export async function rotateSessionToken(
  db: D1Database,
  sessionId: string,
  tokenHash: string,
  expiresAt: number,
  now: number
): Promise<void> {
  await db
    .prepare('UPDATE user_sessions SET token_hash = ?, expires_at = ?, last_activity = ? WHERE id = ?')
    .bind(tokenHash, expiresAt, now, sessionId)
    .run();
}

/** 登出：删除当前会话 */
export async function deleteSessionByToken(
  db: D1Database,
  userId: string,
  tokenHash: string
): Promise<void> {
  await db
    .prepare('DELETE FROM user_sessions WHERE user_id = ? AND token_hash = ?')
    .bind(userId, tokenHash)
    .run();
}