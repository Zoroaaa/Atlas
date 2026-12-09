export type { User, UserSettings, LoginRequest, RegisterRequest, AuthResponse,
  ForgotPasswordRequest, ResetPasswordRequest, ChangePasswordRequest,
  DeleteAccountRequest, SendVerificationCodeRequest, VerificationStatusResponse,
  TokenVerifyResponse, UserLoginLog, EmailChangeRequest,
  SendEmailChangeCodeRequest, VerifyEmailChangeCodeRequest,
  SendRegistrationCodeRequest, VerifyCurrentEmailRequest, CancelEmailChangeRequest } from './auth';
export { DEFAULT_USER_SETTINGS } from './auth';

export type { SearchHistoryItem, FavoriteItem, FavoriteGroup, SearchResult,
  SearchRequest, SearchResponse, SearchSuggestion,
  AddFavoriteRequest, SaveSearchHistoryRequest, SearchStats } from './search';

export type { SourceStatus, SiteType, SearchSource, Category,
  MajorCategory, SourceCheckResult, UserSourceConfig, SourceStats,
  SourceHealthStatus, SourceHealthResult,
  CreateMajorCategoryRequest, UpdateMajorCategoryRequest,
  CreateCategoryRequest, UpdateCategoryRequest,
  CreateSourceRequest, UpdateSourceRequest,
  UpdateUserSourceConfigRequest, BatchUpdateUserSourceConfigRequest } from './source';

export type { PlayPlatform, CreatePlayPlatformRequest, UpdatePlayPlatformRequest } from './play-platform';

export type { PostStatus, PostType, LikeType,
  CommunityPost, CommunityTag, CommunityComment,
  CreatePostRequest, UpdatePostRequest, CreateCommentRequest,
  CreateTagRequest, UpdateTagRequest, UpdatePostStatusRequest, ReportRequest,
  CommunityUserStats } from './community';

export type { ApiError, ApiSuccess, ApiResponse,
  PaginatedResponse, PaginationParams } from './common';

export type { DataRecordType, DataRecordStatus, DataSourceType,
  DataRecordSource, DataRecord, DataRecordDetail,
  DataStorageStats, DataStorageTrends, DataRecordsQuery,
  JavDetailFieldName, JavDetailStatus, JavDetailStats, JavDetailJobFilter,
  JavDetailJob, JavDetailFailure, JavDetailJobView } from './data-storage';

// ── 由 zod schema 推导的请求契约类型 ──
export type {
  UpdateSettingsRequest,
  UpdateProfileRequest,
  UpdateSearchHistoryRequest,
  BatchDeleteSearchHistoryRequest,
  UpdateFavoriteStatusRequest,
  CreateFavoriteGroupRequest,
  RenameFavoriteGroupRequest,
  ReorderFavoriteGroupsRequest,
  MoveFavoriteGroupRequest,
  BatchFavoriteIdsRequest,
  BatchMoveFavoritesRequest,
} from '../schemas/user';
export type { ReportErrorRequest, BatchSourceStatusRequest } from '../schemas/system';
export type {
  UpdateUserRoleRequest,
  UpdateUserStatusRequest,
  HandleReportRequest,
  UpdateDataRecordStatusRequest,
} from '../schemas/admin';
export type { ConfigImportRequest, AnalyticsEvent, UpdateConfigRequest, TestEmailRequest } from '../schemas/config';
export type { AnnouncementCreateRequest, AnnouncementUpdateRequest } from '../schemas/announcement';
export type { FeedbackCreateRequest, FeedbackUpdateRequest } from '../schemas/feedback';
export type { JavRelatedRequest } from '../schemas/recommend';
