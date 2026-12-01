/**
 * 关注数据访问层：关注关系、关注动态与关键词聚合搜索。
 *
 * 约束：所有查询必须带 user_id；动态表名/排序只在已发售与即将发售两种固定
 * 组合间切换，不得接受外部字符串拼接。
 */

export interface FollowRow {
  key: string;
  entity_type: string;
  entity_key: string;
  name: string;
  avatar: string | null;
  created_at: number;
  notify_in_app: number;
  last_checked_at: number;
  fail_count: number;
  unread_new: number;
  unread_upcoming: number;
}

export interface FollowFeedRow {
  code: string;
  title: string;
  cover: string | null;
  release_date: string | null;
  first_detected_at: number;
  watch_key: string;
  entity_type: string;
  entity_key: string;
  entity_name: string;
  last_viewed_at: number;
}

export interface FollowSearchRow extends FollowFeedRow {
  entity_names: string;
  is_unread: number;
}

/** 我的关注列表（上限由调用方保证），附带新作/待发售未读数 */
export async function listFollows(db: D1Database, userId: string): Promise<FollowRow[]> {
  const rows = await db
    .prepare(
      `SELECT f.watch_key AS key, t.entity_type, t.entity_key, t.name, t.avatar,
              f.created_at, f.notify_in_app, t.last_checked_at, t.fail_count,
              (SELECT COUNT(*) FROM actress_works w
                WHERE w.watch_key = f.watch_key AND w.first_detected_at > f.last_viewed_at) AS unread_new,
              (SELECT COUNT(*) FROM follow_upcoming u
                WHERE u.watch_key = f.watch_key AND u.first_detected_at > f.last_viewed_at) AS unread_upcoming
       FROM user_follows f
       JOIN follow_targets t ON t.watch_key = f.watch_key
       WHERE f.user_id = ?
       ORDER BY f.created_at DESC`
    )
    .bind(userId)
    .all<FollowRow>();
  return rows.results || [];
}

export async function followExists(db: D1Database, userId: string, key: string): Promise<boolean> {
  const row = await db
    .prepare('SELECT 1 AS ok FROM user_follows WHERE user_id = ? AND watch_key = ?')
    .bind(userId, key)
    .first();
  return Boolean(row);
}

export async function countFollows(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) AS count FROM user_follows WHERE user_id = ?')
    .bind(userId)
    .first<{ count: number }>();
  return row?.count ?? 0;
}

/** 建立关注：同一批里补齐 follow_targets 的展示信息并写入关系 */
export async function insertFollow(
  db: D1Database,
  opts: { userId: string; key: string; name: string; avatar: string | null; now: number }
): Promise<void> {
  await db.batch([
    db
      .prepare(
        `INSERT INTO actress_watch (key, name, avatar, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET name = excluded.name, avatar = COALESCE(excluded.avatar, actress_watch.avatar)`
      )
      .bind(opts.key, opts.name, opts.avatar, opts.now),
    db
      .prepare(
        `INSERT OR IGNORE INTO user_follows (user_id, watch_key, created_at, last_viewed_at)
         VALUES (?, ?, ?, ?)`
      )
      .bind(opts.userId, opts.key, opts.now, opts.now),
  ]);
}

export async function updateFollowNotify(
  db: D1Database,
  userId: string,
  key: string,
  notifyInApp: boolean
): Promise<void> {
  await db
    .prepare('UPDATE user_follows SET notify_in_app = ? WHERE user_id = ? AND watch_key = ?')
    .bind(notifyInApp ? 1 : 0, userId, key)
    .run();
}

export async function deleteFollow(db: D1Database, userId: string, key: string): Promise<void> {
  await db
    .prepare('DELETE FROM user_follows WHERE user_id = ? AND watch_key = ?')
    .bind(userId, key)
    .run();
}

export async function markAllFollowsViewed(db: D1Database, userId: string, now: number): Promise<void> {
  await db.prepare('UPDATE user_follows SET last_viewed_at = ? WHERE user_id = ?').bind(now, userId).run();
}

/** 关注动态：new 读已发售作品，upcoming 读待发售表，可按单个关注对象过滤 */
export async function listFollowFeed(
  db: D1Database,
  opts: {
    userId: string;
    tab: 'new' | 'upcoming';
    today: string;
    watchKey: string | null;
    page: number;
    pageSize: number;
  }
): Promise<{ items: FollowFeedRow[]; total: number }> {
  // upcoming 读 JavDB 同步表；new 读 JavBus 已发售作品表
  const source = opts.tab === 'upcoming' ? 'follow_upcoming' : 'actress_works';
  const cond = opts.tab === 'upcoming'
    ? 'w.release_date >= ?'
    : '(w.release_date IS NULL OR w.release_date <= ?)';
  const order = opts.tab === 'upcoming'
    ? 'w.release_date ASC, w.code ASC'
    : "COALESCE(w.release_date, '') DESC, w.first_detected_at DESC, w.code ASC";

  const base = `FROM ${source} w
       JOIN user_follows f ON f.watch_key = w.watch_key AND f.user_id = ?
       JOIN follow_targets t ON t.watch_key = w.watch_key
       WHERE ${cond}${opts.watchKey ? ' AND w.watch_key = ?' : ''}`;
  const baseArgs: unknown[] = opts.watchKey
    ? [opts.userId, opts.today, opts.watchKey]
    : [opts.userId, opts.today];

  const results = await db.batch([
    db
      .prepare(
        `SELECT w.code, w.title, w.cover, w.release_date, w.first_detected_at, w.watch_key,
                t.entity_type, t.entity_key, t.name AS entity_name, f.last_viewed_at
         ${base} ORDER BY ${order} LIMIT ? OFFSET ?`
      )
      .bind(...baseArgs, opts.pageSize, (opts.page - 1) * opts.pageSize),
    db.prepare(`SELECT COUNT(*) AS count ${base}`).bind(...baseArgs),
  ]);

  const itemRows = (results[0]?.results ?? []) as unknown as FollowFeedRow[];
  const totalRow = results[1]?.results?.[0] as unknown as { count: number } | undefined;
  return { items: itemRows, total: totalRow?.count ?? 0 };
}

/** 在已关注对象的作品集合里按关键词聚合，同一番号的多个关注来源合并为一条 */
export async function searchFollowFeed(
  db: D1Database,
  opts: { userId: string; pattern: string; page: number; pageSize: number }
): Promise<{ items: FollowSearchRow[]; total: number }> {
  // 已发售 + 即将发售一起搜：先在子查询里按用户过滤，避免把全站作品都物化
  const base = `FROM (
         SELECT w.watch_key, w.code, w.title, w.cover, w.release_date,
                w.first_detected_at, f.last_viewed_at
         FROM actress_works w
         JOIN user_follows f ON f.watch_key = w.watch_key AND f.user_id = ?
         UNION ALL
         SELECT u.watch_key, u.code, u.title, u.cover, u.release_date,
                u.first_detected_at, f.last_viewed_at
         FROM follow_upcoming u
         JOIN user_follows f ON f.watch_key = u.watch_key AND f.user_id = ?
       ) w
       JOIN follow_targets t ON t.watch_key = w.watch_key
       LEFT JOIN data_records dr ON dr.record_type = 'jav' AND dr.code = w.code
       WHERE (t.name LIKE ? ESCAPE '\\' OR w.title LIKE ? ESCAPE '\\'
              OR w.code LIKE ? ESCAPE '\\' OR IFNULL(dr.tags, '') LIKE ? ESCAPE '\\')`;

  const results = await db.batch([
    db
      .prepare(
        `SELECT w.code, MAX(w.title) AS title, MAX(w.cover) AS cover,
                MAX(w.release_date) AS release_date, MIN(w.first_detected_at) AS first_detected_at,
                MAX(w.watch_key) AS watch_key, MAX(t.entity_type) AS entity_type,
                MAX(t.entity_key) AS entity_key,
                GROUP_CONCAT(DISTINCT t.name) AS entity_names,
                MAX(CASE WHEN w.first_detected_at > w.last_viewed_at THEN 1 ELSE 0 END) AS is_unread
         ${base}
         GROUP BY w.code
         ORDER BY COALESCE(MAX(w.release_date), '') DESC, MIN(w.first_detected_at) DESC, w.code ASC
         LIMIT ? OFFSET ?`
      )
      .bind(
        opts.userId,
        opts.userId,
        opts.pattern,
        opts.pattern,
        opts.pattern,
        opts.pattern,
        opts.pageSize,
        (opts.page - 1) * opts.pageSize
      ),
    db
      .prepare(`SELECT COUNT(DISTINCT w.code) AS count ${base}`)
      .bind(opts.userId, opts.userId, opts.pattern, opts.pattern, opts.pattern, opts.pattern),
  ]);

  const itemRows = (results[0]?.results ?? []) as unknown as FollowSearchRow[];
  const totalRow = results[1]?.results?.[0] as unknown as { count: number } | undefined;
  return { items: itemRows, total: totalRow?.count ?? 0 };
}
