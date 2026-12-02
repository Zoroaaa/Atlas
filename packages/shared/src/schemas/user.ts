/**
 * 用户/收藏/历史相关请求契约 — 前后端共用同一份 zod schema
 */
import { z } from 'zod';
import { VALIDATION_RULES, VALIDATION_PATTERNS } from '../validations';

const R = VALIDATION_RULES;

export const updateSettingsSchema = z.object({
  settings: z.record(z.string(), z.unknown()),
});

/** 资料更新：用户名规则与注册保持一致，避免两处口径分叉 */
export const updateProfileSchema = z.object({
  username: z
    .string()
    .min(R.USERNAME.MIN_LENGTH, `用户名至少${R.USERNAME.MIN_LENGTH}个字符`)
    .max(R.USERNAME.MAX_LENGTH, `用户名最多${R.USERNAME.MAX_LENGTH}个字符`)
    .regex(VALIDATION_PATTERNS.USERNAME, '用户名只能包含字母、数字和下划线'),
});

export const addFavoriteSchema = z.object({
  title: z.string().min(1, '标题不能为空').max(R.FAVORITES.TITLE_MAX_LENGTH, `标题最多${R.FAVORITES.TITLE_MAX_LENGTH}个字符`),
  subtitle: z.string().max(R.FAVORITES.SUBTITLE_MAX_LENGTH, `副标题最多${R.FAVORITES.SUBTITLE_MAX_LENGTH}个字符`).optional().nullable(),
  url: z.string().url('请输入有效的URL').max(R.FAVORITES.URL_MAX_LENGTH, `URL最多${R.FAVORITES.URL_MAX_LENGTH}个字符`),
  icon: z.string().max(R.FAVORITES.ICON_MAX_LENGTH, `图标最多${R.FAVORITES.ICON_MAX_LENGTH}个字符`).optional().nullable(),
  keyword: z.string().max(R.KEYWORD.MAX_LENGTH, `关键词最多${R.KEYWORD.MAX_LENGTH}个字符`).optional(),
  code: z.string().max(200).optional().nullable(),
  cover: z.string().max(2000).optional().nullable(),
  actors: z.string().max(2000).optional().nullable(),
  duration: z.string().max(200).optional().nullable(),
  tags: z.string().max(2000).optional().nullable(),
  releaseDate: z.string().max(200).optional().nullable(),
  publisher: z.string().max(500).optional().nullable(),
  magnetLink: z.string().max(2000).optional().nullable(),
  status: z.string().max(50).optional(),
  groupId: z.string().max(64).optional().nullable(),
});

// ── 收藏分组 ─────────────────────────────
// 分组名统一 trim 后校验，避免纯空格分组名进入数据库
export const createFavoriteGroupSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, '分组名称不能为空')
    .max(R.FAVORITE_GROUPS.NAME_MAX_LENGTH, `分组名称最多${R.FAVORITE_GROUPS.NAME_MAX_LENGTH}个字符`),
});

export const renameFavoriteGroupSchema = createFavoriteGroupSchema;

export const reorderFavoriteGroupsSchema = z.object({
  ids: z
    .array(z.string().min(1))
    .min(1, '请提供分组排序')
    .max(R.FAVORITE_GROUPS.MAX_COUNT, `一次最多调整${R.FAVORITE_GROUPS.MAX_COUNT}个分组`),
});

/** groupId 为 null 表示移回「未分组」 */
export const moveFavoriteGroupSchema = z.object({
  groupId: z.string().min(1, '分组ID不能为空').max(64).nullable(),
});

export const batchFavoriteIdsSchema = z.object({
  ids: z.array(z.string().min(1)).min(1, '请提供要操作的收藏ID').max(100, '一次最多操作100条收藏'),
});

export const batchMoveFavoritesSchema = z.object({
  ids: z.array(z.string().min(1)).min(1, '请提供要移动的收藏ID').max(100, '一次最多移动100条收藏'),
  groupId: z.string().min(1, '分组ID不能为空').max(64).nullable(),
});

export const updateSearchHistorySchema = z.object({
  title: z.string().optional().nullable(),
  subtitle: z.string().optional().nullable(),
  code: z.string().optional().nullable(),
  actors: z.string().optional().nullable(),
  duration: z.string().optional().nullable(),
  tags: z.string().optional().nullable(),
  releaseDate: z.string().optional().nullable(),
  publisher: z.string().optional().nullable(),
  keyword: z.string().optional().nullable(),
});

export const batchDeleteSearchHistorySchema = z.object({
  ids: z.array(z.string()).min(1, '请提供要删除的历史记录ID').max(100, '一次最多删除100条记录'),
});

export const updateFavoriteStatusSchema = z.object({
  status: z.enum(['want', 'watched'], { message: '状态必须是 want 或 watched' }),
});

export const updateSourceConfigSchema = z.object({
  isEnabled: z.boolean().optional(),
  customPriority: z.number().int().min(1).max(10).optional().nullable(),
  customName: z.string().max(R.USER_CONFIG.CUSTOM_NAME_MAX_LENGTH).optional().nullable(),
  customSubtitle: z.string().max(R.USER_CONFIG.CUSTOM_SUBTITLE_MAX_LENGTH).optional().nullable(),
  customIcon: z.string().max(R.USER_CONFIG.CUSTOM_ICON_MAX_LENGTH).optional().nullable(),
  notes: z.string().max(R.USER_CONFIG.NOTES_MAX_LENGTH).optional().nullable(),
});

export type UpdateSettingsRequest = z.infer<typeof updateSettingsSchema>;
export type UpdateProfileRequest = z.infer<typeof updateProfileSchema>;
export type AddFavoriteRequest = z.infer<typeof addFavoriteSchema>;
export type UpdateSearchHistoryRequest = z.infer<typeof updateSearchHistorySchema>;
export type BatchDeleteSearchHistoryRequest = z.infer<typeof batchDeleteSearchHistorySchema>;
export type UpdateFavoriteStatusRequest = z.infer<typeof updateFavoriteStatusSchema>;
export type CreateFavoriteGroupRequest = z.infer<typeof createFavoriteGroupSchema>;
export type RenameFavoriteGroupRequest = z.infer<typeof renameFavoriteGroupSchema>;
export type ReorderFavoriteGroupsRequest = z.infer<typeof reorderFavoriteGroupsSchema>;
export type MoveFavoriteGroupRequest = z.infer<typeof moveFavoriteGroupSchema>;
export type BatchFavoriteIdsRequest = z.infer<typeof batchFavoriteIdsSchema>;
export type BatchMoveFavoritesRequest = z.infer<typeof batchMoveFavoritesSchema>;
export type UpdateUserSourceConfigRequest = z.infer<typeof updateSourceConfigSchema>;
