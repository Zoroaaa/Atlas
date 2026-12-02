/**
 * 用户路由：设置、收藏、搜索历史、用户搜索源配置与行为统计。
 *
 * 约束：所有查询与写入必须带 user_id；收藏 / 历史写入后按上限裁剪，
 * 防止并发插入突破条数上限。
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { Env, UserFavorite } from '@/types';
import { success, error, generateId, logUserAction } from '@/utils';
import { authMiddleware, checkIsAdmin } from '@/middleware/auth';
import { userActivitySchema } from '@/utils/validators';
import { CONFIG, VALIDATION_RULES } from '@/constants';
import { checkRateLimitD1 } from '@/utils/rate-limit';
import { validateBody, schemas } from '@/validation';
import { getUnreadCount } from '@/services/notification-service';
import {
  upsertUserSourceConfig,
} from '@/repositories/user-source-config-repository';
import { bumpUserSourceRevision, findVisibleSourceById } from '@/repositories/search-source-repository';
import { existsUsernameExcluding, updateUserSettings, updateUsername } from '@/repositories/user-repository';
import {
  batchDeleteFavorites,
  countFavorites,
  deleteFavorite,
  findFavoriteById,
  findFavoriteByUrl,
  getFavoriteSyncState,
  insertFavorite,
  listAllFavorites,
  listFavoriteIndex,
  listFavoritesPaged,
  trimFavoritesToLimit,
  updateFavoriteStatus,
} from '@/repositories/favorite-repository';
import {
  assignFavoriteGroup,
  batchAssignFavorites,
  countFavoriteGroups,
  countGroupedFavorites,
  createFavoriteGroup,
  deleteFavoriteGroup,
  findFavoriteGroupById,
  findFavoriteGroupByName,
  listFavoriteGroups,
  renameFavoriteGroup,
  reorderFavoriteGroups,
} from '@/repositories/favorite-group-repository';
import {
  batchDeleteHistory,
  clearSearchHistory,
  deleteHistoryById,
  findHistoryById,
  getSearchHistorySyncState,
  listHistoryPaged,
  listRecentHistory,
  queryHistoryStats,
  queryUserSearchStats,
  updateHistoryFields,
} from '@/repositories/search-history-repository';
import { listUserActionsPaged, queryActivityStats } from '@/repositories/user-activity-repository';

const R = VALIDATION_RULES;

export const userRoutes = new Hono<{ Bindings: Env }>();

userRoutes.use('*', authMiddleware);

userRoutes.put('/settings', validateBody(schemas.user.updateSettings), async (c) => {
  const user = c.get('user');

  try {
    const body = c.get('validatedBody') as z.infer<typeof schemas.user.updateSettings>;
    const { settings } = body;

    await updateUserSettings(c.env.DB, user.userId, JSON.stringify(settings), Date.now());

    await logUserAction(c.env, user.userId, 'update_settings', { settings }, c);

    return c.json(success({ settings }, '设置已保存'));
  } catch (err) {
    console.error('Update settings error:', err);
    return c.json(error('SERVER_ERROR', '保存设置失败'), 500);
  }
});

// ── 资料 ─────────────────────────────────────────────

/**
 * 更新用户名。
 *
 * 约束：users.username 有唯一索引，必须先在应用层查重给出中文提示，
 * 否则并发写入会变成 500；改名后需重新拉取 /auth/me 刷新前端登录态。
 */
userRoutes.put('/profile', validateBody(schemas.user.updateProfile), async (c) => {
  const user = c.get('user');

  const rl = await checkRateLimitD1(c.env.DB, `profile:update:${user.userId}`, 60_000, 10);
  if (!rl.allowed) {
    return c.json(error('RATE_LIMITED', '操作过于频繁，请稍后再试'), 429);
  }

  try {
    const body = c.get('validatedBody') as z.infer<typeof schemas.user.updateProfile>;
    const username = body.username.trim();

    if (await existsUsernameExcluding(c.env.DB, username, user.userId)) {
      return c.json(error('DUPLICATE_ERROR', '该用户名已被使用'), 409);
    }

    await updateUsername(c.env.DB, user.userId, username, Date.now());
    await logUserAction(c.env, user.userId, 'update_profile', { username }, c);

    return c.json(success({ username }, '资料已更新'));
  } catch (err) {
    console.error('Update profile error:', err);
    return c.json(error('SERVER_ERROR', '更新资料失败'), 500);
  }
});

const mapFavorite = (f: UserFavorite) => ({
  id: f.id,
  userId: f.user_id,
  title: f.title,
  subtitle: f.subtitle,
  url: f.url,
  icon: f.icon,
  keyword: f.keyword,
  code: f.code,
  cover: f.cover,
  actors: f.actors,
  duration: f.duration,
  tags: f.tags,
  releaseDate: f.release_date,
  publisher: f.publisher,
  magnetLink: f.magnet_link,
  status: f.status,
  groupId: f.group_id ?? null,
  createdAt: f.created_at,
});

// 缓存校验：收藏/搜索历史的数量 + 最近修改时间，前端据此判断本地缓存是否过期（跨设备修改）
userRoutes.get('/sync-state', async (c) => {
  const user = c.get('user');

  try {
    const [fav, hist, unread] = await Promise.all([
      getFavoriteSyncState(c.env.DB, user.userId),
      getSearchHistorySyncState(c.env.DB, user.userId),
      getUnreadCount(c.env.DB, user.userId),
    ]);

    return c.json(success({
      notifications: { unread },
      favorites: { count: fav.count, updatedAt: fav.updated_at },
      history: { count: hist.count, updatedAt: hist.updated_at },
    }));
  } catch (err) {
    console.error('Get sync state error:', err);
    return c.json(error('SERVER_ERROR', '获取同步状态失败'), 500);
  }
});

// 轻量索引：仅 id/url/code，供搜索结果判断"是否已收藏"，避免拉取全量详情
userRoutes.get('/favorites/index', async (c) => {
  const user = c.get('user');

  try {
    const items = await listFavoriteIndex(c.env.DB, user.userId);
    return c.json(success({ items }));
  } catch (err) {
    console.error('Get favorites index error:', err);
    return c.json(error('SERVER_ERROR', '获取收藏失败'), 500);
  }
});

// 传 page/pageSize 时分页返回（含 total）；不传则保持全量返回（仪表盘/导出使用）
// 分页上限 50：控制台列表够用，同时避免一次把全量收藏拉进响应
userRoutes.get('/favorites', async (c) => {
  const user = c.get('user');

  try {
    const pageParam = c.req.query('page');
    const paged = pageParam !== undefined;

    if (paged) {
      const page = Math.max(1, parseInt(pageParam!, 10) || 1);
      const pageSize = Math.min(50, Math.max(1, parseInt(c.req.query('pageSize') || '10', 10) || 10));

      // 可选：标题搜索 + 排序 + 分组筛选（控制台收藏页使用）
      const q = (c.req.query('q') || '').trim();
      const sortKey = c.req.query('sort') === 'title' ? 'title' : 'created_at';
      const sortDir = c.req.query('order') === 'asc' ? 'ASC' : 'DESC';
      // groupId: all=全部、ungrouped=未分组、其余按分组 id；超长值直接回落 all，避免无效查询
      const rawGroupId = (c.req.query('groupId') || 'all').trim();
      const groupId = rawGroupId === 'ungrouped' || (rawGroupId !== 'all' && rawGroupId.length > 0 && rawGroupId.length <= 64)
        ? rawGroupId
        : 'all';

      const { rows, total } = await listFavoritesPaged(c.env.DB, user.userId, {
        q,
        sortKey,
        sortDir,
        limit: pageSize,
        offset: (page - 1) * pageSize,
        groupId,
      });

      return c.json(success({
        favorites: rows.map(mapFavorite),
        total,
        page,
        pageSize,
      }));
    }

    const favorites = await listAllFavorites(c.env.DB, user.userId);

    return c.json(success({
      favorites: favorites.map(mapFavorite),
    }));
  } catch (err) {
    console.error('Get favorites error:', err);
    return c.json(error('SERVER_ERROR', '获取收藏失败'), 500);
  }
});

userRoutes.post('/favorites', validateBody(schemas.user.addFavorite), async (c) => {
  const user = c.get('user');

  // 收藏接口速率限制：每用户每分钟最多 5 次
  const rateLimitKey = `favorite:${user.userId}`;
  // admin / super_admin 不受限流约束
  const rl = (await checkIsAdmin(c))
    ? { allowed: true }
    : await checkRateLimitD1(c.env.DB, rateLimitKey, 60_000, 5);
  if (!rl.allowed) {
    return c.json(error('RATE_LIMITED', '收藏操作过于频繁，请稍后再试'), 429);
  }

  try {
    const body = c.get('validatedBody') as z.infer<typeof schemas.user.addFavorite>;
    const { title, subtitle, url, icon, keyword, code, cover, actors, duration, tags, releaseDate, publisher, magnetLink, status } = body;
    const groupId = body.groupId?.trim() || null;

    // 女优收藏已并入"关注女优"，不再接受新的女优收藏（兼容仍缓存着旧前端的客户端）
    if (typeof code === 'string' && code.startsWith('actress:')) {
      return c.json(error('USE_FOLLOW', '女优收藏已改为关注，请使用"关注"'), 400);
    }

    // 先校验分组归属再写收藏，避免收藏已入库却挂在无效分组上
    if (groupId && !(await findFavoriteGroupById(c.env.DB, user.userId, groupId))) {
      return c.json(error('NOT_FOUND', '分组不存在'), 404);
    }

    const existing = await findFavoriteByUrl(c.env.DB, user.userId, url);

    if (existing) {
      return c.json(success(mapFavorite(existing), '已收藏该链接'));
    }

    const maxFavorites = R.FAVORITES.MAX_COUNT;

    const count = await countFavorites(c.env.DB, user.userId);

    if (count >= maxFavorites) {
      return c.json(error('VALIDATION_ERROR', `最多只能收藏${maxFavorites}个搜索源`), 400);
    }

    const favoriteId = generateId();
    const now = Date.now();

    await insertFavorite(c.env.DB, {
      id: favoriteId,
      userId: user.userId,
      title,
      subtitle: subtitle || null,
      url,
      icon: icon || null,
      keyword: keyword || null,
      code: code || null,
      cover: cover || null,
      actors: actors || null,
      duration: duration || null,
      tags: tags || null,
      releaseDate: releaseDate || null,
      publisher: publisher || null,
      magnetLink: magnetLink || null,
      status: status || 'want',
      now,
    });

    await logUserAction(c.env, user.userId, 'add_favorite', { title, url }, c);

    // 新收藏直接落在指定分组；归属表与收藏分开写，失败不回滚收藏本身
    if (groupId) {
      await assignFavoriteGroup(c.env.DB, user.userId, favoriteId, groupId, now);
    }

    // 并发插入可能突破上限，插入后兜底裁剪到最近的 N 条
    await trimFavoritesToLimit(c.env.DB, user.userId, maxFavorites);

    return c.json(success({
      id: favoriteId,
      userId: user.userId,
      title,
      subtitle: subtitle || null,
      url,
      icon: icon || null,
      keyword: keyword || null,
      code: code || null,
      cover: cover || null,
      actors: actors || null,
      duration: duration || null,
      tags: tags || null,
      releaseDate: releaseDate || null,
      publisher: publisher || null,
      magnetLink: magnetLink || null,
      status: status || 'want',
      groupId,
      createdAt: now,
    }, '收藏成功'));
  } catch (err) {
    console.error('Add favorite error:', err);
    return c.json(error('SERVER_ERROR', '收藏失败'), 500);
  }
});

userRoutes.delete('/favorites/:id', async (c) => {
  const user = c.get('user');
  const favoriteId = c.req.param('id');

  try {
    const changes = await deleteFavorite(c.env.DB, favoriteId, user.userId);

    if (changes === 0) {
      return c.json(error('NOT_FOUND', '收藏不存在'), 404);
    }

    await logUserAction(c.env, user.userId, 'remove_favorite', { favoriteId }, c);

    return c.json(success(null, '已取消收藏'));
  } catch (err) {
    console.error('Remove favorite error:', err);
    return c.json(error('SERVER_ERROR', '取消收藏失败'), 500);
  }
});

userRoutes.patch('/favorites/:id/status', validateBody(schemas.user.updateFavoriteStatus), async (c) => {
  const user = c.get('user');
  const favoriteId = c.req.param('id');

  try {
    const body = c.get('validatedBody') as z.infer<typeof schemas.user.updateFavoriteStatus>;
    const { status } = body;

    const existing = await findFavoriteById(c.env.DB, favoriteId, user.userId);

    if (!existing) {
      return c.json(error('NOT_FOUND', '收藏不存在'), 404);
    }

    const now = Date.now();
    await updateFavoriteStatus(c.env.DB, favoriteId, user.userId, status, now);

    await logUserAction(c.env, user.userId, 'update_favorite_status', { favoriteId, status }, c);

    return c.json(success({
      id: favoriteId,
      status,
    }, '状态更新成功'));
  } catch (err) {
    console.error('Update favorite status error:', err);
    return c.json(error('SERVER_ERROR', '更新状态失败'), 500);
  }
});

// ── 收藏分组 ─────────────────────────────

// 分组列表附带当前用户的总收藏数与未分组数，前端据此渲染「全部 / 未分组 / 各分组」计数
userRoutes.get('/favorite-groups', async (c) => {
  const user = c.get('user');

  try {
    const [groups, total, grouped] = await Promise.all([
      listFavoriteGroups(c.env.DB, user.userId),
      countFavorites(c.env.DB, user.userId),
      countGroupedFavorites(c.env.DB, user.userId),
    ]);

    return c.json(success({
      groups: groups.map((g) => ({
        id: g.id,
        name: g.name,
        sortOrder: g.sort_order,
        favoriteCount: g.favorite_count ?? 0,
        createdAt: g.created_at,
      })),
      total,
      ungroupedCount: Math.max(0, total - grouped),
    }));
  } catch (err) {
    console.error('Get favorite groups error:', err);
    return c.json(error('SERVER_ERROR', '获取收藏分组失败'), 500);
  }
});

userRoutes.post('/favorite-groups', validateBody(schemas.user.createFavoriteGroup), async (c) => {
  const user = c.get('user');

  const rl = await checkRateLimitD1(c.env.DB, `favorite-group:${user.userId}`, 60_000, 20);
  if (!rl.allowed) {
    return c.json(error('RATE_LIMITED', '操作过于频繁，请稍后再试'), 429);
  }

  try {
    const body = c.get('validatedBody') as z.infer<typeof schemas.user.createFavoriteGroup>;
    const name = body.name.trim();

    // 预检查重名，避免撞唯一索引后返回 500
    if (await findFavoriteGroupByName(c.env.DB, user.userId, name)) {
      return c.json(error('DUPLICATE_ERROR', '分组名称已存在'), 409);
    }

    const count = await countFavoriteGroups(c.env.DB, user.userId);
    if (count >= R.FAVORITE_GROUPS.MAX_COUNT) {
      return c.json(error('VALIDATION_ERROR', `最多只能创建${R.FAVORITE_GROUPS.MAX_COUNT}个收藏分组`), 400);
    }

    const id = generateId();
    const now = Date.now();
    await createFavoriteGroup(c.env.DB, { id, userId: user.userId, name, now });
    await logUserAction(c.env, user.userId, 'create_favorite_group', { groupId: id, name }, c);

    return c.json(success({ id, name, sortOrder: count }, '分组已创建'));
  } catch (err) {
    console.error('Create favorite group error:', err);
    return c.json(error('SERVER_ERROR', '创建分组失败'), 500);
  }
});

userRoutes.patch('/favorite-groups/:id', validateBody(schemas.user.renameFavoriteGroup), async (c) => {
  const user = c.get('user');
  const groupId = c.req.param('id');

  try {
    const body = c.get('validatedBody') as z.infer<typeof schemas.user.renameFavoriteGroup>;
    const name = body.name.trim();

    if (!(await findFavoriteGroupById(c.env.DB, user.userId, groupId))) {
      return c.json(error('NOT_FOUND', '分组不存在'), 404);
    }
    if (await findFavoriteGroupByName(c.env.DB, user.userId, name, groupId)) {
      return c.json(error('DUPLICATE_ERROR', '分组名称已存在'), 409);
    }

    await renameFavoriteGroup(c.env.DB, user.userId, groupId, name, Date.now());
    await logUserAction(c.env, user.userId, 'rename_favorite_group', { groupId, name }, c);

    return c.json(success({ id: groupId, name }, '分组已重命名'));
  } catch (err) {
    console.error('Rename favorite group error:', err);
    return c.json(error('SERVER_ERROR', '重命名分组失败'), 500);
  }
});

// 批量重排：ids 按用户期望的展示顺序传入，服务端按下标重写 sort_order
userRoutes.put('/favorite-groups/order', validateBody(schemas.user.reorderFavoriteGroups), async (c) => {
  const user = c.get('user');

  try {
    const body = c.get('validatedBody') as z.infer<typeof schemas.user.reorderFavoriteGroups>;
    await reorderFavoriteGroups(c.env.DB, user.userId, body.ids, Date.now());
    return c.json(success(null, '分组顺序已更新'));
  } catch (err) {
    console.error('Reorder favorite groups error:', err);
    return c.json(error('SERVER_ERROR', '更新分组顺序失败'), 500);
  }
});

// 删除分组：组内收藏回到未分组（仓储先清归属再删分组）
userRoutes.delete('/favorite-groups/:id', async (c) => {
  const user = c.get('user');
  const groupId = c.req.param('id');

  try {
    const changes = await deleteFavoriteGroup(c.env.DB, user.userId, groupId);
    if (changes === 0) {
      return c.json(error('NOT_FOUND', '分组不存在'), 404);
    }

    await logUserAction(c.env, user.userId, 'delete_favorite_group', { groupId }, c);
    return c.json(success(null, '分组已删除，组内收藏已回到未分组'));
  } catch (err) {
    console.error('Delete favorite group error:', err);
    return c.json(error('SERVER_ERROR', '删除分组失败'), 500);
  }
});

// 单条收藏归组；groupId=null 表示移回未分组
userRoutes.patch('/favorites/:id/group', validateBody(schemas.user.moveFavoriteGroup), async (c) => {
  const user = c.get('user');
  const favoriteId = c.req.param('id');

  try {
    const body = c.get('validatedBody') as z.infer<typeof schemas.user.moveFavoriteGroup>;
    const { groupId } = body;

    if (!(await findFavoriteById(c.env.DB, favoriteId, user.userId))) {
      return c.json(error('NOT_FOUND', '收藏不存在'), 404);
    }
    if (groupId && !(await findFavoriteGroupById(c.env.DB, user.userId, groupId))) {
      return c.json(error('NOT_FOUND', '分组不存在'), 404);
    }

    await assignFavoriteGroup(c.env.DB, user.userId, favoriteId, groupId, Date.now());
    await logUserAction(c.env, user.userId, 'move_favorite_group', { favoriteId, groupId }, c);

    return c.json(success({ id: favoriteId, groupId }, groupId ? '已移动到分组' : '已移出分组'));
  } catch (err) {
    console.error('Move favorite group error:', err);
    return c.json(error('SERVER_ERROR', '移动收藏失败'), 500);
  }
});

// 批量归组：只影响当前用户名下的收藏，越权 id 会被 INSERT ... SELECT 的 user_id 条件过滤
userRoutes.post('/favorites/batch-move', validateBody(schemas.user.batchMoveFavorites), async (c) => {
  const user = c.get('user');

  try {
    const body = c.get('validatedBody') as z.infer<typeof schemas.user.batchMoveFavorites>;
    const { ids, groupId } = body;

    if (groupId && !(await findFavoriteGroupById(c.env.DB, user.userId, groupId))) {
      return c.json(error('NOT_FOUND', '分组不存在'), 404);
    }

    await batchAssignFavorites(c.env.DB, user.userId, ids, groupId, Date.now());
    await logUserAction(c.env, user.userId, 'batch_move_favorite_group', { count: ids.length, groupId }, c);

    return c.json(success({ movedCount: ids.length }, groupId ? '已移动到分组' : '已移出分组'));
  } catch (err) {
    console.error('Batch move favorites error:', err);
    return c.json(error('SERVER_ERROR', '批量移动失败'), 500);
  }
});

userRoutes.post('/favorites/batch-delete', validateBody(schemas.user.batchDeleteFavorites), async (c) => {
  const user = c.get('user');

  try {
    const body = c.get('validatedBody') as z.infer<typeof schemas.user.batchDeleteFavorites>;
    const changes = await batchDeleteFavorites(c.env.DB, user.userId, body.ids);
    await logUserAction(c.env, user.userId, 'batch_delete_favorites', { count: changes }, c);

    return c.json(success({ deletedCount: changes }, `已删除 ${changes} 个收藏`));
  } catch (err) {
    console.error('Batch delete favorites error:', err);
    return c.json(error('SERVER_ERROR', '批量删除失败'), 500);
  }
});

// 搜索历史统计（控制台）：总数/今日/去重关键词/活跃天数/热门关键词，全部在库里聚合
userRoutes.get('/search-history/stats', async (c) => {
  const user = c.get('user');

  try {
    const todayStart = parseInt(c.req.query('todayStart') || '0', 10) || 0;
    // 客户端时区偏移（分钟，东区为正），用于按本地日期统计活跃天数；
    // 收敛到 ±840 分钟（UTC-14 ~ UTC+14），避免异常参数把日期算到别的日子
    const tzOffset = Math.max(-840, Math.min(840, parseInt(c.req.query('tzOffset') || '0', 10) || 0));

    const stats = await queryHistoryStats(c.env.DB, user.userId, todayStart, tzOffset);

    return c.json(success(stats));
  } catch (err) {
    console.error('Get search history stats error:', err);
    return c.json(error('SERVER_ERROR', '获取搜索历史统计失败'), 500);
  }
});

// 传 page/pageSize 时分页返回（含 total，可选 q 关键词 / since 起始时间）；不传则按 limit 返回（统计、导出使用）
userRoutes.get('/search-history', async (c) => {
  const user = c.get('user');

  try {
    const pageParam = c.req.query('page');

    if (pageParam !== undefined) {
      const page = Math.max(1, parseInt(pageParam, 10) || 1);
      const pageSize = Math.min(100, Math.max(1, parseInt(c.req.query('pageSize') || '10', 10) || 10));
      const q = (c.req.query('q') || '').trim();
      const since = parseInt(c.req.query('since') || '0', 10) || 0;

      const { rows, total } = await listHistoryPaged(c.env.DB, user.userId, {
        q,
        since,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      });

      return c.json(success({
        history: rows,
        total,
        page,
        pageSize,
      }));
    }

    const limit = Math.min(R.SEARCH_HISTORY.MAX_COUNT, Math.max(1, parseInt(c.req.query('limit') || '100', 10) || 100));
    const history = await listRecentHistory(c.env.DB, user.userId, limit);

    return c.json(success({
      history,
    }));
  } catch (err) {
    console.error('Get search history error:', err);
    return c.json(error('SERVER_ERROR', '获取搜索历史失败'), 500);
  }
});

userRoutes.put('/search-history/:id', validateBody(schemas.user.updateSearchHistory), async (c) => {
  const user = c.get('user');
  const historyId = c.req.param('id');

  try {
    const body = c.get('validatedBody') as z.infer<typeof schemas.user.updateSearchHistory>;
    const { title, subtitle, code, actors, duration, tags, releaseDate, publisher, keyword } = body;

    const existing = await findHistoryById(c.env.DB, historyId, user.userId);

    if (!existing) {
      return c.json(error('NOT_FOUND', '搜索历史记录不存在'), 404);
    }

    const updateFields: string[] = [];
    const updateValues: (string | number | null)[] = [];

    if (title !== undefined) { updateFields.push('title = ?'); updateValues.push(title || null); }
    if (subtitle !== undefined) { updateFields.push('subtitle = ?'); updateValues.push(subtitle || null); }
    if (code !== undefined) { updateFields.push('code = ?'); updateValues.push(code || null); }
    if (actors !== undefined) { updateFields.push('actors = ?'); updateValues.push(actors || null); }
    if (duration !== undefined) { updateFields.push('duration = ?'); updateValues.push(duration || null); }
    if (tags !== undefined) { updateFields.push('tags = ?'); updateValues.push(tags || null); }
    if (releaseDate !== undefined) { updateFields.push('release_date = ?'); updateValues.push(releaseDate || null); }
    if (publisher !== undefined) { updateFields.push('publisher = ?'); updateValues.push(publisher || null); }
    if (keyword !== undefined) { updateFields.push('keyword = ?'); updateValues.push(keyword || null); }

    if (updateFields.length === 0) {
      return c.json(error('VALIDATION_ERROR', '没有需要更新的字段'), 400);
    }

    await updateHistoryFields(c.env.DB, historyId, user.userId, updateFields, updateValues, Date.now());

    return c.json(success(null, '搜索历史已更新'));
  } catch (err) {
    console.error('Update search history error:', err);
    return c.json(error('SERVER_ERROR', '更新搜索历史失败'), 500);
  }
});

userRoutes.delete('/search-history', async (c) => {
  const user = c.get('user');

  try {
    await clearSearchHistory(c.env.DB, user.userId);

    await logUserAction(c.env, user.userId, 'clear_search_history', {}, c);

    return c.json(success(null, '搜索历史已清空'));
  } catch (err) {
    console.error('Clear search history error:', err);
    return c.json(error('SERVER_ERROR', '清空搜索历史失败'), 500);
  }
});

userRoutes.delete('/search-history/:id', async (c) => {
  const user = c.get('user');
  const historyId = c.req.param('id');

  try {
    const changes = await deleteHistoryById(c.env.DB, historyId, user.userId);

    if (changes === 0) {
      return c.json(error('NOT_FOUND', '搜索历史记录不存在'), 404);
    }

    return c.json(success(null, '搜索历史已删除'));
  } catch (err) {
    console.error('Delete search history error:', err);
    return c.json(error('SERVER_ERROR', '删除搜索历史失败'), 500);
  }
});

/** 批量删除搜索历史；WHERE 同时带 id 与 user_id，确保删不到他人记录。 */
userRoutes.post('/search-history/batch-delete', validateBody(schemas.user.batchDeleteSearchHistory), async (c) => {
  const user = c.get('user');

  try {
    const body = c.get('validatedBody') as z.infer<typeof schemas.user.batchDeleteSearchHistory>;
    const { ids } = body;

    const changes = await batchDeleteHistory(c.env.DB, user.userId, ids);

    return c.json(success({
      deletedCount: changes
    }, `已删除 ${changes} 条记录`));
  } catch (err) {
    console.error('Batch delete search history error:', err);
    return c.json(error('SERVER_ERROR', '批量删除失败'), 500);
  }
});

userRoutes.get('/search-stats', async (c) => {
  const user = c.get('user');

  try {
    const now = Date.now();
    const oneWeekAgo = now - CONFIG.Stats.WEEK_IN_MS;
    const twoWeeksAgo = now - CONFIG.Stats.TWO_WEEKS_IN_MS;

    const stats = await queryUserSearchStats(c.env.DB, user.userId, { weekAgo: oneWeekAgo, twoWeeksAgo });

    const thisWeek = stats.thisWeek;
    const lastWeek = stats.lastWeek;
    let searchGrowthPercent = 0;
    if (lastWeek > 0) {
      searchGrowthPercent = Math.round(((thisWeek - lastWeek) / lastWeek) * 100);
    } else if (thisWeek > 0) {
      searchGrowthPercent = 100;
    }

    return c.json(success({
      totalSearches: stats.total,
      topSources: stats.topSources,
      recentSearches: stats.recent,
      searchGrowthPercent,
      thisWeekSearches: thisWeek,
      lastWeekSearches: lastWeek,
    }));
  } catch (err) {
    console.error('Get search stats error:', err);
    return c.json(error('SERVER_ERROR', '获取搜索统计失败'), 500);
  }
});


/** 用户搜索源配置的增量保存：只写请求中出现的字段，未传字段保持原值。 */
userRoutes.put('/source-configs/:sourceId', validateBody(schemas.user.updateSourceConfig), async (c) => {
  const user = c.get('user');
  const sourceId = c.req.param('sourceId');

  try {
    const body = c.get('validatedBody') as z.infer<typeof schemas.user.updateSourceConfig>;
    const { isEnabled, customPriority, customName, customSubtitle, customIcon, notes } = body;

    const source = await findVisibleSourceById(c.env.DB, sourceId, user.userId);
    if (!source) {
      return c.json(error('NOT_FOUND', '搜索源不存在'), 404);
    }
    if (source.owner_id !== null) {
      return c.json(error('VALIDATION_ERROR', '个人源无需启停或自定义配置'), 400);
    }

    await upsertUserSourceConfig(c.env.DB, user.userId, sourceId, {
      isEnabled,
      customPriority,
      customName: customName === undefined ? undefined : (customName || null),
      customSubtitle: customSubtitle === undefined ? undefined : (customSubtitle || null),
      customIcon: customIcon === undefined ? undefined : (customIcon || null),
      notes: notes === undefined ? undefined : (notes || null),
    }, Date.now());

    // 启停/自定义变更后让搜索缓存立即失效
    await bumpUserSourceRevision(c.env.DB, user.userId);

    return c.json(success(null, '配置已保存'));
  } catch (err) {
    console.error('Update source config error:', err);
    return c.json(error('SERVER_ERROR', '保存配置失败'), 500);
  }
});

userRoutes.get('/activities', async (c) => {
  const user = c.get('user');
  // limit 上限 100：单次最多返回 100 条，避免审计日志一次拉全量
  const limit = Math.min(parseInt(c.req.query('limit') || '100'), 100);
  const offset = parseInt(c.req.query('offset') || '0');
  const actionType = c.req.query('action');

  try {
    const { rows, total } = await listUserActionsPaged(c.env.DB, user.userId, {
      action: actionType || null,
      limit,
      offset,
    });

    return c.json(success({
      activities: rows.map((a) => {
        const result = userActivitySchema.safeParse(a);
        const activity = result.success ? result.data : a as { id: string; action: string; data?: string; ip_address?: string; user_agent?: string; created_at: number };
        return {
          id: activity.id,
          action: activity.action,
          data: activity.data ? (() => { try { return JSON.parse(activity.data); } catch { return {}; } })() : {},
          ipAddress: activity.ip_address,
          userAgent: activity.user_agent,
          createdAt: activity.created_at,
        };
      }),
      total,
      limit,
      offset,
    }));
  } catch (err) {
    console.error('Get activities error:', err);
    return c.json(error('SERVER_ERROR', '获取活动记录失败'), 500);
  }
});

userRoutes.get('/activities/stats', async (c) => {
  const user = c.get('user');

  try {
    const now = Date.now();
    const oneDayAgo = now - 24 * 60 * 60 * 1000;
    const oneWeekAgo = now - 7 * 24 * 60 * 60 * 1000;
    const oneMonthAgo = now - 30 * 24 * 60 * 60 * 1000;

    const lastWeekStart = now - 14 * 24 * 60 * 60 * 1000;

    // 原实现对该用户的 user_actions 连续扫 10 次；合并为一次聚合 + 一次分组，
    // 并用 db.batch 合成 1 个 D1 往返。
    const { summary, actionsByType } = await queryActivityStats(c.env.DB, user.userId, {
      oneDayAgo,
      oneWeekAgo,
      oneMonthAgo,
      lastWeekStart,
    });

    return c.json(success({
      total: summary?.total || 0,
      today: summary?.today || 0,
      week: summary?.week || 0,
      month: summary?.month || 0,
      actionsByType,
      summary: {
        logins: summary?.logins_month || 0,
        thisWeekLogins: summary?.logins_week || 0,
        lastWeekLogins: summary?.logins_last_week || 0,
        failedLogins: summary?.failed_month || 0,
        searches: summary?.searches_month || 0,
        favorites: summary?.favorites_month || 0,
      },
    }));
  } catch (err) {
    console.error('Get activities stats error:', err);
    return c.json(error('SERVER_ERROR', '获取活动统计失败'), 500);
  }
});
