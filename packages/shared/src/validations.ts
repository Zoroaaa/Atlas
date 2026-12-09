/**
 * 共享校验常量：前端表单与后端 zod 校验的唯一来源。
 *
 * 约束：改任一数值都等于改契约，前后端必须同时验证并重新部署。
 */

/** 格式型规则（正则），与 VALIDATION_RULES 一样是前后端唯一来源。 */
export const VALIDATION_PATTERNS = {
  USERNAME: /^[a-zA-Z0-9_]+$/,
  EMAIL: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
  VERIFICATION_CODE: /^\d{6}$/,
} as const;

/** 长度、数量与时限阈值；上限需与数据库字段长度保持一致。 */
export const VALIDATION_RULES = {

  // ── 账号 ─────────────────────────────
  USERNAME: {
    MIN_LENGTH: 3,
    MAX_LENGTH: 20,
  },
  PASSWORD: {
    MIN_LENGTH: 6,
    MAX_LENGTH: 100,
  },
  EMAIL: {
    MAX_LENGTH: 255,
  },

  KEYWORD: {
    MIN_LENGTH: 1,
    MAX_LENGTH: 200,
  },
  SEARCH_SOURCES: {
    MAX_COUNT: 50,
  },

  // ── 收藏与历史 ─────────────────────────────
  FAVORITES: {
    MAX_SYNC_COUNT: 1000,
    MAX_COUNT: 1000,
    TITLE_MAX_LENGTH: 300,
    SUBTITLE_MAX_LENGTH: 200,
    URL_MAX_LENGTH: 500,
    ICON_MAX_LENGTH: 50,
  },

  // 收藏分组：数量与名称都做上限，避免分组栏无限膨胀
  FAVORITE_GROUPS: {
    MAX_COUNT: 50,
    NAME_MAX_LENGTH: 30,
  },

  SEARCH_HISTORY: {
    MAX_COUNT: 1000,
  },

  MAJOR_CATEGORY: {
    NAME_MAX_LENGTH: 30,
    DESCRIPTION_MAX_LENGTH: 500,
    ICON_MAX_LENGTH: 10,
  },
  CATEGORY: {
    NAME_MAX_LENGTH: 50,
    DESCRIPTION_MAX_LENGTH: 500,
    ICON_MAX_LENGTH: 10,
  },

  SOURCE: {
    NAME_MAX_LENGTH: 100,
    SUBTITLE_MAX_LENGTH: 200,
    DESCRIPTION_MAX_LENGTH: 1000,
    URL_MAX_LENGTH: 500,
    ICON_MAX_LENGTH: 10,
  },

  // 在线播放平台：个人平台数量设上限，避免自定义列表无限膨胀
  PLAY_PLATFORM: {
    NAME_MAX_LENGTH: 50,
    URL_MAX_LENGTH: 500,
    MAX_USER_COUNT: 50,
  },

  USER_SOURCE_TREE: {
    MAX_MAJOR_CATEGORIES: 20,
    MAX_CATEGORIES: 100,
    MAX_SOURCES: 500,
  },

  USER_CONFIG: {
    CUSTOM_NAME_MAX_LENGTH: 100,
    CUSTOM_SUBTITLE_MAX_LENGTH: 200,
    CUSTOM_ICON_MAX_LENGTH: 50,
    NOTES_MAX_LENGTH: 500,
    BATCH_UPDATE_MAX_COUNT: 100,
  },

  TAG: {
    NAME_MIN_LENGTH: 2,
    NAME_MAX_LENGTH: 20,
    DESCRIPTION_MAX_LENGTH: 200,
    MAX_COUNT_PER_SOURCE: 10,
  },
  SHARED_SOURCE: {
    NAME_MIN_LENGTH: 2,
    NAME_MAX_LENGTH: 100,
    SUBTITLE_MAX_LENGTH: 200,
    DESCRIPTION_MAX_LENGTH: 2000,
    URL_MAX_LENGTH: 500,
  },
  REVIEW: {
    COMMENT_MAX_LENGTH: 1000,
  },
  REPORT: {
    REASON_MAX_LENGTH: 100,
    DETAILS_MAX_LENGTH: 1000,
  },

  // ── 分页与检索 ─────────────────────────────
  PAGINATION: {
    DEFAULT_PAGE_SIZE: 20,
    MAX_PAGE_SIZE: 100,
    MAX_LOG_PAGE_SIZE: 200,
    DEFAULT_HISTORY_LIMIT: 50,
    MAX_HISTORY_LIMIT: 200,
  },

  SUGGESTIONS: {
    MIN_KEYWORD_LENGTH: 2,
    MAX_LIMIT: 20,
  },

  TRENDING: {
    DEFAULT_HOURS: 24,
    MAX_HOURS: 168,
    DEFAULT_LIMIT: 20,
    MAX_LIMIT: 50,
  },

  // ── 验证码与限流 ─────────────────────────────
  VERIFICATION_CODE: {
    LENGTH: 6,
    EXPIRY_MS: 15 * 60 * 1000,
    MAX_ATTEMPTS: 5,
    RESEND_INTERVAL_MS: 60 * 1000,
  },

  EMAIL_CHANGE: {
    REQUEST_EXPIRY_MS: 30 * 60 * 1000,
    PENDING_EXPIRY_MINUTES: 30,
  },

  SOURCE_CHECK: {
    MAX_BATCH_CHECK: 30,
    MAX_CACHE_QUERY: 50,
    DEFAULT_TIMEOUT_MS: 10000,
    BATCH_TIMEOUT_MS: 5000,
    CACHE_DURATION_MS: 5 * 60 * 1000,
    MAX_CONCURRENT_CHECKS: 3,
  },
} as const;