/**
 * 在线播放平台请求契约 — 前后端共用同一份 zod schema。
 *
 * 约束：URL 模板必须包含 {code} 占位符，否则生成不出有效播放链接。
 */
import { z } from 'zod';
import { VALIDATION_RULES } from '../validations';

const R = VALIDATION_RULES;

const urlTemplateSchema = z
  .string()
  .min(1, '播放地址模板不能为空')
  .max(R.PLAY_PLATFORM.URL_MAX_LENGTH, `播放地址模板最多${R.PLAY_PLATFORM.URL_MAX_LENGTH}个字符`)
  .regex(/^https?:\/\/.+/, '播放地址模板格式不正确')
  .refine((value) => value.includes('{code}'), '播放地址模板必须包含 {code} 占位符');

const nameSchema = z
  .string()
  .min(1, '平台名称不能为空')
  .max(R.PLAY_PLATFORM.NAME_MAX_LENGTH, `平台名称最多${R.PLAY_PLATFORM.NAME_MAX_LENGTH}个字符`);

export const createPlayPlatformSchema = z.object({
  name: nameSchema,
  urlTemplate: urlTemplateSchema,
  trailingSlash: z.boolean().optional(),
  displayOrder: z.number().int().min(0).max(9999).optional(),
});

export const updatePlayPlatformSchema = z.object({
  name: nameSchema.optional(),
  urlTemplate: urlTemplateSchema.optional(),
  trailingSlash: z.boolean().optional(),
  displayOrder: z.number().int().min(0).max(9999).optional(),
});

export type CreatePlayPlatformRequest = z.infer<typeof createPlayPlatformSchema>;
export type UpdatePlayPlatformRequest = z.infer<typeof updatePlayPlatformSchema>;
