/**
 * 社区数据访问层：community_tags / community_posts / community_comments /
 * community_likes / community_reports / community_post_views 的 SQL 读写。
 *
 * 用户社区统计在读取时从源表聚合；多语句原子操作统一走 db.batch，拆开会丢失原子性。
 */
import { cached, invalidateCache } from '@/utils/cache';
import { escapeLikePattern } from '@/utils/sql';

/** 帖子行（community_posts 查询结果；联表查询时可附带作者 username） */
export type CommunityPostRow = Record<string, unknown> & { userName?: string | null };

/** 评论行（community_comments 查询结果；联表查询时附带作者 username） */
export type CommunityCommentRow = Record<string, unknown> & { userName?: string | null };

/** SQL 绑定值 */
type SqlValue = string | number | boolean | null;

// ── community_tags ──────────────────────────────────────────────────

/**
 * 查询所有活跃标签（附带使用该标签的活跃帖子数）
 *
 * 帖子 tags 为 JSON 数组，先一次性 json_each 聚合出各标签计数，再 LEFT JOIN 标签表；
 * 避免对每个标签各扫一遍活跃帖子（O(标签数 × 帖子数)）。
 * 结果做 60s 进程内缓存，标签增删改时主动失效。
 */
export async function listActiveTags(db: D1Database): Promise<Array<Record<string, unknown>>> {
  return cached('community:active-tags', 60_000, async () => {
    // 历史数据可能不是合法 JSON 数组，先用 json_valid 兜底成 '[]'，否则 json_each 会直接报错
    const rows = await db
      .prepare(
        `SELECT t.*, COALESCE(c.cnt, 0) AS posts_count
         FROM community_tags t
         LEFT JOIN (
           SELECT j.value AS tag_name, COUNT(*) AS cnt
           FROM community_posts p,
                json_each(CASE WHEN json_valid(p.tags) AND json_type(p.tags) = 'array' THEN p.tags ELSE '[]' END) j
           WHERE p.status = 'active' AND j.value != ''
           GROUP BY j.value
         ) c ON c.tag_name = t.tag_name
         WHERE t.tag_active = 1
         ORDER BY t.tag_name ASC`
      )
      .all<Record<string, unknown>>();
    return rows.results || [];
  });
}

/** 按标签名查询标签 id（用于创建时的重名校验） */
export async function findTagIdByName(db: D1Database, name: string): Promise<{ id: string } | null> {
  // 大小写不敏感：与更新时的查重口径一致，避免 JAV / jav 两个标签并存
  return db
    .prepare('SELECT id FROM community_tags WHERE LOWER(tag_name) = LOWER(?)')
    .bind(name)
    .first<{ id: string }>();
}

/** 新增标签（创建时即置为启用） */
export async function insertTag(
  db: D1Database,
  params: {
    id: string;
    name: string;
    description: string | null;
    color: string;
    createdBy: string;
    now: number;
  }
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO community_tags (id, tag_name, tag_description, tag_color, tag_active, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?, ?)`
    )
    .bind(params.id, params.name, params.description, params.color, params.createdBy, params.now, params.now)
    .run();
  invalidateCache('community:active-tags');
}

/** 按 id 查询标签完整行 */
export async function findTagById(db: D1Database, id: string): Promise<Record<string, unknown> | null> {
  return db.prepare('SELECT * FROM community_tags WHERE id = ?').bind(id).first<Record<string, unknown>>();
}

/** 查询同名（忽略大小写）的其他标签 */
export async function findDuplicateTagName(
  db: D1Database,
  opts: { name: string; excludeId: string }
): Promise<{ id: string } | null> {
  return db
    .prepare('SELECT id FROM community_tags WHERE LOWER(tag_name) = LOWER(?) AND id != ?')
    .bind(opts.name, opts.excludeId)
    .first<{ id: string }>();
}

/** 更新标签指定字段（字段列表与绑定值由调用方按顺序构造，含 updated_at 与 id） */
export async function updateTagFields(
  db: D1Database,
  opts: { updates: string[]; params: SqlValue[] }
): Promise<void> {
  // 字段片段由调用方按白名单构造（含 updated_at 与 id 绑定值），不得拼接用户输入
  await db
    .prepare(`UPDATE community_tags SET ${opts.updates.join(', ')} WHERE id = ?`)
    .bind(...opts.params)
    .run();
  invalidateCache('community:active-tags');
}

/** 统计使用某标签的帖子数；pattern 为调用方拼好的 LIKE 模式（含 % 通配符） */
export async function countPostsByTagPattern(db: D1Database, pattern: string): Promise<number> {
  const row = await db
    .prepare("SELECT COUNT(*) as cnt FROM community_posts WHERE tags LIKE ? ESCAPE '\\'")
    .bind(pattern)
    .first<{ cnt: number }>();
  return row?.cnt || 0;
}

/** 删除标签 */
export async function deleteTag(db: D1Database, id: string): Promise<void> {
  await db.prepare('DELETE FROM community_tags WHERE id = ?').bind(id).run();
  invalidateCache('community:active-tags');
}

// ── community_posts ─────────────────────────────────────────────────

/** 构造「我的帖子」过滤条件（所属用户 + 可选状态） */
function userPostFilter(opts: { userId: string; status?: string | null }): {
  clause: string;
  params: Array<string | number>;
} {
  let clause = 'WHERE user_id = ?';
  const params: Array<string | number> = [opts.userId];
  if (opts.status) {
    clause += ' AND status = ?';
    params.push(opts.status);
  }
  return { clause, params };
}

/**
 * 分页查询某用户的帖子（按创建时间倒序）。
 * COUNT 与列表放在同一个 db.batch 里：1 个 D1 往返，且不引入窗口函数的临时排序。
 */
export async function listUserPosts(
  db: D1Database,
  opts: { userId: string; status?: string | null; limit: number; offset: number }
): Promise<{ total: number; rows: CommunityPostRow[] }> {
  const { clause, params } = userPostFilter(opts);
  const [countResult, rowsResult] = (await db.batch([
    db.prepare(`SELECT COUNT(*) as total FROM community_posts ${clause}`).bind(...params),
    db.prepare(
      `SELECT * FROM community_posts ${clause} ORDER BY created_at DESC LIMIT ? OFFSET ?`
    ).bind(...params, opts.limit, opts.offset),
  ])) as unknown as [
    { results: Array<{ total: number }> },
    { results: CommunityPostRow[] },
  ];

  return { total: countResult.results?.[0]?.total || 0, rows: rowsResult.results || [] };
}

/**
 * 分页查询用户收藏的帖子（含作者名，按收藏时间倒序）。
 * 依赖 idx_likes_user_type_created(user_id, like_type, created_at DESC)：
 * 只扫该用户的收藏，且 ORDER BY 不需要临时 B 树。
 * COUNT 与列表同批执行：1 个 D1 往返。
 */
export async function listFavoritePosts(
  db: D1Database,
  opts: { userId: string; limit: number; offset: number }
): Promise<{ total: number; rows: CommunityPostRow[] }> {
  const [countResult, rowsResult] = (await db.batch([
    db.prepare(
      `SELECT COUNT(*) as total FROM community_likes l
       JOIN community_posts p ON l.post_id = p.id
       WHERE l.user_id = ? AND l.like_type = 'favorite' AND p.status = 'active'`
    ).bind(opts.userId),
    db.prepare(
      `SELECT p.*, u.username as userName
       FROM community_likes l
       JOIN community_posts p ON l.post_id = p.id
       LEFT JOIN users u ON p.user_id = u.id
       WHERE l.user_id = ? AND l.like_type = 'favorite' AND p.status = 'active'
       ORDER BY l.created_at DESC
       LIMIT ? OFFSET ?`
    ).bind(opts.userId, opts.limit, opts.offset),
  ])) as unknown as [
    { results: Array<{ total: number }> },
    { results: CommunityPostRow[] },
  ];

  return { total: countResult.results?.[0]?.total || 0, rows: rowsResult.results || [] };
}

/**
 * 帖子列表：按状态/类型/关键词/标签筛选并排序，附带当前用户点赞/收藏状态
 * @returns total 总数、rows 当前页帖子、likedPostIds / favoritedPostIds 当前用户已互动的帖子 id
 */
export async function listPosts(
  db: D1Database,
  opts: {
    userId: string;
    status: string;
    postType?: string;
    tags?: string;
    search?: string;
    /** 只取指定作者的帖子（作者主页） */
    authorId?: string;
    sort: string;
    page: number;
    pageSize: number;
  }
): Promise<{ total: number; rows: CommunityPostRow[]; likedPostIds: string[]; favoritedPostIds: string[] }> {
  const whereClauses: string[] = ['p.status = ?'];
  const params: Array<string | number> = [opts.status];

  if (opts.authorId) {
    whereClauses.push('p.user_id = ?');
    params.push(opts.authorId);
  }

  // 类型白名单硬编码：非法值直接忽略，避免任意字符串进入查询
  if (opts.postType && ['jav', 'anime', 'movie', 'manga', 'novel', 'actress'].includes(opts.postType)) {
    whereClauses.push('p.post_type = ?');
    params.push(opts.postType);
  }

  if (opts.search) {
    whereClauses.push("(p.title LIKE ? ESCAPE '\\' OR p.caption LIKE ? ESCAPE '\\')");
    const searchTerm = `%${escapeLikePattern(opts.search)}%`;
    params.push(searchTerm, searchTerm);
  }

  if (opts.tags) {
    const tagList = opts.tags.split(',').filter(t => t.trim());
    if (tagList.length > 0) {
      // tags 存 JSON 数组字符串：带引号匹配完整标签，避免 "jav" 命中 "javbus" 这类子串
      whereClauses.push(`(${tagList.map(() => "p.tags LIKE ? ESCAPE '\\'").join(' OR ')})`);
      tagList.forEach(tag => params.push(`%"${escapeLikePattern(tag.trim())}"%`));
    }
  }

  let orderBy = 'p.created_at DESC';
  if (opts.sort === 'hot') {
    orderBy = 'p.like_count DESC, p.view_count DESC, p.created_at DESC';
  }

  const whereClause = whereClauses.join(' AND ');
  const offset = (opts.page - 1) * opts.pageSize;

  // COUNT 与列表同批执行：1 个 D1 往返；不用窗口函数，避免 SQLite 物化 + 临时排序。
  const [countResult, postsResult] = (await db.batch([
    db.prepare(`SELECT COUNT(*) as total FROM community_posts p WHERE ${whereClause}`).bind(...params),
    db.prepare(
      `SELECT p.*, u.username as userName
       FROM community_posts p
       LEFT JOIN users u ON p.user_id = u.id
       WHERE ${whereClause}
       ORDER BY ${orderBy}
       LIMIT ? OFFSET ?`
    ).bind(...params, opts.pageSize, offset),
  ])) as unknown as [
    { results: Array<{ total: number }> },
    { results: CommunityPostRow[] },
  ];
  const total = countResult.results?.[0]?.total || 0;
  const rows = postsResult.results || [];

  const likedPostIds: string[] = [];
  const favoritedPostIds: string[] = [];
  if (rows.length > 0) {
    const postIds = rows.map(p => p.id as string);
    const [likesResult, favoritesResult] = await db.batch([
      db
        .prepare(
          `SELECT post_id FROM community_likes WHERE user_id = ? AND like_type = 'like' AND post_id IN (${postIds.map(() => '?').join(',')})`
        )
        .bind(opts.userId, ...postIds),
      db
        .prepare(
          `SELECT post_id FROM community_likes WHERE user_id = ? AND like_type = 'favorite' AND post_id IN (${postIds.map(() => '?').join(',')})`
        )
        .bind(opts.userId, ...postIds),
    ]) as unknown as [{ results: Array<{ post_id: string }> }, { results: Array<{ post_id: string }> }];

    (likesResult.results || []).forEach(l => likedPostIds.push(l.post_id));
    (favoritesResult.results || []).forEach(f => favoritedPostIds.push(f.post_id));
  }

  return { total, rows, likedPostIds, favoritedPostIds };
}

/** 按 id 查询帖子（含作者名） */
export async function findPostWithUserById(db: D1Database, id: string): Promise<CommunityPostRow | null> {
  return db
    .prepare(
      `SELECT p.*, u.username as userName
       FROM community_posts p
       LEFT JOIN users u ON p.user_id = u.id
       WHERE p.id = ?`
    )
    .bind(id)
    .first<CommunityPostRow>();
}

/** 帖子浏览量 +1 */
export async function incrementPostViewCount(db: D1Database, id: string): Promise<void> {
  await db.prepare('UPDATE community_posts SET view_count = view_count + 1 WHERE id = ?').bind(id).run();
}

/**
 * 记录一次浏览，并判断本次是否应计入浏览量。
 * 同一 user_id + post_id 在 windowMs 窗口内只返回一次 true。
 * upsert 的 WHERE 不满足时 meta.changes 为 0，以此作为去重依据（单条语句原子）。
 */
export async function recordPostViewIfNeeded(
  db: D1Database,
  opts: { userId: string; postId: string; now: number; windowMs: number }
): Promise<boolean> {
  const cutoff = opts.now - opts.windowMs;
  const result = await db
    .prepare(
      `INSERT INTO community_post_views (user_id, post_id, last_viewed_at)
       VALUES (?, ?, ?)
       ON CONFLICT(user_id, post_id) DO UPDATE SET last_viewed_at = excluded.last_viewed_at
       WHERE community_post_views.last_viewed_at <= ?`
    )
    .bind(opts.userId, opts.postId, opts.now, cutoff)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

/** 查询当前用户对某帖子的点赞/收藏状态（一次 batch） */
export async function findPostInteractionState(
  db: D1Database,
  opts: { postId: string; userId: string }
): Promise<{ liked: boolean; favorited: boolean }> {
  const [likeRecord, favoriteRecord] = await db.batch([
    db
      .prepare("SELECT id FROM community_likes WHERE post_id = ? AND user_id = ? AND like_type = 'like'")
      .bind(opts.postId, opts.userId),
    db
      .prepare("SELECT id FROM community_likes WHERE post_id = ? AND user_id = ? AND like_type = 'favorite'")
      .bind(opts.postId, opts.userId),
  ]) as unknown as [{ results: Array<{ id: string }> }, { results: Array<{ id: string }> }];

  return {
    liked: !!likeRecord.results?.length,
    favorited: !!favoriteRecord.results?.length,
  };
}

/** 新增帖子（计数列与状态由 SQL 初始化，后续由触发器维护） */
export async function insertPost(
  db: D1Database,
  params: {
    id: string;
    userId: string;
    postType: string;
    title: string;
    coverImage: string;
    contentData: string;
    caption: string;
    tags: string;
    now: number;
  }
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO community_posts (id, user_id, post_type, title, cover_image, content_data, caption, tags, view_count, like_count, comment_count, favorite_count, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, 'active', ?, ?)`
    )
    .bind(
      params.id,
      params.userId,
      params.postType,
      params.title,
      params.coverImage,
      params.contentData,
      params.caption,
      params.tags,
      params.now,
      params.now
    )
    .run();
}

/** 按 id 查询帖子完整行 */
export async function findPostById(db: D1Database, id: string): Promise<Record<string, unknown> | null> {
  return db.prepare('SELECT * FROM community_posts WHERE id = ?').bind(id).first<Record<string, unknown>>();
}

/** 更新帖子指定字段（字段列表与绑定值由调用方按顺序构造，含 updated_at 与 id） */
export async function updatePostFields(
  db: D1Database,
  opts: { updates: string[]; params: Array<string | number> }
): Promise<void> {
  // 字段片段由调用方按白名单构造（含 updated_at 与 id 绑定值），不得拼接用户输入
  await db
    .prepare(`UPDATE community_posts SET ${opts.updates.join(', ')} WHERE id = ?`)
    .bind(...opts.params)
    .run();
}

/** 按 id 查询帖子作者 id */
export async function findPostOwnerId(db: D1Database, id: string): Promise<{ user_id: string } | null> {
  return db.prepare('SELECT user_id FROM community_posts WHERE id = ?').bind(id).first<{ user_id: string }>();
}

/** 查询帖子通知目标（作者 + 标题），用于社区互动通知 */
export async function findPostNotificationTarget(
  db: D1Database,
  id: string
): Promise<{ user_id: string; title: string } | null> {
  return db
    .prepare('SELECT user_id, title FROM community_posts WHERE id = ?')
    .bind(id)
    .first<{ user_id: string; title: string }>();
}

/** 帖子是否存在 */
export async function postExists(db: D1Database, id: string): Promise<boolean> {
  const row = await db.prepare('SELECT id FROM community_posts WHERE id = ?').bind(id).first();
  return !!row;
}

/**
 * 帖子是否存在且对普通用户可见。
 * 互动与评论必须用它：只判断存在会让 hidden 帖子继续被点赞、收藏、评论。
 */
export async function activePostExists(db: D1Database, id: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT id FROM community_posts WHERE id = ? AND status = 'active'")
    .bind(id)
    .first();
  return !!row;
}

/** 删除帖子 */
export async function deletePost(db: D1Database, id: string): Promise<void> {
  await db.prepare('DELETE FROM community_posts WHERE id = ?').bind(id).run();
}

/** 更新帖子状态（管理员审核）；列表查询只取 status='active'，其余值即为软删除/下架 */
export async function updatePostStatus(
  db: D1Database,
  opts: { postId: string; status: string; now: number }
): Promise<void> {
  await db
    .prepare('UPDATE community_posts SET status = ?, updated_at = ? WHERE id = ?')
    .bind(opts.status, opts.now, opts.postId)
    .run();
}

// ── community_likes（点赞 / 收藏） ───────────────────────────────────

/** 查询用户对帖子的某类互动记录（like / favorite） */
export async function findPostLike(
  db: D1Database,
  opts: { postId: string; userId: string; likeType: string }
): Promise<{ id: string } | null> {
  return db
    .prepare('SELECT id FROM community_likes WHERE post_id = ? AND user_id = ? AND like_type = ?')
    .bind(opts.postId, opts.userId, opts.likeType)
    .first<{ id: string }>();
}

/** 新增点赞/收藏记录 */
/**
 * 插入点赞/收藏记录。
 *
 * 返回 false 表示撞上 UNIQUE(post_id, user_id, like_type)——并发双击时第二个请求
 * 会走到这里，此时不应报 500，由调用方按「已点赞/已收藏」收尾。
 */
export async function insertPostLike(
  db: D1Database,
  params: { id: string; postId: string; userId: string; likeType: string; now: number }
): Promise<boolean> {
  const result = await db
    .prepare(
      `INSERT OR IGNORE INTO community_likes (id, post_id, user_id, like_type, created_at)
       VALUES (?, ?, ?, ?, ?)`
    )
    .bind(params.id, params.postId, params.userId, params.likeType, params.now)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

/** 按 id 删除点赞/收藏记录 */
export async function deletePostLikeById(db: D1Database, id: string): Promise<void> {
  await db.prepare('DELETE FROM community_likes WHERE id = ?').bind(id).run();
}

// ── community_comments ──────────────────────────────────────────────

/** 统计帖子评论数 */
export async function countPostComments(db: D1Database, postId: string): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) as total FROM community_comments WHERE post_id = ?')
    .bind(postId)
    .first<{ total: number }>();
  return row?.total || 0;
}

/** 分页查询帖子评论（含作者名，按创建时间倒序） */
export async function listPostComments(
  db: D1Database,
  opts: { postId: string; limit: number; offset: number }
): Promise<CommunityCommentRow[]> {
  const rows = await db
    .prepare(
      `SELECT c.*, u.username as userName
       FROM community_comments c
       LEFT JOIN users u ON c.user_id = u.id
       WHERE c.post_id = ?
       ORDER BY c.created_at DESC
       LIMIT ? OFFSET ?`
    )
    .bind(opts.postId, opts.limit, opts.offset)
    .all<CommunityCommentRow>();
  return rows.results || [];
}

/** 新增评论 */
export async function insertComment(
  db: D1Database,
  params: { id: string; postId: string; userId: string; content: string; now: number }
): Promise<void> {
  await db
    .prepare(
      'INSERT INTO community_comments (id, post_id, user_id, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    )
    .bind(params.id, params.postId, params.userId, params.content, params.now, params.now)
    .run();
}

/** 按 id 查询评论完整行 */
export async function findCommentById(db: D1Database, id: string): Promise<Record<string, unknown> | null> {
  return db.prepare('SELECT * FROM community_comments WHERE id = ?').bind(id).first<Record<string, unknown>>();
}

/** 删除评论 */
export async function deleteComment(db: D1Database, id: string): Promise<void> {
  await db.prepare('DELETE FROM community_comments WHERE id = ?').bind(id).run();
}

// ── community_reports ───────────────────────────────────────────────

/** 查询用户对某帖子的待处理举报记录 */
export async function findPendingReport(
  db: D1Database,
  opts: { postId: string; userId: string }
): Promise<{ id: string } | null> {
  return db
    .prepare('SELECT id FROM community_reports WHERE post_id = ? AND reporter_user_id = ? AND status = ?')
    .bind(opts.postId, opts.userId, 'pending')
    .first<{ id: string }>();
}

/** 新增举报（状态初始为 pending） */
export async function insertReport(
  db: D1Database,
  params: { id: string; postId: string; userId: string; reason: string; details: string | null; now: number }
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO community_reports (id, post_id, reporter_user_id, report_reason, report_details, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`
    )
    .bind(params.id, params.postId, params.userId, params.reason, params.details, params.now, params.now)
    .run();
}

// ── 用户社区统计（读时聚合） ─────────────────────────────────────────

/** 用户社区统计聚合结果 */
export interface UserCommunityStatsAggregate {
  posts_count: number;
  likes_received: number;
  favorites_received: number;
  comments_count: number;
}

/** 标签重命名后同步替换帖子 tags JSON 中的名称，避免历史帖子失去标签 */
export async function replacePostTagName(
  db: D1Database,
  opts: { oldTagJson: string; newTagJson: string; pattern: string; now: number }
): Promise<void> {
  await db
    .prepare(
      `UPDATE community_posts SET tags = REPLACE(tags, ?, ?), updated_at = ? WHERE tags LIKE ? ESCAPE '\\'`
    )
    .bind(opts.oldTagJson, opts.newTagJson, opts.now, opts.pattern)
    .run();
}

/** 删除帖子后清理指向它的通知，否则收件箱提醒点击后 404 */
export async function deleteNotificationsForPost(db: D1Database, postId: string): Promise<void> {
  await db
    .prepare(
      `DELETE FROM notifications
       WHERE type LIKE 'community.%'
         AND json_valid(payload)
         AND json_extract(payload, '$.postId') = ?`
    )
    .bind(postId)
    .run();
}

/** 删除评论后清理该评论触发的通知（payload 里带 commentId） */
export async function deleteNotificationsForComment(db: D1Database, commentId: string): Promise<void> {
  await db
    .prepare(
      `DELETE FROM notifications
       WHERE type = 'community.comment'
         AND json_valid(payload)
         AND json_extract(payload, '$.commentId') = ?`
    )
    .bind(commentId)
    .run();
}

/**
 * 读取时聚合用户统计，唯一事实来源是 community_posts / community_likes / community_comments。
 * 口径：帖子与收赞/收收藏只统计 status = 'active' 的帖子；评论数统计当前仍存在的评论。
 * 不再依赖 community_user_stats 与触发器，删除/取消/隐藏操作不会产生漂移。
 */
export async function getUserCommunityStats(
  db: D1Database,
  userId: string
): Promise<UserCommunityStatsAggregate> {
  const row = await db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM community_posts
           WHERE user_id = ? AND status = 'active') AS posts_count,
         (SELECT COUNT(*) FROM community_likes l
           WHERE l.like_type = 'like'
             AND l.post_id IN (SELECT id FROM community_posts WHERE user_id = ? AND status = 'active')) AS likes_received,
         (SELECT COUNT(*) FROM community_likes l
           WHERE l.like_type = 'favorite'
             AND l.post_id IN (SELECT id FROM community_posts WHERE user_id = ? AND status = 'active')) AS favorites_received,
         (SELECT COUNT(*) FROM community_comments
           WHERE user_id = ?) AS comments_count`
    )
    .bind(userId, userId, userId, userId)
    .first<UserCommunityStatsAggregate>();

  return {
    posts_count: Number(row?.posts_count) || 0,
    likes_received: Number(row?.likes_received) || 0,
    favorites_received: Number(row?.favorites_received) || 0,
    comments_count: Number(row?.comments_count) || 0,
  };
}

/** 作者主页头部：用户名 + 活跃帖子数；用户不存在时返回 null */
export async function getAuthorProfile(
  db: D1Database,
  userId: string
): Promise<{ id: string; username: string; postCount: number } | null> {
  const row = await db
    .prepare(`SELECT id, username FROM users WHERE id = ?`)
    .bind(userId)
    .first<{ id: string; username: string }>();
  if (!row) return null;
  const count = await db
    .prepare(`SELECT COUNT(*) AS total FROM community_posts WHERE user_id = ? AND status = 'active'`)
    .bind(userId)
    .first<{ total: number }>();
  return { id: row.id, username: row.username, postCount: count?.total ?? 0 };
}

/** 查询用户最近的活跃帖子 */
export async function listUserRecentPosts(
  db: D1Database,
  opts: { userId: string; limit: number }
): Promise<Array<Record<string, unknown>>> {
  const rows = await db
    .prepare(
      `SELECT * FROM community_posts
       WHERE user_id = ? AND status = 'active'
       ORDER BY created_at DESC LIMIT ?`
    )
    .bind(opts.userId, opts.limit)
    .all<Record<string, unknown>>();
  return rows.results || [];
}
