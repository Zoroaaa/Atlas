/**
 * 认证与鉴权中间件：校验 Bearer token 对应的会话，并把角色写入 context。
 *
 * 约束：会话查询以 user_sessions 为主表，users/roles 缺失时回退普通用户角色而不判会话失效。
 */
import { Context, Next } from 'hono';
import { Env, JwtPayload, Role } from '@/types';
import { verifyToken, error, hashToken } from '@/utils';

declare module 'hono' {
  interface ContextVariableMap {
    user: JwtPayload;
    userRole: Role;
    authToken: string;
    /** 当前会话 id；代理凭证需要绑定会话，登出后立即失效 */
    sessionId: string;
  }
}

/**
 * 兜底普通用户角色：用户存在但未绑定 roles 记录时使用
 * 与 roles 表中 user 行的语义保持一致
 */
const DEFAULT_USER_ROLE: Role = {
  id: 'user',
  name: 'user',
  display_name: '普通用户',
  is_system: 1,
  priority: 10,
  created_at: 0,
  updated_at: 0,
  description: null,
};

/**
 * 从数据库查询用户角色名称
 * 仅在缺少上下文 userRole 时作为回退路径使用
 */
export async function getUserRoleName(db: D1Database, userId?: string): Promise<string> {
  if (!userId) return 'user';
  try {
    const result = await db.prepare(
      'SELECT r.name as role_name FROM users u LEFT JOIN roles r ON u.role_id = r.id WHERE u.id = ?'
    ).bind(userId).first<{ role_name: string }>();
    return result?.role_name || 'user';
  } catch {
    return 'user';
  }
}

/**
 * 检查用户是否为管理员
 * 优先读取 authMiddleware 写入的 userRole（零查询）；无上下文时回退实时查询
 */
export async function checkIsAdmin(c: Context<{ Bindings: Env }>): Promise<boolean> {
  const role = c.get('userRole');
  const roleName = role ? role.name : await getUserRoleName(c.env.DB, c.get('user')?.userId);
  return roleName === 'admin' || roleName === 'super_admin';
}

/**
 * 检查用户是否为超级管理员
 * 优先读取 authMiddleware 写入的 userRole（零查询）；无上下文时回退实时查询
 */
export async function checkIsSuperAdmin(c: Context<{ Bindings: Env }>): Promise<boolean> {
  const role = c.get('userRole');
  const roleName = role ? role.name : await getUserRoleName(c.env.DB, c.get('user')?.userId);
  return roleName === 'super_admin';
}

/**
 * 认证中间件
 * 单次 JOIN 同时完成会话校验与角色加载，写入 c.set('userRole')，
 * 使下游中间件与角色判定函数无需再次查询数据库。
 *
 * SQL 语义保证：
 *   - 以 session 为主表判断会话有效性，不因用户/角色缺失而误判会话失效
 *   - users/roles 使用 LEFT JOIN，缺失时回退 DEFAULT_USER_ROLE
 */
export const authMiddleware = async (c: Context<{ Bindings: Env }>, next: Next) => {
  const authHeader = c.req.header('Authorization');

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return c.json(error('UNAUTHORIZED', '未提供认证令牌'), 401);
  }

  const token = authHeader.substring(7);
  const payload = await verifyToken(token, c.env.JWT_SECRET);

  if (!payload) {
    return c.json(error('UNAUTHORIZED', '无效或过期的令牌'), 401);
  }

  const tokenHash = await hashToken(token);
  const row = await c.env.DB.prepare(`
    SELECT s.id AS session_id,
           r.id, r.name, r.display_name, r.description,
           r.is_system, r.priority, r.created_at, r.updated_at
    FROM user_sessions s
    LEFT JOIN users u ON u.id = s.user_id
    LEFT JOIN roles r ON r.id = u.role_id
    WHERE s.token_hash = ? AND s.expires_at > ?
  `).bind(tokenHash, Date.now()).first<{
    session_id: string;
    id: string | null;
    name: string | null;
    display_name: string | null;
    description: string | null;
    is_system: number | null;
    priority: number | null;
    created_at: number | null;
    updated_at: number | null;
  }>();

  if (!row) {
    return c.json(error('UNAUTHORIZED', '会话已失效，请重新登录'), 401);
  }

  c.set('user', payload);
  c.set('authToken', token);
  c.set('sessionId', row.session_id);
  // roles 缺失时用兜底角色，避免下游鉴权读到 null 直接崩溃
  c.set('userRole', row.id ? (row as unknown as Role) : DEFAULT_USER_ROLE);
  await next();
};

/**
 * 管理员中间件 - 读取 authMiddleware 缓存的角色（零额外查询）
 * 必须在 authMiddleware 之后使用
 */
export const adminMiddleware = async (c: Context<{ Bindings: Env }>, next: Next) => {
  const user = c.get('user');

  if (!user) {
    return c.json(error('UNAUTHORIZED', '未认证'), 401);
  }

  const roleName = c.get('userRole')?.name || 'user';

  if (roleName !== 'admin' && roleName !== 'super_admin') {
    return c.json(error('FORBIDDEN', '需要管理员权限'), 403);
  }

  await next();
};
