/**
 * 推荐数据访问层
 *
 * 收口推荐相关的 SQL：用户收藏/历史读取、候选作品查询、热门列表底稿。
 * 推荐打分、画像构建、热门排序等业务逻辑放在 services/recommendation.ts 与 services/hot-list.ts。
 */

export interface FavoriteRow {
  code: string | null;
  actors: string | null;
  tags: string | null;
  publisher: string | null;
}

export interface HistoryRow {
  query: string | null;
  code: string | null;
  actors: string | null;
  tags: string | null;
  publisher: string | null;
}

export interface JavRecordRow {
  id: string;
  code: string;
  title: string;
  cover: string | null;
  actors: string | null;
  tags: string | null;
  publisher: string | null;
  rating: string | null;
  /** 1 = 详情已补全（演员/标签可用）；推荐候选只取已补全记录 */
  detail_completed: number;
}

export interface RankingRow {
  record_id: string;
  source_name: string;
  source_data: string;
  created_at: number;
  code: string;
  title: string;
  cover: string | null;
  actors: string | null;
  tags: string | null;
  publisher: string | null;
  rating: string | null;
  detail_completed: number;
}

export interface SignalRow {
  user_id: string;
  query?: string | null;
  code: string | null;
  actors: string | null;
  tags: string | null;
  publisher: string | null;
}

const JAV_RECORD_COLUMNS = `
  id, code, title, cover, actors, tags, publisher, rating, detail_completed
`;

/** 读取用户收藏的画像信号（硬上限 1000，与收藏表容量一致） */
export async function getUserFavoriteRows(
  db: D1Database,
  userId: string
): Promise<FavoriteRow[]> {
  const rows = await db
    .prepare(
      `SELECT code, actors, tags, publisher
       FROM user_favorites
       WHERE user_id = ?
       ORDER BY created_at DESC
       LIMIT 1000`
    )
    .bind(userId)
    .all<FavoriteRow>();
  return rows.results || [];
}

/** 读取用户 JAV 搜索历史（默认最近 200 条，足够构建画像） */
export async function getUserJavHistoryRows(
  db: D1Database,
  userId: string,
  limit = 200
): Promise<HistoryRow[]> {
  const rows = await db
    .prepare(
      `SELECT query, code, actors, tags, publisher
       FROM user_search_history
       WHERE user_id = ? AND source = 'jav_sources'
       ORDER BY created_at DESC
       LIMIT ?`
    )
    .bind(userId, limit)
    .all<HistoryRow>();
  return rows.results || [];
}

/** 用户 JAV 搜索历史总数（新用户判定用，不受 200 条读取上限影响） */
export async function countUserJavHistory(
  db: D1Database,
  userId: string
): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) as count FROM user_search_history
       WHERE user_id = ? AND source = 'jav_sources'`
    )
    .bind(userId)
    .first<{ count: number }>();
  return row?.count || 0;
}

/** 用户已收藏的番号（用于推荐排除） */
export async function getUserFavoriteCodes(
  db: D1Database,
  userId: string
): Promise<string[]> {
  const rows = await db
    .prepare(
      `SELECT code FROM user_favorites
       WHERE user_id = ? AND code IS NOT NULL`
    )
    .bind(userId)
    .all<{ code: string }>();
  return (rows.results || []).map((r) => r.code);
}

/** 按番号读取库内 JAV 记录（相关推荐种子回查） */
export async function getJavRecordByCode(
  db: D1Database,
  code: string
): Promise<JavRecordRow | null> {
  return db
    .prepare(
      `SELECT ${JAV_RECORD_COLUMNS}
       FROM data_records
       WHERE record_type = 'jav' AND code = ?
       LIMIT 1`
    )
    .bind(code)
    .first<JavRecordRow>();
}

/** 转义 FTS5 短语字面量，避免特殊符号触发语法错误 */
function quoteFtsTerm(term: string): string {
  return `"${term.replace(/"/g, '""')}"`;
}

/**
 * 按演员/标签/发行商召回候选作品。
 * 优先走 data_records_fts 全文索引（避免全表 LIKE 扫描），虚表未就绪或异常时回退 LIKE。
 */
export async function findJavCandidatesBySeeds(
  db: D1Database,
  seeds: { actors: string[]; tags: string[]; publisher?: string },
  limit: number
): Promise<JavRecordRow[]> {
  const ftsClauses: string[] = [];
  for (const actor of seeds.actors) {
    const trimmed = actor.trim();
    if (trimmed) ftsClauses.push(`actors : ${quoteFtsTerm(trimmed)}`);
  }
  for (const tag of seeds.tags) {
    const trimmed = tag.trim();
    if (trimmed) ftsClauses.push(`tags : ${quoteFtsTerm(trimmed)}`);
  }
  if (seeds.publisher?.trim()) {
    ftsClauses.push(`publisher : ${quoteFtsTerm(seeds.publisher.trim())}`);
  }

  if (ftsClauses.length === 0) return [];

  try {
    // INDEXED BY 不能删：不加时 SQLite 以 FTS 为驱动表，必须把全部命中行回表后
    // 再整体排序（生产实测单次读约 3 万行），LIMIT 无法提前终止；强制走
    // idx_data_records_jav_recent 后按 last_updated_at 倒序扫描，取满 limit 即停。
    // 两者结果集一致，索引的 WHERE 条件必须与下面过滤条件保持逐字一致。
    const ftsRows = await db
      .prepare(
        `SELECT r.id, r.code, r.title, r.cover, r.actors, r.tags, r.publisher,
                r.release_date, r.rating, r.last_updated_at
         FROM data_records r INDEXED BY idx_data_records_jav_recent
         WHERE r.record_type = 'jav'
           AND r.status = 'active'
           AND r.detail_completed = 1
           AND r.code IS NOT NULL
           AND r.rowid IN (
             SELECT rowid FROM data_records_fts WHERE data_records_fts MATCH ?
           )
         ORDER BY r.last_updated_at DESC
         LIMIT ?`
      )
      .bind(ftsClauses.join(' OR '), limit)
      .all<JavRecordRow>();
    if ((ftsRows.results?.length ?? 0) > 0) {
      return ftsRows.results!;
    }
  } catch {
    // 虚表未就绪或查询异常时静默回退 LIKE
  }

  const clauses: string[] = [];
  const values: string[] = [];

  for (const actor of seeds.actors) {
    clauses.push('actors LIKE ?');
    values.push(`%${actor}%`);
  }
  for (const tag of seeds.tags) {
    clauses.push('tags LIKE ?');
    values.push(`%${tag}%`);
  }
  if (seeds.publisher) {
    clauses.push('publisher = ?');
    values.push(seeds.publisher);
  }

  if (clauses.length === 0) return [];

  const rows = await db
    .prepare(
      `SELECT ${JAV_RECORD_COLUMNS}
       FROM data_records
       WHERE record_type = 'jav'
         AND status = 'active'
         AND detail_completed = 1
         AND code IS NOT NULL
         AND (${clauses.join(' OR ')})
       ORDER BY last_updated_at DESC
       LIMIT ?`
    )
    .bind(...values, limit)
    .all<JavRecordRow>();
  return rows.results || [];
}

/** 按番号批量读取库内 JAV 记录（热门列表用） */
export async function getJavRecordsByCodes(
  db: D1Database,
  codes: string[]
): Promise<JavRecordRow[]> {
  if (codes.length === 0) return [];
  // 去重并截断到 100：控制 IN 列表长度，避免超出 D1 单语句绑定参数上限
  const unique = Array.from(new Set(codes)).slice(0, 100);
  const placeholders = unique.map(() => '?').join(',');
  const rows = await db
    .prepare(
      `SELECT ${JAV_RECORD_COLUMNS}
       FROM data_records
       WHERE record_type = 'jav'
         AND status = 'active'
         AND code IN (${placeholders})`
    )
    .bind(...unique)
    .all<JavRecordRow>();
  return rows.results || [];
}

/** 最近入库的 active JAV 记录（热门列表兜底） */
export async function getRecentJavRecords(
  db: D1Database,
  limit: number
): Promise<JavRecordRow[]> {
  const rows = await db
    .prepare(
      `SELECT ${JAV_RECORD_COLUMNS}
       FROM data_records
       WHERE record_type = 'jav'
         AND status = 'active'
         AND detail_completed = 1
         AND code IS NOT NULL
       ORDER BY first_seen_at DESC
       LIMIT ?`
    )
    .bind(limit)
    .all<JavRecordRow>();
  return rows.results || [];
}

/** 全部榜单来源行；「近 7 天」的新鲜度由 service 按 fetchedAt 过滤，SQL 不做时间裁剪 */
export async function getRankingRows(db: D1Database): Promise<RankingRow[]> {
  const rows = await db
    .prepare(
      // 这个看似冗余的 IN 子查询不能删：生产实测去掉后，优化器会改为
      // 「扫描全部 JAV 记录再回查来源」，读取量从 7.7k 涨到 31.7 万行。
      // 用它把榜单来源先收敛成 record_id 列表，强制只碰 source_type='ranking' 的行。
      `SELECT rs.record_id, rs.source_name, rs.source_data, rs.created_at,
              dr.code, dr.title, dr.cover, dr.actors, dr.tags, dr.publisher,
              dr.rating, dr.detail_completed
       FROM data_records dr
       INNER JOIN data_record_sources rs ON rs.record_id = dr.id
       WHERE dr.record_type = 'jav'
         AND dr.status = 'active'
         AND rs.source_type = 'ranking'
         AND dr.id IN (
           SELECT record_id FROM data_record_sources WHERE source_type = 'ranking'
         )`
    )
    .all<RankingRow>();
  return rows.results || [];
}

/**
 * 读取站内热度底稿：近 N 天收藏与 JAV 搜索历史。
 * 行数有上限，避免一次拉取过多；去重统计在 service 层做。
 */
export async function getInternalSignalRows(
  db: D1Database,
  since: number,
  favoriteLimit = 5000,
  historyLimit = 20000
): Promise<{ favorites: SignalRow[]; history: SignalRow[] }> {
  const [favorites, history] = await Promise.all([
    db
      .prepare(
        `SELECT user_id, code, actors, tags, publisher
         FROM user_favorites
         WHERE created_at >= ?
         ORDER BY created_at DESC
         LIMIT ?`
      )
      .bind(since, favoriteLimit)
      .all<SignalRow>(),
    db
      .prepare(
        `SELECT user_id, query, code, actors, tags, publisher
         FROM user_search_history
         WHERE created_at >= ? AND source = 'jav_sources'
         ORDER BY created_at DESC
         LIMIT ?`
      )
      .bind(since, historyLimit)
      .all<SignalRow>(),
  ]);

  return {
    favorites: favorites.results || [],
    history: history.results || [],
  };
}
