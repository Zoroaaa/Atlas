/**
 * 后端类型定义汇总：数据库实体行、环境绑定、API 响应与推荐相关类型。
 *
 * 除注明外，所有时间戳均为 Unix 毫秒；JWT 的 iat/exp 例外，为秒。
 */

// ── Env（wrangler.toml [vars] + secrets，仅部署级配置） ──

/** Workers AI 绑定的最小接口（避免依赖具体 workers-types 版本） */
export interface WorkersAiBinding {
  run(model: string, inputs: Record<string, unknown>): Promise<unknown>;
}

/** Cloudflare Email Service send_email 绑定的最小接口 */
export interface EmailBinding {
  send(message: {
    to: string | { email: string; name?: string };
    from: string | { email: string; name?: string };
    subject: string;
    html?: string;
    text?: string;
    headers?: Record<string, string>;
  }): Promise<{ messageId: string }>;
}

export interface Env {
  // 基础设施绑定
  DB: D1Database;
  /** R2 封面缓存；未创建 bucket / 未绑定时为 undefined，代理自动退回直连上游 */
  MEDIA?: R2Bucket;
  /** Cloudflare Email Service（Workers Paid；wrangler.toml 的 send_email 绑定） */
  EMAIL?: EmailBinding;
  /** Workers AI（可选：仅在启用别名候选生成时需要） */
  AI?: WorkersAiBinding;

  // Secrets（通过 `wrangler secret put` 注入，不在 wrangler.toml 中出现）
  JWT_SECRET: string;
  RESEND_API_KEY?: string;
  /** Mailtrap API Token（Email Sending → Transactional Stream） */
  MAILTRAP_API_TOKEN?: string;
  /** Mailtrap 发送地址；默认生产端点，测试 Sandbox 时改为 sandbox 地址 */
  MAILTRAP_API_URL?: string;
  /** Brevo API Key（Transactional Email） */
  BREVO_API_KEY?: string;

  // 部署级 vars（对应 wrangler.toml [vars]）
  APP_VERSION?: string;
  /** 运行环境标记：本地 .dev.vars 设为 development，用于禁用 R2 公网跳转 */
  APP_ENV?: string;
  SITE_URL?: string;
  FRONTEND_URL?: string;
  BACKEND_URL?: string;
  /** 站内代理独立子域（如 proxy.atlas.wort.uk）；主站 /proxy 会重定向到这里，避免同源风险 */
  PROXY_HOST?: string;
  /** R2 封面公网域名（如 https://img.atlas.wort.uk）；未配置时代理从 R2 直出字节 */
  MEDIA_PUBLIC_BASE?: string;
  DEFAULT_FROM_EMAIL?: string;
  DEFAULT_FROM_NAME?: string;
  JWT_EXPIRY_DAYS?: string;
  ENABLE_ACTION_LOGGING?: string;

  // GitHub OAuth（通过 `wrangler secret put` 注入）
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;

  // GitHub Releases 查询令牌（可选，用于提高 API 限流额度）
  GITHUB_RELEASE_TOKEN?: string;

  // Google OAuth（通过 `wrangler secret put` 注入）
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;

  // TMDB API（影视搜索元数据）
  TMDB_API_KEY?: string;

  // 榜单导入密钥（GitHub Actions 调用内部导入接口）
  RANKINGS_IMPORT_SECRET?: string;

  // JavDB 网页站点基址（默认 https://javdb.com，可指向镜像域名）
  JAVDB_WEB_BASE?: string;

  // GitHub Actions 调度（关注动态每 30 分钟同步；GitHub 原生 schedule 会延迟/跳过）
  GITHUB_DISPATCH_TOKEN?: string;
  GITHUB_REPOSITORY?: string;
  GITHUB_DISPATCH_REF?: string;

  // AI 别名候选生成（旁路，默认关闭）
  ENABLE_ALIAS_AI?: string;
  ALIAS_AI_MODEL?: string;

  // Web Push VAPID（secrets；base64url 原始值，未配置时推送整体禁用）
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  /** 联系地址，需为 mailto: 或 https: 链接；缺省回退站点地址 */
  VAPID_SUBJECT?: string;
}

// ── 推荐系统类型 ──

export type RecommendReasonType = 'actor' | 'tag' | 'publisher' | 'popular' | 'ranking';

export interface JavRecommendationItem {
  code: string;
  title: string;
  cover?: string;
  actors?: string[];
  tags?: string[];
  publisher?: string;
  rating?: string;
  /** 仅推荐列表返回；热门列表不返回 */
  score?: number;
  /** 仅热门列表返回 */
  rank?: number;
  reason: {
    type: RecommendReasonType;
    value?: string;
    /** 榜单来源周期（仅 type='ranking'） */
    period?: 'weekly' | 'monthly';
  };
}

export interface JavRecommendationResponse {
  mode: 'for-you' | 'popular' | 'related';
  isNewUser: boolean;
  items: JavRecommendationItem[];
  basis?: {
    actors: string[];
    tags: string[];
  };
  generatedAt: number;
}

export interface RankingImportItem {
  code: string;
  title?: string;
  cover?: string;
  rank?: number;
  score?: number | string;
  url?: string;
}

/** 榜单通道：周榜/月榜；TOP250 总榜；TOP250 年度榜 */
export type RankingImportPeriod = 'weekly' | 'monthly' | 'top250' | 'yearly';
/** 榜单分类：有码/无码，或 TOP250 的四个大类 + 全部 */
export type RankingImportSection = 'censored' | 'uncensored' | 'western' | 'fc2' | 'all';

export interface RankingImportPayload {
  source: 'javdb';
  section: RankingImportSection;
  period: RankingImportPeriod;
  /** 年度榜年份（period=yearly 时必填） */
  year?: number;
  fetchedAt?: number;
  items: RankingImportItem[];
}

export interface User {
  id: string;
  username: string;
  email: string;
  /** `$pbkdf2-sha256$迭代数$盐$摘要`；早期账号可能是无盐 SHA-256 十六进制串 */
  password_hash: string;
  created_at: number;
  updated_at: number;
  /** 用户偏好，JSON 字符串 */
  settings: string;
  /** 0 = 已禁用（禁止登录），1 = 正常 */
  is_active: number;
  last_login: number | null;
  login_count: number;
  /** 0 = 未验证，1 = 已验证 */
  email_verified: number;
  last_password_change?: number | null;
  role_id?: string;
  github_id?: string | null;
  github_username?: string | null;
  google_id?: string | null;
  google_username?: string | null;
}

export interface Role {
  id: string;
  name: string;
  display_name: string;
  description: string | null;
  is_system: number;
  priority: number;
  created_at: number;
  updated_at: number;
}

export interface UserSession {
  id: string;
  user_id: string;
  /** 会话 token 的 SHA-256 摘要；明文 token 只存在于客户端 */
  token_hash: string;
  expires_at: number;
  created_at: number;
  last_activity: number;
  ip_address: string | null;
  user_agent: string | null;
}

export interface UserFavorite {
  id: string;
  user_id: string;
  title: string;
  subtitle: string | null;
  url: string;
  icon: string | null;
  keyword: string | null;
  code: string | null;
  cover: string | null;
  actors: string | null;
  duration: string | null;
  tags: string | null;
  release_date: string | null;
  publisher: string | null;
  magnet_link: string | null;
  status: string;
  /** 收藏分组；查询未关联分组时缺省，视为未分组 */
  group_id?: string | null;
  created_at: number;
  updated_at: number;
}

/** 收藏分组行：favorite_count 仅在统计查询中返回 */
export interface FavoriteGroup {
  id: string;
  user_id: string;
  name: string;
  sort_order: number;
  favorite_count?: number;
  created_at: number;
  updated_at: number;
}

export interface UserSearchHistory {
  id: string;
  user_id: string;
  query: string;
  source: string;
  results_count: number;
  created_at: number;
  title?: string;
  subtitle?: string;
  code?: string;
  actors?: string;
  duration?: string;
  tags?: string;
  release_date?: string;
  publisher?: string;
  keyword?: string;
  /** 封面 URL（搜索历史增强：Bangumi封面/TMDB poster/JAV封面） */
  cover?: string;
}

export interface UserAction {
  id: string;
  user_id: string | null;
  action: string;
  data: string;
  ip_address: string | null;
  user_agent: string | null;
  created_at: number;
}

export interface MajorCategory {
  id: string;
  name: string;
  description: string;
  icon: string | null;
  color: string;
  display_order: number;
  /** NULL = 系统大类；非空 = 用户私有大类 */
  owner_id: string | null;
  is_active: number;
  created_at: number;
  updated_at: number;
}

export interface SearchSourceCategory {
  id: string;
  major_category_id: string;
  name: string;
  description: string;
  icon: string | null;
  color: string;
  default_searchable: number;
  default_site_type: string;
  search_priority: number;
  /** NULL = 系统分类；非空 = 用户私有分类 */
  owner_id: string | null;
  is_active: number;
  display_order: number;
  created_at: number;
  updated_at: number;
}

export interface SearchSource {
  id: string;
  category_id: string;
  name: string;
  subtitle: string | null;
  description: string | null;
  icon: string | null;
  /** 搜索地址模板，`{keyword}` 占位符由后端做 encodeURIComponent 后替换 */
  url_template: string;
  homepage_url: string | null;
  /** search = 可直接搜索；browse = 只跳转浏览（跟随分类默认值） */
  site_type: string;
  searchable: number;
  search_priority: number;
  /** NULL = 系统源；非空 = 用户私有源 */
  owner_id: string | null;
  is_active: number;
  display_order: number;
  usage_count: number;
  last_used_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface UserSearchSourceConfig {
  id: string;
  user_id: string;
  source_id: string;
  is_enabled: number;
  custom_priority: number | null;
  custom_name: string | null;
  custom_subtitle: string | null;
  custom_icon: string | null;
  notes: string | null;
  created_at: number;
  updated_at: number;
}

export interface CommunityReport {
  id: string;
  post_id: string;
  reporter_user_id: string;
  report_reason: string;
  report_details: string | null;
  status: string;
  admin_user_id: string | null;
  admin_action: string | null;
  admin_notes: string | null;
  resolved_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface EmailVerification {
  id: string;
  user_id: string | null;
  email: string;
  verification_code: string;
  verification_type: string;
  expires_at: number;
  created_at: number;
  ip_address?: string | null;
  user_agent?: string | null;
  attempt_count?: number;
  email_hash?: string | null;
  /** 验证码哈希；库里不存明文验证码 */
  code_hash?: string | null;
  /** pending / used / expired / failed */
  status?: string;
  metadata?: string;
}

export interface EmailChangeRequest {
  id: string;
  user_id: string;
  old_email: string;
  new_email: string;
  old_email_verified: number;
  new_email_verified: number;
  /** pending / completed / expired / cancelled；旧邮箱与新邮箱两侧都验证后才置为 completed */
  status: string;
  expires_at: number;
  created_at: number;
  updated_at: number | null;
}

export interface SecurityLockout {
  id: string;
  lockout_type: string;
  identifier: string;
  identifier_hash: string;
  attempt_count: number;
  max_attempts: number;
  lockout_duration: number;
  first_attempt_at: number;
  last_attempt_at: number;
  locked_until: number;
  created_at: number;
  ip_address: string | null;
  user_agent: string | null;
  notes: string | null;
}

export interface UserSecurityEvent {
  id: string;
  user_id: string | null;
  event_type: string;
  event_subtype: string | null;
  event_status: string;
  event_data: string;
  ip_address: string | null;
  user_agent: string | null;
  session_id: string | null;
  risk_score: number;
  risk_factors: string;
  created_at: number;
}

export interface EmailSendLog {
  id: string;
  user_id: string | null;
  recipient_email: string;
  email_type: string;
  send_status: string;
  provider: string;
  provider_message_id: string | null;
  subject: string | null;
  send_error: string | null;
  ip_address: string | null;
  rate_limit_key: string | null;
  created_at: number;
  sent_at: number | null;
  delivered_at: number | null;
}

export interface EmailTemplate {
  id: string;
  template_name: string;
  template_type: string;
  subject_template: string;
  html_template: string;
  text_template: string | null;
  required_variables: string;
  optional_variables: string;
  is_active: number;
  version: number;
  created_at: number;
  updated_at: number;
  usage_count: number;
}

export interface SourceStatusCache {
  id: string;
  source_id: string;
  keyword: string;
  keyword_hash: string | null;
  status: string;
  available: number;
  content_match: number;
  response_time: number;
  quality_score: number;
  match_details: string | null;
  page_info: string | null;
  check_error: string | null;
  expires_at: number | null;
  created_at: number;
  last_accessed: number | null;
  access_count: number;
}

export interface SystemConfig {
  key: string;
  value: string;
  description: string | null;
  /** 值类型（string / number / boolean / json 等），决定后台编辑器与解析方式 */
  config_type: string;
  config_group: string | null;
  /** 1 = 可下发给前端公开接口 */
  is_public: number;
  /** 1 = 敏感值，接口与日志中必须脱敏 */
  is_sensitive: number;
  is_resettable: number;
  validation_rules: string | null;
  options: string | null;
  display_order: number;
  created_at: number;
  updated_at: number;
}

export interface ConfigChangeLog {
  id: string;
  config_key: string;
  old_value: string | null;
  new_value: string;
  change_type: 'create' | 'update' | 'delete' | 'reset';
  changed_by: string | null;
  changed_by_username: string | null;
  change_reason: string | null;
  ip_address: string | null;
  user_agent: string | null;
  created_at: number;
}

export interface ConfigGroup {
  id: string;
  name: string;
  display_name: string;
  description: string | null;
  icon: string | null;
  display_order: number;
  created_at: number;
  updated_at: number;
}

/** OAuth 一次性登录票据（只存 code 摘要，明文 code 仅在 302 Location 中出现一次） */
export interface OAuthLoginCode {
  code_hash: string;
  user_id: string;
  provider: string;
  expires_at: number;
  created_at: number;
  ip_address: string | null;
  user_agent: string | null;
}

/** JWT 载荷；iat/exp 单位为秒（jose 约定），与库里其他毫秒时间戳不同 */
export interface JwtPayload {
  userId: string;
  username: string;
  role?: string;
  iat: number;
  exp: number;
}
