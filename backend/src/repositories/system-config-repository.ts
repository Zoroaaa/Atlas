/**
 * 系统配置数据访问层：system_config 读写、配置变更审计、分析事件、邮件日志与队列查询。
 *
 * 约束：写配置后由调用方清理 ConfigService 进程内缓存，这里不感知缓存；
 * 敏感值是否打码由导出调用方决定，仓储只做原始读写。
 */
import type { SystemConfig, ConfigChangeLog, ConfigGroup, EmailSendLog } from '@/types';
import { generateId } from '@/utils';

export interface PublicConfigRow {
  key: string;
  value: string;
  config_type: string;
}

export interface ExportConfigRow {
  key: string;
  value: string;
  description: string | null;
  config_type: string;
  config_group: string | null;
  is_public: number;
  is_sensitive: number;
}

export interface ConfigChangeLogFilters {
  key?: string;
  changeType?: string;
}

export interface EmailSendLogFilters {
  emailType?: string;
  status?: string;
  provider?: string;
}

export interface EmailQueueFilters {
  status?: string;
  type?: string;
}

export type EmailSendLogRow = EmailSendLog & { username: string | null };

export interface ConfigChangeLogInput {
  configKey: string;
  oldValue: string | null;
  newValue: string;
  changeType: 'create' | 'update' | 'delete' | 'reset';
  changedBy: string | null;
  changedByUsername: string | null;
  changeReason: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: number;
}

export interface ConfigWriteFields {
  value: string;
  description?: string | null;
  configType?: string | null;
  configGroup?: string | null;
  isPublic?: number | boolean | null;
  isSensitive?: number | boolean | null;
}

// ── 读取 ────────────────────────────────────────────────

/** 公开且非敏感的配置，供未登录首页读取站点名/描述/功能开关 */
export async function listPublicConfigs(db: D1Database): Promise<PublicConfigRow[]> {
  const rows = await db
    .prepare('SELECT key, value, config_type FROM system_config WHERE is_public = 1 AND is_sensitive = 0')
    .all<PublicConfigRow>();
  return rows.results || [];
}

/** 管理端全量配置，按分组与展示顺序返回 */
export async function listAllConfigs(db: D1Database): Promise<SystemConfig[]> {
  const rows = await db
    .prepare('SELECT * FROM system_config ORDER BY config_group, display_order, key')
    .all<SystemConfig>();
  return rows.results || [];
}

/** 配置分组字典，顺序与后台展示一致 */
export async function listConfigGroups(db: D1Database): Promise<ConfigGroup[]> {
  const rows = await db.prepare('SELECT * FROM config_groups ORDER BY display_order').all<ConfigGroup>();
  return rows.results || [];
}

/** 导出用配置列（不含 validation_rules/options 等内部字段） */
export async function listConfigsForExport(db: D1Database): Promise<ExportConfigRow[]> {
  const rows = await db
    .prepare(
      'SELECT key, value, description, config_type, config_group, is_public, is_sensitive FROM system_config ORDER BY config_group, key'
    )
    .all<ExportConfigRow>();
  return rows.results || [];
}

export async function findConfigByKey(db: D1Database, key: string): Promise<SystemConfig | null> {
  const row = await db.prepare('SELECT * FROM system_config WHERE key = ?').bind(key).first<SystemConfig>();
  return row ?? null;
}

// ── 写入 ────────────────────────────────────────────────

/** 更新配置；未提供的可选字段保持原值（COALESCE），value 始终覆盖 */
export async function updateConfigFields(
  db: D1Database,
  key: string,
  fields: ConfigWriteFields,
  now: number
): Promise<void> {
  await db
    .prepare(
      `UPDATE system_config
       SET value = ?, description = COALESCE(?, description),
           config_type = COALESCE(?, config_type),
           config_group = COALESCE(?, config_group),
           is_public = COALESCE(?, is_public),
           is_sensitive = COALESCE(?, is_sensitive),
           updated_at = ?
       WHERE key = ?`
    )
    .bind(
      fields.value,
      fields.description ?? null,
      fields.configType ?? null,
      fields.configGroup ?? null,
      fields.isPublic === undefined || fields.isPublic === null ? null : fields.isPublic ? 1 : 0,
      fields.isSensitive === undefined || fields.isSensitive === null ? null : fields.isSensitive ? 1 : 0,
      now,
      key
    )
    .run();
}

/** 新建配置；config_type/config_group 由调用方决定兜底值 */
export async function insertConfig(
  db: D1Database,
  key: string,
  fields: ConfigWriteFields,
  now: number
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO system_config (key, value, description, config_type, config_group, is_public, is_sensitive, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      key,
      fields.value,
      fields.description ?? null,
      fields.configType || 'string',
      fields.configGroup || 'other',
      fields.isPublic ? 1 : 0,
      fields.isSensitive ? 1 : 0,
      now,
      now
    )
    .run();
}

/** 仅改值；用于批量更新与重置默认值 */
export async function updateConfigValue(
  db: D1Database,
  key: string,
  value: string,
  now: number
): Promise<void> {
  await db
    .prepare('UPDATE system_config SET value = ?, updated_at = ? WHERE key = ?')
    .bind(value, now, key)
    .run();
}

export async function deleteConfig(db: D1Database, key: string): Promise<void> {
  await db.prepare('DELETE FROM system_config WHERE key = ?').bind(key).run();
}

// ── 配置变更审计 ───────────────────────────────────────

/** 写配置变更审计日志；调用方负责兜住异常，审计失败不能反向影响配置写入 */
export async function insertConfigChangeLog(
  db: D1Database,
  entry: ConfigChangeLogInput
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO config_change_logs (
        id, config_key, old_value, new_value, change_type,
        changed_by, changed_by_username, change_reason,
        ip_address, user_agent, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      generateId(),
      entry.configKey,
      entry.oldValue,
      entry.newValue,
      entry.changeType,
      entry.changedBy,
      entry.changedByUsername,
      entry.changeReason,
      entry.ipAddress,
      entry.userAgent,
      entry.createdAt
    )
    .run();
}

function buildConfigLogWhere(filters: ConfigChangeLogFilters): { clause: string; params: string[] } {
  let clause = 'WHERE 1=1';
  const params: string[] = [];
  if (filters.key) {
    clause += ' AND config_key = ?';
    params.push(filters.key);
  }
  if (filters.changeType) {
    clause += ' AND change_type = ?';
    params.push(filters.changeType);
  }
  return { clause, params };
}

export async function countConfigChangeLogs(
  db: D1Database,
  filters: ConfigChangeLogFilters
): Promise<number> {
  const { clause, params } = buildConfigLogWhere(filters);
  const row = await db
    .prepare(`SELECT COUNT(*) as total FROM config_change_logs ${clause}`)
    .bind(...params)
    .first<{ total: number }>();
  return row?.total || 0;
}

export async function listConfigChangeLogs(
  db: D1Database,
  filters: ConfigChangeLogFilters,
  limit: number,
  offset: number
): Promise<ConfigChangeLog[]> {
  const { clause, params } = buildConfigLogWhere(filters);
  const rows = await db
    .prepare(
      `SELECT * FROM config_change_logs ${clause}
       ORDER BY created_at DESC
       LIMIT ? OFFSET ?`
    )
    .bind(...params, limit, offset)
    .all<ConfigChangeLog>();
  return rows.results || [];
}

// ── 邮件日志与队列 ─────────────────────────────────────

function buildEmailLogWhere(filters: EmailSendLogFilters): { clause: string; params: string[] } {
  let clause = 'WHERE 1=1';
  const params: string[] = [];
  if (filters.emailType) {
    clause += ' AND email_type = ?';
    params.push(filters.emailType);
  }
  if (filters.status) {
    clause += ' AND send_status = ?';
    params.push(filters.status);
  }
  if (filters.provider) {
    clause += ' AND provider = ?';
    params.push(filters.provider);
  }
  return { clause, params };
}

export async function countEmailSendLogs(
  db: D1Database,
  filters: EmailSendLogFilters
): Promise<number> {
  const { clause, params } = buildEmailLogWhere(filters);
  const row = await db
    .prepare(`SELECT COUNT(*) as total FROM email_send_logs ${clause}`)
    .bind(...params)
    .first<{ total: number }>();
  return row?.total || 0;
}

export async function listEmailSendLogs(
  db: D1Database,
  filters: EmailSendLogFilters,
  limit: number,
  offset: number
): Promise<EmailSendLogRow[]> {
  const { clause, params } = buildEmailLogWhere(filters);
  const rows = await db
    .prepare(
      `SELECT l.*, u.username
       FROM email_send_logs l
       LEFT JOIN users u ON l.user_id = u.id
       ${clause}
       ORDER BY l.created_at DESC
       LIMIT ? OFFSET ?`
    )
    .bind(...params, limit, offset)
    .all<EmailSendLogRow>();
  return rows.results || [];
}

function buildEmailQueueWhere(filters: EmailQueueFilters): { clause: string; params: string[] } {
  let clause = 'WHERE 1=1';
  const params: string[] = [];
  if (filters.status) {
    clause += ' AND q.status = ?';
    params.push(filters.status);
  }
  if (filters.type) {
    clause += ' AND q.type = ?';
    params.push(filters.type);
  }
  return { clause, params };
}

export async function countEmailQueue(
  db: D1Database,
  filters: EmailQueueFilters
): Promise<number> {
  const { clause, params } = buildEmailQueueWhere(filters);
  const row = await db
    .prepare(`SELECT COUNT(*) as total FROM email_queue q ${clause}`)
    .bind(...params)
    .first<{ total: number }>();
  return row?.total || 0;
}

/** 队列列表附带 last_error：skipped 给固定原因，否则取该用户最近一次失败日志 */
export async function listEmailQueue(
  db: D1Database,
  filters: EmailQueueFilters,
  limit: number,
  offset: number
): Promise<Array<Record<string, unknown>>> {
  const { clause, params } = buildEmailQueueWhere(filters);
  const rows = await db
    .prepare(
      `SELECT q.*, u.username, u.email AS user_email,
        CASE
          WHEN q.status = 'skipped' THEN '邮箱未验证或通知偏好已关闭'
          ELSE (
            SELECT l.error FROM email_log l
            WHERE l.user_id = q.user_id AND l.status = 'failed'
            ORDER BY l.sent_at DESC LIMIT 1
          )
        END AS last_error
      FROM email_queue q
      LEFT JOIN users u ON q.user_id = u.id
      ${clause}
      ORDER BY q.created_at DESC
      LIMIT ? OFFSET ?`
    )
    .bind(...params, limit, offset)
    .all<Record<string, unknown>>();
  return rows.results || [];
}

// ── 分析事件 ────────────────────────────────────────────

export interface AnalyticsEventInput {
  userId: string;
  sessionId: string | null;
  eventType: string;
  eventData: string;
  ipAddress: string | null;
  userAgent: string | null;
  referer: string | null;
  createdAt: number;
}

/** 写入前端埋点事件，返回生成的事件 id 供调用方回传给客户端 */
export async function insertAnalyticsEvent(
  db: D1Database,
  entry: AnalyticsEventInput
): Promise<string> {
  const id = generateId();
  await db
    .prepare(
      `INSERT INTO analytics_events (
        id, user_id, session_id, event_type, event_data, ip_address, user_agent, referer, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      id,
      entry.userId,
      entry.sessionId,
      entry.eventType,
      entry.eventData,
      entry.ipAddress,
      entry.userAgent,
      entry.referer,
      entry.createdAt
    )
    .run();
  return id;
}
