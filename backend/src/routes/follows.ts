/**
 * 关注路由：关注对象的增删改查 + 关注动态。
 *
 * 约束：全部接口要求登录；关注键必须匹配 KEY_PATTERN，避免把任意 URL 当成抓取目标。
 */
import { Hono } from 'hono';
import { Env } from '@/types';
import { success, error, generateId } from '@/utils';
import { authMiddleware } from '@/middleware/auth';
import { FOLLOW, CONTENT_SUBSCRIPTION } from '@/constants';
import {
  resolveStar,
  syncWatch,
  entityTypeFromKey,
  entityPathFromKey,
  FOLLOW_ENTITY_TYPES,
  type FollowEntityType,
} from '@/services/follow-service';
import { normalizeJavbusEntityPath } from '@/services/jav-utils';
import {
  listFollows,
  followExists,
  countFollows,
  insertFollow,
  updateFollowNotify,
  deleteFollow,
  markAllFollowsViewed,
  listFollowFeed,
  searchFollowFeed,
  type FollowFeedRow,
  type FollowSearchRow,
} from '@/repositories/follow-repository';
import {
  countContentSubscriptions,
  deleteContentSubscription,
  findContentSubscription,
  insertContentSubscription,
  listContentSubscriptions,
  updateContentSubscriptionNotify,
  type ContentSubscriptionKind,
  type ContentSubscriptionRow,
} from '@/repositories/content-subscription-repository';

export const followRoutes = new Hono<{ Bindings: Env }>();

followRoutes.use('*', authMiddleware);

/** 女优：JavBus star slug；实体：`<类型>:<JavBus 路径去掉开头斜杠>` */
const KEY_PATTERN = /^(?:[A-Za-z0-9_-]{1,40}|(?:director|studio|label|series|tag):[A-Za-z0-9][A-Za-z0-9/_-]{0,140}|(?:anime|tv):\d{1,12})$/;

// 我的关注列表（≤ MAX_PER_USER，一次返回）
followRoutes.get('/', async (c) => {
  const user = c.get('user');

  try {
    const rows = await listFollows(c.env.DB, user.userId);

    const follows = rows.map((r) => ({
      key: r.key,
      entityType: (r.entity_type || 'actress') as FollowEntityType,
      entityKey: r.entity_key,
      name: r.name,
      avatar: r.avatar ?? undefined,
      createdAt: r.created_at,
      notifyInApp: r.notify_in_app === 1,
      lastCheckedAt: r.last_checked_at,
      checkFailing: r.fail_count >= 3,
      unreadNew: r.unread_new,
      unreadUpcoming: r.unread_upcoming,
      unread: r.unread_new + r.unread_upcoming,
    }));

    const unreadNew = follows.reduce((sum, f) => sum + f.unreadNew, 0);
    const unreadUpcoming = follows.reduce((sum, f) => sum + f.unreadUpcoming, 0);

    return c.json(success({
      follows,
      unread: unreadNew + unreadUpcoming,
      unreadNew,
      unreadUpcoming,
      limit: FOLLOW.MAX_PER_USER,
    }));
  } catch (err) {
    console.error('Get follows error:', err);
    return c.json(error('SERVER_ERROR', '获取关注列表失败'), 500);
  }
});

// 关注：女优传 key/name；实体传 entityType + key（`<类型>:<路径去掉开头斜杠>`）+ name
followRoutes.post('/', async (c) => {
  const user = c.get('user');

  try {
    const body = await c.req.json<{
      key?: unknown; name?: unknown; avatar?: unknown; entityType?: unknown;
    }>().catch(() => ({} as Record<string, unknown>));
    const rawEntityType = typeof body.entityType === 'string' ? body.entityType.trim() : '';
    const entityType = rawEntityType && FOLLOW_ENTITY_TYPES.includes(rawEntityType as FollowEntityType)
      ? rawEntityType as FollowEntityType
      : undefined;
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 80) : '';
    let key = typeof body.key === 'string' ? body.key.trim() : '';
    let avatar = typeof body.avatar === 'string' && body.avatar.length <= 500 ? body.avatar : undefined;

    if (!name && !key) return c.json(error('VALIDATION_ERROR', '缺少关注对象名称'), 400);
    if (key && !KEY_PATTERN.test(key)) return c.json(error('VALIDATION_ERROR', '关注对象标识无效'), 400);

    // 实体关注：key 必须是合法 JavBus 实体列表页路径，避免把任意 URL 当成抓取目标
    if (entityType && entityType !== 'actress') {
      if (!key) return c.json(error('VALIDATION_ERROR', '缺少实体标识'), 400);
      if (entityTypeFromKey(key) !== entityType || !name) {
        return c.json(error('VALIDATION_ERROR', '实体参数无效'), 400);
      }
      if (entityType === 'anime' || entityType === 'tv') {
        if (!/^(?:anime|tv):\d{1,12}$/.test(key)) {
          return c.json(error('VALIDATION_ERROR', '实体标识格式无效'), 400);
        }
      } else {
        const path = normalizeJavbusEntityPath(entityPathFromKey(key) ?? '');
        if (!path) return c.json(error('VALIDATION_ERROR', '实体链接无效'), 400);
        key = `${entityType}:${path.slice(1)}`;
      }
    }

    let finalName = name;
    if (!key) {
      let star;
      try {
        star = await resolveStar(name);
      } catch (err) {
        console.error('Resolve star failed:', err);
        return c.json(error('UPSTREAM_ERROR', '女优资料源暂时不可用，请稍后重试'), 502);
      }
      if (!star) return c.json(error('NOT_FOUND', '没有找到这位女优'), 404);
      key = star.key;
      finalName = star.name;
      avatar = avatar ?? star.avatar;
    }
    if (!finalName) finalName = key;

    const existing = await followExists(c.env.DB, user.userId, key);
    if (existing) return c.json(success({ key, name: finalName, alreadyFollowing: true }));

    const count = await countFollows(c.env.DB, user.userId);
    if (count >= FOLLOW.MAX_PER_USER) {
      return c.json(error('FOLLOW_LIMIT', `最多关注 ${FOLLOW.MAX_PER_USER} 个对象`), 400);
    }

    const now = Date.now();
    await insertFollow(c.env.DB, {
      userId: user.userId,
      key,
      name: finalName,
      avatar: avatar ?? null,
      now,
    });

    // 立刻抓一次建立基线（只发 1 次子请求），关注动态马上有内容；失败不影响关注，交给定时任务补
    const sync = await syncWatch(c.env.DB, key, { tmdbApiKey: c.env.TMDB_API_KEY, env: c.env });

    return c.json(success({ key, name: finalName, baselinePending: !sync.ok }));
  } catch (err) {
    console.error('Follow error:', err);
    return c.json(error('SERVER_ERROR', '关注失败'), 500);
  }
});

// ── 关键词 / 系列 / 制作商订阅 ───────────────────────────

const SUBSCRIPTION_KINDS: ContentSubscriptionKind[] = ['keyword', 'series', 'publisher'];

function isSubscriptionKind(value: unknown): value is ContentSubscriptionKind {
  return typeof value === 'string' && (SUBSCRIPTION_KINDS as string[]).includes(value);
}

const subscriptionItem = (row: ContentSubscriptionRow) => ({
  id: row.id,
  kind: row.kind,
  value: row.value,
  label: row.label,
  notifyInApp: row.notify_in_app === 1,
  createdAt: row.created_at,
  lastCheckedAt: row.last_checked_at,
});

/** 我的内容订阅列表 */
followRoutes.get('/subscriptions', async (c) => {
  const user = c.get('user');
  try {
    const rows = await listContentSubscriptions(c.env.DB, user.userId);
    return c.json(success({
      subscriptions: rows.map(subscriptionItem),
      limit: CONTENT_SUBSCRIPTION.MAX_PER_USER,
    }));
  } catch (err) {
    console.error('List content subscriptions error:', err);
    return c.json(error('SERVER_ERROR', '获取订阅列表失败'), 500);
  }
});

/** 新建订阅：同类型同值重复提交时直接返回已有记录 */
followRoutes.post('/subscriptions', async (c) => {
  const user = c.get('user');

  try {
    const body = await c.req.json<{ kind?: unknown; value?: unknown; label?: unknown }>()
      .catch(() => ({} as Record<string, unknown>));
    if (!isSubscriptionKind(body.kind)) {
      return c.json(error('VALIDATION_ERROR', '订阅类型无效'), 400);
    }
    const value = typeof body.value === 'string' ? body.value.trim().slice(0, 50) : '';
    if (!value) return c.json(error('VALIDATION_ERROR', '请输入订阅内容'), 400);
    const label = typeof body.label === 'string' && body.label.trim()
      ? body.label.trim().slice(0, 60)
      : value;

    const existing = await findContentSubscription(c.env.DB, user.userId, body.kind, value);
    if (existing) {
      return c.json(success({ subscription: subscriptionItem(existing), alreadySubscribed: true }));
    }

    const count = await countContentSubscriptions(c.env.DB, user.userId);
    if (count >= CONTENT_SUBSCRIPTION.MAX_PER_USER) {
      return c.json(
        error('SUBSCRIPTION_LIMIT', `最多订阅 ${CONTENT_SUBSCRIPTION.MAX_PER_USER} 个内容`),
        400
      );
    }

    const now = Date.now();
    const id = generateId();
    await insertContentSubscription(c.env.DB, {
      id,
      userId: user.userId,
      kind: body.kind,
      value,
      label,
      now,
    });

    return c.json(success({
      subscription: {
        id,
        kind: body.kind,
        value,
        label,
        notifyInApp: true,
        createdAt: now,
        lastCheckedAt: now,
      },
    }));
  } catch (err) {
    console.error('Create content subscription error:', err);
    return c.json(error('SERVER_ERROR', '创建订阅失败'), 500);
  }
});

/** 切换某条订阅的站内提醒 */
followRoutes.patch('/subscriptions/:id', async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');

  try {
    const body = await c.req.json<{ notifyInApp?: unknown }>().catch(() => ({} as Record<string, unknown>));
    if (typeof body.notifyInApp !== 'boolean') {
      return c.json(error('VALIDATION_ERROR', '参数无效'), 400);
    }
    await updateContentSubscriptionNotify(c.env.DB, user.userId, id, body.notifyInApp);
    return c.json(success({ id, notifyInApp: body.notifyInApp }));
  } catch (err) {
    console.error('Update content subscription error:', err);
    return c.json(error('SERVER_ERROR', '更新订阅失败'), 500);
  }
});

/** 删除订阅 */
followRoutes.delete('/subscriptions/:id', async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');

  try {
    await deleteContentSubscription(c.env.DB, user.userId, id);
    return c.json(success({ id }));
  } catch (err) {
    console.error('Delete content subscription error:', err);
    return c.json(error('SERVER_ERROR', '删除订阅失败'), 500);
  }
});

// 只切换站内提醒；邮件提醒由通知偏好统一管理
followRoutes.patch('/:key{.+}', async (c) => {
  const user = c.get('user');
  const key = c.req.param('key');

  try {
    if (!KEY_PATTERN.test(key)) return c.json(error('VALIDATION_ERROR', '关注对象标识无效'), 400);
    const body = await c.req.json<{ notifyInApp?: unknown }>().catch(() => ({} as Record<string, unknown>));
    if (typeof body.notifyInApp !== 'boolean') {
      return c.json(error('VALIDATION_ERROR', '参数无效'), 400);
    }
    await updateFollowNotify(c.env.DB, user.userId, key, body.notifyInApp);
    return c.json(success({ key, notifyInApp: body.notifyInApp }));
  } catch (err) {
    console.error('Update follow error:', err);
    return c.json(error('SERVER_ERROR', '更新失败'), 500);
  }
});

followRoutes.delete('/:key{.+}', async (c) => {
  const user = c.get('user');
  const key = c.req.param('key');

  try {
    if (!KEY_PATTERN.test(key)) return c.json(error('VALIDATION_ERROR', '关注对象标识无效'), 400);
    await deleteFollow(c.env.DB, user.userId, key);
    return c.json(success({ key }));
  } catch (err) {
    console.error('Unfollow error:', err);
    return c.json(error('SERVER_ERROR', '取消关注失败'), 500);
  }
});

// 标记关注动态已读（之后发现的作品才算未读）
followRoutes.post('/viewed', async (c) => {
  const user = c.get('user');
  try {
    await markAllFollowsViewed(c.env.DB, user.userId, Date.now());
    return c.json(success({}));
  } catch (err) {
    console.error('Mark follows viewed error:', err);
    return c.json(error('SERVER_ERROR', '操作失败'), 500);
  }
});

const feedItem = (r: FollowFeedRow) => ({
  code: r.code,
  title: r.title,
  cover: r.cover ?? undefined,
  releaseDate: r.release_date ?? undefined,
  entityType: (r.entity_type || 'actress') as FollowEntityType,
  entityKey: r.entity_key,
  entityName: r.entity_name,
  // 兼容字段：历史前端只认识 actressKey/actressName
  actressKey: r.watch_key,
  actressName: r.entity_name,
  isUnread: r.first_detected_at > r.last_viewed_at,
});

// 关注动态：tab=new（已发售，新→旧）/ upcoming（未发售，近→远）
followRoutes.get('/feed', async (c) => {
  const user = c.get('user');

  try {
    const tab = c.req.query('tab') === 'upcoming' ? 'upcoming' : 'new';
    const page = Math.max(1, parseInt(c.req.query('page') || '1', 10) || 1);
    const pageSize = Math.min(FOLLOW.FEED_MAX_PAGE_SIZE, Math.max(1, parseInt(c.req.query('pageSize') || '10', 10) || 10));
    // "今天"由客户端传本地日期，避免服务端按 UTC 判断发售日偏一天
    const todayParam = c.req.query('today') || '';
    const today = /^\d{4}-\d{2}-\d{2}$/.test(todayParam)
      ? todayParam
      : new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);

    // upcoming 读 JavDB 同步表；new 读 JavBus 已发售作品表（由仓储按 tab 选择）
    // 可选：只看某个关注对象（女优/导演/制作商/发行商/系列/标签，实体筛选传 entity）
    const filterParam = (c.req.query('entity') || c.req.query('actress') || '').trim();
    const entityFilter = KEY_PATTERN.test(filterParam);

    const { items, total } = await listFollowFeed(c.env.DB, {
      userId: user.userId,
      tab,
      today,
      watchKey: entityFilter ? filterParam : null,
      page,
      pageSize,
    });

    return c.json(success({
      items: items.map(feedItem),
      total,
      page,
      pageSize,
    }));
  } catch (err) {
    console.error('Get follow feed error:', err);
    return c.json(error('SERVER_ERROR', '获取关注动态失败'), 500);
  }
});

// 关键词会拼进 LIKE，% / _ 必须转义后再使用
const escapeLike = (value: string): string => value.replace(/[\\%_]/g, (ch) => `\\${ch}`);

/**
 * 关键词集合搜索：在已关注的对象的作品集合里按关键词聚合相关作品。
 *
 * 与「按对象筛选」不同：这里不是过滤某一个关注对象，而是跨全部关注对象
 * 匹配对象名、番号、标题和本地库标签，并把同一番号聚合成一条（多个关注来源合并）。
 * GET /api/follows/search?q=&page=&pageSize=
 */
followRoutes.get('/search', async (c) => {
  const user = c.get('user');

  try {
    const q = (c.req.query('q') || '').trim().slice(0, 60);
    if (!q) return c.json(error('VALIDATION_ERROR', '请输入搜索关键词'), 400);

    const page = Math.max(1, parseInt(c.req.query('page') || '1', 10) || 1);
    const pageSize = Math.min(FOLLOW.FEED_MAX_PAGE_SIZE, Math.max(1, parseInt(c.req.query('pageSize') || '10', 10) || 10));
    const pattern = `%${escapeLike(q)}%`;

    const { items, total } = await searchFollowFeed(c.env.DB, {
      userId: user.userId,
      pattern,
      page,
      pageSize,
    });

    return c.json(success({
      q,
      items: items.map((r: FollowSearchRow) => ({
        code: r.code,
        title: r.title,
        cover: r.cover ?? undefined,
        releaseDate: r.release_date ?? undefined,
        entityType: (r.entity_type || 'actress') as FollowEntityType,
        entityKey: r.entity_key,
        entityNames: (r.entity_names || '').split(',').filter(Boolean),
        isUnread: r.is_unread === 1,
      })),
      total,
      page,
      pageSize,
    }));
  } catch (err) {
    console.error('Search follow feed error:', err);
    return c.json(error('SERVER_ERROR', '搜索关注动态失败'), 500);
  }
});
