/**
 * 管理后台路由入口：鉴权中间件与各主题子路由的装配点。
 *
 * 约束：整个 router 由 authMiddleware + adminMiddleware 兜底；跨级操作由各子路由判定角色优先级。
 */
import { Hono } from 'hono';
import { Env } from '@/types';
import { authMiddleware, adminMiddleware } from '@/middleware/auth';
import { adminSourceRoutes } from '../admin-sources';
import { adminPlayPlatformRoutes } from '../admin-play-platforms';
import { adminUserRoutes } from './users';
import { adminCommunityRoutes } from './community';
import { adminLogRoutes } from './logs';
import { adminSessionRoutes } from './sessions';
import { adminAnalyticsRoutes } from './analytics';
import { adminErrorRoutes } from './errors';
import { adminAliasRoutes } from './aliases';
import { adminJavdbSessionRoutes } from './javdb-session';

export const adminRoutes = new Hono<{ Bindings: Env }>();

adminRoutes.use('*', authMiddleware);
adminRoutes.use('*', adminMiddleware);

// 系统源站管理：只操作系统树，父子路由共享上面的管理员鉴权
adminRoutes.route('/search-sources', adminSourceRoutes);
adminRoutes.route('/play-platforms', adminPlayPlatformRoutes);

adminRoutes.route('/', adminUserRoutes);
adminRoutes.route('/', adminCommunityRoutes);
adminRoutes.route('/', adminLogRoutes);
adminRoutes.route('/', adminSessionRoutes);
adminRoutes.route('/', adminAnalyticsRoutes);
adminRoutes.route('/', adminErrorRoutes);
adminRoutes.route('/', adminAliasRoutes);
adminRoutes.route('/javdb-session', adminJavdbSessionRoutes);
