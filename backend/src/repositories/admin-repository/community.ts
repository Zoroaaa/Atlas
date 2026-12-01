/**
 * 管理后台社区举报仓储：举报查询与处理、帖子下架。
 */
import type { CommunityReport } from '@/types';
import type { Row } from './shared';

// ── 举报处理 ────────────────────────────────────────────────────────

/** 统计某状态的举报数 */
export async function countReportsByStatus(db: D1Database, status: string): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) as total FROM community_reports WHERE status = ?')
    .bind(status)
    .first<{ total: number }>();
  return row?.total || 0;
}

/** 分页查询举报列表（含帖子与举报人信息） */
export async function listReportsByStatus(
  db: D1Database,
  opts: { status: string; limit: number; offset: number }
): Promise<Row[]> {
  const rows = await db
    .prepare(
      `SELECT r.*,
              p.title, p.post_type,
              u.username as reporter_username
       FROM community_reports r
       LEFT JOIN community_posts p ON r.post_id = p.id
       LEFT JOIN users u ON r.reporter_user_id = u.id
       WHERE r.status = ?
       ORDER BY r.created_at DESC
       LIMIT ? OFFSET ?`
    )
    .bind(opts.status, opts.limit, opts.offset)
    .all();
  return rows.results || [];
}

/** 按 id 查询举报 */
export async function findReportById(db: D1Database, reportId: string): Promise<CommunityReport | null> {
  return db.prepare('SELECT * FROM community_reports WHERE id = ?').bind(reportId).first<CommunityReport>();
}

/** 更新举报处理结果 */
export async function updateReportHandling(
  db: D1Database,
  opts: {
    reportId: string;
    status: string;
    adminUserId: string;
    action: string | null;
    notes: string | null;
    now: number;
  }
): Promise<void> {
  await db
    .prepare(
      `UPDATE community_reports
      SET status = ?, admin_user_id = ?, admin_action = ?, admin_notes = ?, resolved_at = ?, updated_at = ?
      WHERE id = ?`
    )
    .bind(opts.status, opts.adminUserId, opts.action, opts.notes, opts.now, opts.now, opts.reportId)
    .run();
}

/** 隐藏帖子：软删除，仅把 status 置为 hidden，历史数据保留 */
export async function hidePost(db: D1Database, opts: { postId: string; now: number }): Promise<void> {
  await db
    .prepare("UPDATE community_posts SET status = 'hidden', updated_at = ? WHERE id = ?")
    .bind(opts.now, opts.postId)
    .run();
}
