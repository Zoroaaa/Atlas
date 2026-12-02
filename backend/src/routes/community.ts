/**
 * 社区路由：帖子、标签、评论、点赞收藏、举报与个人统计。
 *
 * 约束：所有请求先过 authMiddleware 与社区开关；写操作统一走 enforceWriteLimit 限流。
 */
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { Env } from '@/types';
import { success, error, generateId } from '@/utils';
import { authMiddleware, checkIsAdmin } from '@/middleware/auth';
import { checkMultiLevelRateLimit, type MultiLevelLimit } from '@/utils/rate-limit';
import { validateBody, schemas } from '@/validation';
import { emitNotification } from '@/services/notification-service';
import { ConfigService } from '@/services';
import { findUsernameById } from '@/repositories/user-repository';
import { DB_CONFIG_KEYS } from '@/constants';
import {
  listActiveTags,
  findTagIdByName,
  insertTag,
  findTagById,
  findDuplicateTagName,
  updateTagFields,
  countPostsByTagPattern,
  deleteTag,
  listUserPosts,
  listFavoritePosts,
  listPosts,
  getAuthorProfile,
  findPostWithUserById,
  incrementPostViewCount,
  recordPostViewIfNeeded,
  findPostInteractionState,
  insertPost,
  findPostById,
  updatePostFields,
  findPostOwnerId,
  findPostNotificationTarget,
  postExists,
  activePostExists,
  deletePost,
  updatePostStatus,
  findPostLike,
  insertPostLike,
  deletePostLikeById,
  countPostComments,
  listPostComments,
  insertComment,
  findCommentById,
  deleteComment,
  findPendingReport,
  insertReport,
  getUserCommunityStats,
  listUserRecentPosts,
  replacePostTagName,
  deleteNotificationsForPost,
  deleteNotificationsForComment,
} from '@/repositories/community-repository';

export const communityRoutes = new Hono<{ Bindings: Env }>();

// tags 列存的是 JSON 数组字符串，标签名中的 % / _ 会破坏 LIKE 匹配，必须转义
const escapeLike = (v: string) => v.replace(/[\\%_]/g, (m) => '\\' + m);

/** 浏览量去重窗口：同一用户对同一帖子 24 小时内只计一次 */
const POST_VIEW_DEDUP_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * 社区写操作限流：社区是唯一允许普通用户写入大量内容的入口，
 * 没有限流时单账号即可批量刷帖/刷评/刷互动，直接消耗 D1 存储与读写配额。
 * 互动类阈值放宽，因为点赞/收藏是高频正常行为；发帖/评论按真实使用节奏收紧。
 */
const COMMUNITY_WRITE_LIMITS = {
  postCreate: [
    { windowMs: 60_000, maxRequests: 6, label: '每分钟' },
    { windowMs: 3_600_000, maxRequests: 30, label: '每小时' },
    { windowMs: 86_400_000, maxRequests: 100, label: '每天' },
  ],
  contentEdit: [
    { windowMs: 60_000, maxRequests: 20, label: '每分钟' },
    { windowMs: 86_400_000, maxRequests: 500, label: '每天' },
  ],
  comment: [
    { windowMs: 60_000, maxRequests: 10, label: '每分钟' },
    { windowMs: 3_600_000, maxRequests: 60, label: '每小时' },
    { windowMs: 86_400_000, maxRequests: 300, label: '每天' },
  ],
  interaction: [
    { windowMs: 60_000, maxRequests: 30, label: '每分钟' },
    { windowMs: 86_400_000, maxRequests: 1000, label: '每天' },
  ],
  report: [
    { windowMs: 60_000, maxRequests: 6, label: '每分钟' },
    { windowMs: 86_400_000, maxRequests: 30, label: '每天' },
  ],
  tagWrite: [
    { windowMs: 60_000, maxRequests: 5, label: '每分钟' },
    { windowMs: 86_400_000, maxRequests: 50, label: '每天' },
  ],
} satisfies Record<string, MultiLevelLimit[]>;

/** 按 用户 + 动作 维度限流；管理员不受限（与搜索接口一致）。返回响应表示已拦截 */
async function enforceWriteLimit(
  c: Context<{ Bindings: Env }>,
  action: keyof typeof COMMUNITY_WRITE_LIMITS,
) {
  const user = c.get('user');
  if (await checkIsAdmin(c)) return null;

  const result = await checkMultiLevelRateLimit(
    c.env.DB,
    `community:${action}:${user.userId}`,
    COMMUNITY_WRITE_LIMITS[action],
  );
  if (result.allowed) return null;

  if (result.retryAfter) c.header('Retry-After', String(result.retryAfter));
  return c.json(error('RATE_LIMITED', result.message || '操作过于频繁，请稍后再试'), 429);
}

communityRoutes.use('*', authMiddleware);

// 社区开关：关闭时普通用户不可用，管理员仍可进入管理/清理
communityRoutes.use('*', async (c, next) => {
  const enabled = await new ConfigService(c.env).getBoolean(DB_CONFIG_KEYS.COMMUNITY_ENABLED, true);
  if (!enabled && !(await checkIsAdmin(c))) {
    return c.json(error('FORBIDDEN', '社区功能未开启'), 403);
  }
  await next();
});

// ── 标签管理 ─────────────────────────────────────────────

/** 获取所有活跃标签 */
communityRoutes.get('/tags', async (c) => {
  try {
    const tags = await listActiveTags(c.env.DB);

    return c.json(success(
      tags.map(t => ({
        id: t.id,
        tagName: t.tag_name,
        tagDescription: t.tag_description,
        tagColor: t.tag_color,
        isActive: !!t.tag_active,
        createdAt: t.created_at,
        createdBy: t.created_by,
        postsCount: (t.posts_count as number) || 0,
      }))
    ));
  } catch (err) {
    console.error('Get tags error:', err);
    return c.json(error('SERVER_ERROR', '获取标签失败'), 500);
  }
});

/** 创建标签 */
communityRoutes.post('/tags', validateBody(schemas.community.createTag), async (c) => {
  const limited = await enforceWriteLimit(c, 'tagWrite');
  if (limited) return limited;

  const user = c.get('user');
  const body = c.get('validatedBody') as z.infer<typeof schemas.community.createTag>;
  const { name, description, color } = body;

  if (name.trim().length === 0) {
    return c.json(error('VALIDATION_ERROR', '标签名称不能为空'), 400);
  }

  try {
    const existing = await findTagIdByName(c.env.DB, name.trim());

    if (existing) {
      return c.json(error('DUPLICATE_ERROR', '标签已存在'), 400);
    }

    const id = generateId();
    const now = Date.now();

    await insertTag(c.env.DB, {
      id,
      name: name.trim(),
      description: description || null,
      color: color || '#3b82f6',
      createdBy: user.userId,
      now,
    });

    return c.json(success({
      id,
      tagName: name.trim(),
      tagDescription: description || null,
      tagColor: color || '#3b82f6',
      isActive: true,
      createdAt: now,
      createdBy: user.userId,
    }, '创建成功'));
  } catch (err) {
    console.error('Create tag error:', err);
    return c.json(error('SERVER_ERROR', '创建失败'), 500);
  }
});

/** 更新标签 */
communityRoutes.put('/tags/:id', validateBody(schemas.community.updateTag), async (c) => {
  const limited = await enforceWriteLimit(c, 'tagWrite');
  if (limited) return limited;

  const user = c.get('user');
  const tagId = c.req.param('id');
  const body = c.get('validatedBody') as z.infer<typeof schemas.community.updateTag>;
  const { name, description, color, isActive } = body;

  try {
    const existingTag = await findTagById(c.env.DB, tagId);

    if (!existingTag) {
      return c.json(error('NOT_FOUND', '标签不存在'), 404);
    }

    if (existingTag.created_by !== user.userId && !await checkIsAdmin(c)) {
      return c.json(error('FORBIDDEN', '无权修改此标签'), 403);
    }

    if (name !== undefined) {
      const trimmedName = name.trim();
      if (trimmedName.length < 2 || trimmedName.length > 20) {
        return c.json(error('VALIDATION_ERROR', '标签名称长度必须在2-20个字符之间'), 400);
      }

      const duplicateTag = await findDuplicateTagName(c.env.DB, { name: trimmedName, excludeId: tagId });

      if (duplicateTag) {
        return c.json(error('DUPLICATE_ERROR', '标签名称已存在'), 400);
      }
    }

    const updates: string[] = [];
    const params: (string | number | boolean | null)[] = [];

    if (name !== undefined && name.trim() !== existingTag.tag_name) {
      updates.push('tag_name = ?');
      params.push(name.trim());
    }

    if (description !== undefined) {
      updates.push('tag_description = ?');
      params.push(description?.trim() || null);
    }

    if (color !== undefined) {
      updates.push('tag_color = ?');
      params.push(color);
    }

    if (isActive !== undefined) {
      updates.push('tag_active = ?');
      params.push(isActive ? 1 : 0);
    }

    if (updates.length === 0) {
      return c.json(error('VALIDATION_ERROR', '没有需要更新的内容'), 400);
    }

    updates.push('updated_at = ?');
    params.push(Date.now());
    params.push(tagId);

    await updateTagFields(c.env.DB, { updates, params });

    // 帖子 tags 以 JSON 名称数组存储，重命名时同步替换，避免历史帖子失去标签
    if (name !== undefined && name.trim() !== existingTag.tag_name) {
      await replacePostTagName(c.env.DB, {
        oldTagJson: JSON.stringify(existingTag.tag_name),
        newTagJson: JSON.stringify(name.trim()),
        pattern: `%${escapeLike(JSON.stringify(existingTag.tag_name))}%`,
        now: Date.now(),
      });
    }

    return c.json(success({
      tagId,
      updatedFields: Object.keys(body),
    }, '标签更新成功'));
  } catch (err) {
    console.error('Update tag error:', err);
    return c.json(error('SERVER_ERROR', '更新标签失败'), 500);
  }
});

/** 删除标签 */
communityRoutes.delete('/tags/:id', async (c) => {
  const limited = await enforceWriteLimit(c, 'tagWrite');
  if (limited) return limited;

  const user = c.get('user');
  const tagId = c.req.param('id');

  try {
    const existingTag = await findTagById(c.env.DB, tagId);

    if (!existingTag) {
      return c.json(error('NOT_FOUND', '标签不存在'), 404);
    }

    if (existingTag.created_by !== user.userId && !await checkIsAdmin(c)) {
      return c.json(error('FORBIDDEN', '无权删除此标签'), 403);
    }

    // 检查是否有帖子使用该标签
    const usageCount = await countPostsByTagPattern(c.env.DB, `%${escapeLike(JSON.stringify(existingTag.tag_name))}%`);

    if (usageCount > 0) {
      return c.json(error('VALIDATION_ERROR', '不能删除正在使用的标签'), 400);
    }

    await deleteTag(c.env.DB, tagId);

    return c.json(success({ deletedId: tagId }, '标签删除成功'));
  } catch (err) {
    console.error('Delete tag error:', err);
    return c.json(error('SERVER_ERROR', '删除标签失败'), 500);
  }
});

// ── 个人中心（必须注册在 /posts/:id 之前，否则会被动态路由抢先匹配） ─────

/** 我的帖子 */
communityRoutes.get('/posts/my-posts', async (c) => {
  const user = c.get('user');
  const page = Math.max(1, parseInt(c.req.query('page') || '1'));
  const pageSize = Math.min(50, Math.max(1, parseInt(c.req.query('pageSize') || '20')));
  const status = c.req.query('status');

  try {
    const statusFilter = status && ['active', 'hidden'].includes(status) ? status : null;

    const { total, rows } = await listUserPosts(c.env.DB, {
      userId: user.userId,
      status: statusFilter,
      limit: pageSize,
      offset: (page - 1) * pageSize,
    });

    return c.json(success({
      items: rows.map(p => ({
        id: p.id,
        userId: p.user_id,
        postType: p.post_type,
        title: p.title,
        coverImage: p.cover_image,
        contentData: p.content_data,
        caption: p.caption,
        tags: typeof p.tags === 'string' ? JSON.parse(p.tags as string) : p.tags,
        viewCount: p.view_count,
        likeCount: p.like_count,
        commentCount: p.comment_count,
        favoriteCount: p.favorite_count,
        status: p.status,
        createdAt: p.created_at,
        updatedAt: p.updated_at,
      })),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    }));
  } catch (err) {
    console.error('Get my posts error:', err);
    return c.json(error('SERVER_ERROR', '获取我的帖子失败'), 500);
  }
});

/** 我的收藏 */
communityRoutes.get('/posts/my-favorites', async (c) => {
  const user = c.get('user');
  const page = Math.max(1, parseInt(c.req.query('page') || '1'));
  const pageSize = Math.min(50, Math.max(1, parseInt(c.req.query('pageSize') || '20')));

  try {
    const { total, rows } = await listFavoritePosts(c.env.DB, {
      userId: user.userId,
      limit: pageSize,
      offset: (page - 1) * pageSize,
    });

    return c.json(success({
      items: rows.map(p => ({
        id: p.id,
        userId: p.user_id,
        userName: p.userName,
        postType: p.post_type,
        title: p.title,
        coverImage: p.cover_image,
        contentData: p.content_data,
        caption: p.caption,
        tags: typeof p.tags === 'string' ? JSON.parse(p.tags as string) : p.tags,
        viewCount: p.view_count,
        likeCount: p.like_count,
        commentCount: p.comment_count,
        favoriteCount: p.favorite_count,
        status: p.status,
        createdAt: p.created_at,
        updatedAt: p.updated_at,
        isFavorited: true,
      })),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    }));
  } catch (err) {
    console.error('Get my favorites error:', err);
    return c.json(error('SERVER_ERROR', '获取收藏失败'), 500);
  }
});

/** 作者主页：只读作者信息与活跃帖子列表（不新增关注关系，避免污染实体关注体系） */
communityRoutes.get('/author/:userId', async (c) => {
  const user = c.get('user');
  const authorId = c.req.param('userId');
  const page = Math.max(1, parseInt(c.req.query('page') || '1'));
  const pageSize = Math.min(50, Math.max(1, parseInt(c.req.query('pageSize') || '20')));

  try {
    const author = await getAuthorProfile(c.env.DB, authorId);
    if (!author) {
      return c.json(error('NOT_FOUND', '用户不存在'), 404);
    }
    const { total, rows, likedPostIds, favoritedPostIds } = await listPosts(c.env.DB, {
      userId: user.userId,
      status: 'active',
      authorId,
      sort: 'latest',
      page,
      pageSize,
    });
    const likedSet = new Set(likedPostIds);
    const favoritedSet = new Set(favoritedPostIds);

    const items = rows.map((p) => ({
      id: p.id,
      userId: p.user_id,
      userName: p.userName,
      postType: p.post_type,
      title: p.title,
      coverImage: p.cover_image,
      caption: p.caption,
      tags: typeof p.tags === 'string' ? JSON.parse(p.tags as string) : p.tags,
      viewCount: p.view_count,
      likeCount: p.like_count,
      commentCount: p.comment_count,
      favoriteCount: p.favorite_count,
      createdAt: p.created_at,
      isLiked: likedSet.has(p.id as string),
      isFavorited: favoritedSet.has(p.id as string),
    }));

    return c.json(success({ author, items, total, page, pageSize }));
  } catch (err) {
    console.error('Get author profile error:', err);
    return c.json(error('SERVER_ERROR', '获取作者主页失败'), 500);
  }
});

// ── 帖子管理 ─────────────────────────────────────────────

/** 获取帖子列表 */
communityRoutes.get('/posts', async (c) => {
  const user = c.get('user');
  const page = Math.max(1, parseInt(c.req.query('page') || '1'));
  const pageSize = Math.min(50, Math.max(1, parseInt(c.req.query('pageSize') || '20')));
  const postType = c.req.query('postType') as string;
  const tags = c.req.query('tags');
  const sort = c.req.query('sort') || 'latest';
  const search = c.req.query('search');
  const isAdmin = await checkIsAdmin(c);
  // 普通用户被强制限定为 active；只有管理员能显式查询 hidden，用于审核
  const status = isAdmin ? (c.req.query('status') || 'active') : 'active';

  try {
    const { total, rows, likedPostIds, favoritedPostIds } = await listPosts(c.env.DB, {
      userId: user.userId,
      status,
      postType,
      tags,
      search,
      sort,
      page,
      pageSize,
    });

    const likedSet = new Set(likedPostIds);
    const favoritedSet = new Set(favoritedPostIds);

    const items = rows.map(p => ({
      id: p.id,
      userId: p.user_id,
      userName: p.userName,
      postType: p.post_type,
      title: p.title,
      coverImage: p.cover_image,
      contentData: p.content_data,
      caption: p.caption,
      tags: typeof p.tags === 'string' ? JSON.parse(p.tags as string) : p.tags,
      viewCount: p.view_count,
      likeCount: p.like_count,
      commentCount: p.comment_count,
      favoriteCount: p.favorite_count,
      status: p.status,
      createdAt: p.created_at,
      updatedAt: p.updated_at,
      isLiked: likedSet.has(p.id as string),
      isFavorited: favoritedSet.has(p.id as string),
    }));

    return c.json(success({
      items,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    }));
  } catch (err) {
    console.error('Get posts error:', err);
    return c.json(error('SERVER_ERROR', '获取帖子列表失败'), 500);
  }
});

/** 获取帖子详情 */
communityRoutes.get('/posts/:id', async (c) => {
  const user = c.get('user');
  const postId = c.req.param('id');

  try {
    const post = await findPostWithUserById(c.env.DB, postId);

    if (!post) {
      return c.json(error('NOT_FOUND', '帖子不存在'), 404);
    }

    if (post.status !== 'active' && post.user_id !== user.userId && !await checkIsAdmin(c)) {
      // 隐藏帖子对非作者、非管理员统一返回 404，避免暴露帖子是否存在
      return c.json(error('NOT_FOUND', '帖子不存在'), 404);
    }

    // 增加浏览量（作者本人访问不计数；同一用户 24 小时内对同一帖子只计一次）
    const isSelfView = post.user_id === user.userId;
    let viewCount = post.view_count as number;
    if (!isSelfView) {
      const counted = await recordPostViewIfNeeded(c.env.DB, {
        userId: user.userId,
        postId,
        now: Date.now(),
        windowMs: POST_VIEW_DEDUP_WINDOW_MS,
      });
      if (counted) {
        await incrementPostViewCount(c.env.DB, postId);
        viewCount += 1;
      }
    }

    // 列表接口会批量带出互动状态，详情页只有单条，单独查一次
    const interaction = await findPostInteractionState(c.env.DB, { postId, userId: user.userId });

    return c.json(success({
      id: post.id,
      userId: post.user_id,
      userName: post.userName,
      postType: post.post_type,
      title: post.title,
      coverImage: post.cover_image,
      contentData: post.content_data,
      caption: post.caption,
      tags: typeof post.tags === 'string' ? JSON.parse(post.tags) : post.tags,
      viewCount,
      likeCount: post.like_count,
      commentCount: post.comment_count,
      favoriteCount: post.favorite_count,
      status: post.status,
      createdAt: post.created_at,
      updatedAt: post.updated_at,
      isLiked: interaction.liked,
      isFavorited: interaction.favorited,
    }));
  } catch (err) {
    console.error('Get post detail error:', err);
    return c.json(error('SERVER_ERROR', '获取帖子详情失败'), 500);
  }
});

/** 创建帖子 */
communityRoutes.post('/posts', validateBody(schemas.community.createPost), async (c) => {
  const limited = await enforceWriteLimit(c, 'postCreate');
  if (limited) return limited;

  const user = c.get('user');
  const body = c.get('validatedBody') as z.infer<typeof schemas.community.createPost>;
  const { postType, title, coverImage, contentData, caption, tags } = body;

  if (title.trim().length === 0) {
    return c.json(error('VALIDATION_ERROR', '标题不能为空'), 400);
  }

  try {
    const id = generateId();
    const now = Date.now();
    const contentDataStr = typeof contentData === 'string' ? contentData : JSON.stringify(contentData);

    // 用户统计读取时聚合，这里只落帖子行，不维护冗余计数
    await insertPost(c.env.DB, {
      id,
      userId: user.userId,
      postType,
      title: title.trim(),
      coverImage,
      contentData: contentDataStr,
      caption: caption?.trim() || '',
      tags: JSON.stringify(tags || []),
      now,
    });

    // 列表会把响应直接插到头部：必须带 userName，否则前端短暂显示「匿名」
    const username = await findUsernameById(c.env.DB, user.userId);

    return c.json(success({
      id,
      userId: user.userId,
      userName: username,
      postType,
      title: title.trim(),
      coverImage,
      contentData: contentDataStr,
      caption: caption?.trim() || '',
      tags: tags || [],
      status: 'active' as const,
      viewCount: 0,
      likeCount: 0,
      commentCount: 0,
      favoriteCount: 0,
      createdAt: now,
      updatedAt: now,
    }, '发布成功'));
  } catch (err) {
    console.error('Create post error:', err);
    return c.json(error('SERVER_ERROR', '发布失败，请稍后重试'), 500);
  }
});

/** 更新帖子（仅 caption 和 tags） */
communityRoutes.put('/posts/:id', validateBody(schemas.community.updatePost), async (c) => {
  const limited = await enforceWriteLimit(c, 'contentEdit');
  if (limited) return limited;

  const user = c.get('user');
  const postId = c.req.param('id');
  const body = c.get('validatedBody') as z.infer<typeof schemas.community.updatePost>;

  try {
    const post = await findPostById(c.env.DB, postId);

    if (!post) {
      return c.json(error('NOT_FOUND', '帖子不存在'), 404);
    }

    if (post.user_id !== user.userId) {
      return c.json(error('FORBIDDEN', '无权编辑此帖子'), 403);
    }

    const updates: string[] = [];
    const params: (string | number)[] = [];

    if (body.caption !== undefined) {
      updates.push('caption = ?');
      params.push(body.caption?.trim() || '');
    }

    if (body.tags !== undefined) {
      updates.push('tags = ?');
      params.push(JSON.stringify(body.tags || []));
    }

    if (updates.length === 0) {
      return c.json(error('VALIDATION_ERROR', '没有需要更新的内容'), 400);
    }

    updates.push('updated_at = ?');
    params.push(Date.now());
    params.push(postId);

    await updatePostFields(c.env.DB, { updates, params });

    return c.json(success({ postId, updatedFields: Object.keys(body) }, '更新成功'));
  } catch (err) {
    console.error('Update post error:', err);
    return c.json(error('SERVER_ERROR', '更新失败'), 500);
  }
});

/** 删除帖子（仅作者） */
communityRoutes.delete('/posts/:id', async (c) => {
  const limited = await enforceWriteLimit(c, 'contentEdit');
  if (limited) return limited;

  const user = c.get('user');
  const postId = c.req.param('id');

  try {
    const post = await findPostOwnerId(c.env.DB, postId);

    if (!post) {
      return c.json(error('NOT_FOUND', '帖子不存在'), 404);
    }

    if (post.user_id !== user.userId) {
      return c.json(error('FORBIDDEN', '无权删除此帖子'), 403);
    }

    await deletePost(c.env.DB, postId);

    // 清理指向该帖子的通知：否则收件箱里的点赞/评论/收藏提醒点击后 404
    await deleteNotificationsForPost(c.env.DB, postId);

    return c.json(success(null, '删除成功'));
  } catch (err) {
    console.error('Delete post error:', err);
    return c.json(error('SERVER_ERROR', '删除失败'), 500);
  }
});

/** 更新帖子状态（管理员） */
communityRoutes.put('/posts/:id/status', validateBody(schemas.community.updatePostStatus), async (c) => {
  const postId = c.req.param('id');
  const body = c.get('validatedBody') as z.infer<typeof schemas.community.updatePostStatus>;
  const { status } = body;

  if (!await checkIsAdmin(c)) {
    return c.json(error('FORBIDDEN', '需要管理员权限'), 403);
  }

  try {
    const exists = await postExists(c.env.DB, postId);

    if (!exists) {
      return c.json(error('NOT_FOUND', '帖子不存在'), 404);
    }

    await updatePostStatus(c.env.DB, { postId, status, now: Date.now() });

    return c.json(success({ postId, status }, '状态更新成功'));
  } catch (err) {
    console.error('Update post status error:', err);
    return c.json(error('SERVER_ERROR', '更新状态失败'), 500);
  }
});

// ── 互动功能：点赞 / 收藏（切换语义） ─────────────────────

/** 点赞/取消点赞 */
communityRoutes.post('/posts/:id/like', async (c) => {
  const limited = await enforceWriteLimit(c, 'interaction');
  if (limited) return limited;

  const user = c.get('user');
  const postId = c.req.param('id');

  try {
    const exists = await activePostExists(c.env.DB, postId);

    if (!exists) {
      return c.json(error('NOT_FOUND', '帖子不存在或已下架'), 404);
    }

    const existing = await findPostLike(c.env.DB, { postId, userId: user.userId, likeType: 'like' });

    if (existing) {
      // 取消点赞 — 触发器自动减少计数
      await deletePostLikeById(c.env.DB, existing.id);
      return c.json(success({ liked: false }, '取消点赞'));
    } else {
      // 点赞 — 触发器自动增加计数；并发双击时第二条插入会被 UNIQUE 吞掉，直接按已点赞返回
      const likeId = generateId();
      const inserted = await insertPostLike(c.env.DB, { id: likeId, postId, userId: user.userId, likeType: 'like', now: Date.now() });
      if (!inserted) {
        return c.json(success({ liked: true }, '已点赞'));
      }
      const target = await findPostNotificationTarget(c.env.DB, postId);
      if (target && target.user_id !== user.userId) {
        await emitNotification(c.env.DB, {
          env: c.env,
          userId: target.user_id,
          type: 'community.like',
          title: `${user.username} 点赞了你的帖子`,
          body: target.title,
          payload: { postId, postTitle: target.title, actorName: user.username },
          dedupKey: `community_like:${likeId}`,
        }).catch((err) => console.error('Emit like notification error:', err));
      }
      return c.json(success({ liked: true }, '点赞成功'));
    }
  } catch (err) {
    console.error('Like post error:', err);
    return c.json(error('SERVER_ERROR', '操作失败'), 500);
  }
});

/** 收藏/取消收藏 */
communityRoutes.post('/posts/:id/favorite', async (c) => {
  const limited = await enforceWriteLimit(c, 'interaction');
  if (limited) return limited;

  const user = c.get('user');
  const postId = c.req.param('id');

  try {
    const exists = await activePostExists(c.env.DB, postId);

    if (!exists) {
      return c.json(error('NOT_FOUND', '帖子不存在或已下架'), 404);
    }

    // 收藏与点赞共用 post_likes 表，靠 like_type 区分
    const existing = await findPostLike(c.env.DB, { postId, userId: user.userId, likeType: 'favorite' });

    if (existing) {
      await deletePostLikeById(c.env.DB, existing.id);
      return c.json(success({ favorited: false }, '取消收藏'));
    } else {
      const favId = generateId();
      // 并发双击时第二条插入会被 UNIQUE 吞掉，直接按已收藏返回
      const favInserted = await insertPostLike(c.env.DB, { id: favId, postId, userId: user.userId, likeType: 'favorite', now: Date.now() });
      if (!favInserted) {
        return c.json(success({ favorited: true }, '已收藏'));
      }
      const target = await findPostNotificationTarget(c.env.DB, postId);
      if (target && target.user_id !== user.userId) {
        await emitNotification(c.env.DB, {
          env: c.env,
          userId: target.user_id,
          type: 'community.favorite',
          title: `${user.username} 收藏了你的帖子`,
          body: target.title,
          payload: { postId, postTitle: target.title, actorName: user.username },
          dedupKey: `community_favorite:${favId}`,
        }).catch((err) => console.error('Emit favorite notification error:', err));
      }
      return c.json(success({ favorited: true }, '收藏成功'));
    }
  } catch (err) {
    console.error('Favorite post error:', err);
    return c.json(error('SERVER_ERROR', '操作失败'), 500);
  }
});

// ── 评论功能 ─────────────────────────────────────────────

/** 获取帖子评论列表 */
communityRoutes.get('/posts/:id/comments', async (c) => {
  const postId = c.req.param('id');
  const page = Math.max(1, parseInt(c.req.query('page') || '1'));
  const pageSize = Math.min(50, Math.max(1, parseInt(c.req.query('pageSize') || '20')));

  try {
    const postExistsFlag = await activePostExists(c.env.DB, postId);

    if (!postExistsFlag) {
      return c.json(error('NOT_FOUND', '帖子不存在或已下架'), 404);
    }

    const total = await countPostComments(c.env.DB, postId);

    const comments = await listPostComments(c.env.DB, {
      postId,
      limit: pageSize,
      offset: (page - 1) * pageSize,
    });

    return c.json(success({
      items: comments.map(cm => ({
        id: cm.id,
        postId: cm.post_id,
        userId: cm.user_id,
        userName: cm.userName,
        content: cm.content,
        createdAt: cm.created_at,
        updatedAt: cm.updated_at,
      })),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    }));
  } catch (err) {
    console.error('Get comments error:', err);
    return c.json(error('SERVER_ERROR', '获取评论失败'), 500);
  }
});

/** 发表评论 */
communityRoutes.post('/comments', validateBody(schemas.community.createComment), async (c) => {
  const limited = await enforceWriteLimit(c, 'comment');
  if (limited) return limited;

  const user = c.get('user');
  const body = c.get('validatedBody') as z.infer<typeof schemas.community.createComment>;
  const { postId, content } = body;

  if (content.trim().length === 0) {
    return c.json(error('VALIDATION_ERROR', '评论内容不能为空'), 400);
  }
  if (content.trim().length > 1000) {
    return c.json(error('VALIDATION_ERROR', '评论内容最多1000个字符'), 400);
  }

  try {
    const postExistsFlag = await activePostExists(c.env.DB, postId);

    if (!postExistsFlag) {
      return c.json(error('NOT_FOUND', '帖子不存在或已下架'), 404);
    }

    const id = generateId();
    const now = Date.now();

    await insertComment(c.env.DB, { id, postId, userId: user.userId, content: content.trim(), now });

    const target = await findPostNotificationTarget(c.env.DB, postId);
    if (target && target.user_id !== user.userId) {
      const excerpt = content.trim().slice(0, 100);
      await emitNotification(c.env.DB, {
        userId: target.user_id,
        type: 'community.comment',
        title: `${user.username} 评论了你的帖子`,
        body: excerpt,
        payload: { postId, postTitle: target.title, actorName: user.username, comment: excerpt, commentId: id },
        dedupKey: `community_comment:${id}`,
      }).catch((err) => console.error('Emit comment notification error:', err));
    }

    return c.json(success({
      id,
      postId,
      userId: user.userId,
      content: content.trim(),
      createdAt: now,
      updatedAt: now,
    }, '评论成功'));
  } catch (err) {
    console.error('Create comment error:', err);
    return c.json(error('SERVER_ERROR', '评论失败'), 500);
  }
});

/** 删除评论（作者或管理员） */
communityRoutes.delete('/comments/:id', async (c) => {
  const limited = await enforceWriteLimit(c, 'contentEdit');
  if (limited) return limited;

  const user = c.get('user');
  const commentId = c.req.param('id');

  try {
    const comment = await findCommentById(c.env.DB, commentId);

    if (!comment) {
      return c.json(error('NOT_FOUND', '评论不存在'), 404);
    }

    const isAdmin = await checkIsAdmin(c);
    if (comment.user_id !== user.userId && !isAdmin) {
      return c.json(error('FORBIDDEN', '无权删除此评论'), 403);
    }

    await deleteComment(c.env.DB, commentId);

    // 清理该评论触发的通知（payload 里带 commentId）
    await deleteNotificationsForComment(c.env.DB, commentId);

    return c.json(success(null, '删除成功'));
  } catch (err) {
    console.error('Delete comment error:', err);
    return c.json(error('SERVER_ERROR', '删除失败'), 500);
  }
});

// ── 举报功能 ─────────────────────────────────────────────

/** 举报帖子 */
communityRoutes.post('/posts/:id/report', validateBody(schemas.community.reportPost), async (c) => {
  const limited = await enforceWriteLimit(c, 'report');
  if (limited) return limited;

  const user = c.get('user');
  const postId = c.req.param('id');
  const body = c.get('validatedBody') as z.infer<typeof schemas.community.reportPost>;
  const { reason, details } = body;

  if (reason.trim().length === 0) {
    return c.json(error('VALIDATION_ERROR', '请提供举报原因'), 400);
  }

  try {
    const postExistsFlag = await activePostExists(c.env.DB, postId);

    if (!postExistsFlag) {
      return c.json(error('NOT_FOUND', '帖子不存在或已下架'), 404);
    }

    // 去重只针对 pending 状态的举报，已处理过的帖子允许再次举报
    const existingReport = await findPendingReport(c.env.DB, { postId, userId: user.userId });

    if (existingReport) {
      return c.json(error('DUPLICATE_ERROR', '您已举报过该帖子，请等待处理结果'), 400);
    }

    const reportId = generateId();
    const now = Date.now();

    await insertReport(c.env.DB, {
      id: reportId,
      postId,
      userId: user.userId,
      reason: reason.trim(),
      details: details?.trim() || null,
      now,
    });

    return c.json(success({ reportId }, '举报已提交，感谢您的反馈'));
  } catch (err) {
    console.error('Report post error:', err);
    return c.json(error('SERVER_ERROR', '举报失败'), 500);
  }
});

// ── 统计 ─────────────────────────────────────────────────

/** 当前用户统计（读时聚合，口径：仅统计 active 帖子与其收到的互动） */
communityRoutes.get('/user-stats', async (c) => {
  const user = c.get('user');

  try {
    const stats = await getUserCommunityStats(c.env.DB, user.userId);

    const recentPosts = await listUserRecentPosts(c.env.DB, { userId: user.userId, limit: 5 });

    return c.json(success({
      postsCount: stats.posts_count,
      likesReceived: stats.likes_received,
      favoritesReceived: stats.favorites_received,
      commentsCount: stats.comments_count,
      recentPosts: recentPosts.map(p => ({
        id: p.id,
        userId: p.user_id,
        postType: p.post_type,
        title: p.title,
        coverImage: p.cover_image,
        caption: p.caption,
        tags: typeof p.tags === 'string' ? JSON.parse(p.tags as string) : p.tags,
        viewCount: p.view_count,
        likeCount: p.like_count,
        commentCount: p.comment_count,
        favoriteCount: p.favorite_count,
        status: p.status,
        createdAt: p.created_at,
        updatedAt: p.updated_at,
      })),
    }));
  } catch (err) {
    console.error('Get user stats error:', err);
    return c.json(error('SERVER_ERROR', '获取用户统计失败'), 500);
  }
});
