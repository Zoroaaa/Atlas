/**
 * 在线播放平台业务：系统平台与用户私有平台的查询、归属校验、数量上限与写操作编排。
 *
 * 约束：系统平台只有管理员可写；普通用户只能写 owner_id = 自己 的行。
 * 当前只服务 JAV 在线播放入口，category 固定 jav，表结构已为其它类别预留。
 */
import type { CreatePlayPlatformRequest, UpdatePlayPlatformRequest, PlayPlatform } from '@codeseek/shared';
import { generateId } from '@/utils';
import { VALIDATION_RULES } from '@/constants';
import {
  listVisiblePlayPlatforms,
  listSystemPlayPlatforms,
  findPlayPlatformById,
  findDuplicatePlayPlatform,
  countUserPlayPlatforms,
  insertPlayPlatform,
  updatePlayPlatform,
  softDeletePlayPlatform,
  toPlayPlatformDto,
} from '@/repositories/play-platform-repository';

const R = VALIDATION_RULES;

export const PLAY_PLATFORM_CATEGORY = 'jav';

/** 领域错误：由路由层映射为统一 HTTP 响应 */
export class PlayPlatformError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: 400 | 403 | 404 = 400
  ) {
    super(message);
    this.name = 'PlayPlatformError';
  }
}

/** 校验并规范化写入字段，避免全空格名称绕过 zod 的 min(1) */
function normalizeInput(input: CreatePlayPlatformRequest | UpdatePlayPlatformRequest) {
  const name = input.name?.trim();
  const urlTemplate = input.urlTemplate?.trim();
  if (input.name !== undefined && !name) {
    throw new PlayPlatformError('VALIDATION_ERROR', '平台名称不能为空');
  }
  if (input.urlTemplate !== undefined && !urlTemplate) {
    throw new PlayPlatformError('VALIDATION_ERROR', '播放地址模板不能为空');
  }
  return { name, urlTemplate };
}

async function assertNoDuplicate(
  db: D1Database,
  ownerId: string | null,
  name: string,
  excludeId?: string
): Promise<void> {
  const duplicate = await findDuplicatePlayPlatform(
    db,
    ownerId,
    PLAY_PLATFORM_CATEGORY,
    name,
    excludeId
  );
  if (duplicate) {
    throw new PlayPlatformError('DUPLICATE_ERROR', '平台名称已存在');
  }
}

/** 用户可见平台：系统平台 + 本人私有平台 */
export async function getVisiblePlatforms(
  db: D1Database,
  userId: string
): Promise<{ system: PlayPlatform[]; mine: PlayPlatform[] }> {
  return listVisiblePlayPlatforms(db, userId, PLAY_PLATFORM_CATEGORY);
}

/** 管理后台：系统平台列表 */
export async function listSystemPlatforms(db: D1Database): Promise<PlayPlatform[]> {
  return listSystemPlayPlatforms(db, PLAY_PLATFORM_CATEGORY);
}

// ── 用户私有平台 ─────────────────────────────────────

export async function createUserPlatform(
  db: D1Database,
  userId: string,
  input: CreatePlayPlatformRequest
): Promise<PlayPlatform> {
  const { name, urlTemplate } = normalizeInput(input);
  if (!name || !urlTemplate) {
    throw new PlayPlatformError('VALIDATION_ERROR', '请填写平台名称和播放地址模板');
  }

  const total = await countUserPlayPlatforms(db, userId, PLAY_PLATFORM_CATEGORY);
  if (total >= R.PLAY_PLATFORM.MAX_USER_COUNT) {
    throw new PlayPlatformError(
      'VALIDATION_ERROR',
      `个人在线播放平台最多${R.PLAY_PLATFORM.MAX_USER_COUNT}个`
    );
  }
  await assertNoDuplicate(db, userId, name);

  const id = generateId();
  const now = Date.now();
  await insertPlayPlatform(db, {
    id,
    category: PLAY_PLATFORM_CATEGORY,
    name,
    urlTemplate,
    trailingSlash: input.trailingSlash ?? false,
    displayOrder: input.displayOrder ?? 999,
    ownerId: userId,
    now,
  });
  const created = await findPlayPlatformById(db, id);
  if (!created) throw new PlayPlatformError('SERVER_ERROR', '创建平台失败', 400);
  return toPlayPlatformDto(created);
}

export async function updateUserPlatform(
  db: D1Database,
  userId: string,
  platformId: string,
  input: UpdatePlayPlatformRequest
): Promise<PlayPlatform> {
  const existing = await requireOwnPlatform(db, userId, platformId);
  const { name, urlTemplate } = normalizeInput(input);
  if (name && name.toLowerCase() !== existing.name.toLowerCase()) {
    await assertNoDuplicate(db, userId, name, platformId);
  }

  await updatePlayPlatform(
    db,
    platformId,
    {
      name,
      urlTemplate,
      trailingSlash: input.trailingSlash,
      displayOrder: input.displayOrder,
    },
    Date.now()
  );
  const updated = await findPlayPlatformById(db, platformId);
  if (!updated) throw new PlayPlatformError('SERVER_ERROR', '更新平台失败');
  return toPlayPlatformDto(updated);
}

export async function deleteUserPlatform(
  db: D1Database,
  userId: string,
  platformId: string
): Promise<void> {
  await requireOwnPlatform(db, userId, platformId);
  await softDeletePlayPlatform(db, platformId, Date.now());
}

/** 归属校验：用户只能操作自己的平台 */
async function requireOwnPlatform(db: D1Database, userId: string, platformId: string) {
  const existing = await findPlayPlatformById(db, platformId);
  if (!existing || existing.is_active !== 1) {
    throw new PlayPlatformError('NOT_FOUND', '在线播放平台不存在', 404);
  }
  if (existing.owner_id !== userId) {
    throw new PlayPlatformError('FORBIDDEN', '无权操作他人的在线播放平台', 403);
  }
  return existing;
}

// ── 系统平台 ─────────────────────────────────────────

export async function createSystemPlatform(
  db: D1Database,
  input: CreatePlayPlatformRequest
): Promise<PlayPlatform> {
  const { name, urlTemplate } = normalizeInput(input);
  if (!name || !urlTemplate) {
    throw new PlayPlatformError('VALIDATION_ERROR', '请填写平台名称和播放地址模板');
  }
  await assertNoDuplicate(db, null, name);

  const id = generateId();
  const now = Date.now();
  await insertPlayPlatform(db, {
    id,
    category: PLAY_PLATFORM_CATEGORY,
    name,
    urlTemplate,
    trailingSlash: input.trailingSlash ?? false,
    displayOrder: input.displayOrder ?? 999,
    ownerId: null,
    now,
  });
  const created = await findPlayPlatformById(db, id);
  if (!created) throw new PlayPlatformError('SERVER_ERROR', '创建平台失败');
  return toPlayPlatformDto(created);
}

export async function updateSystemPlatform(
  db: D1Database,
  platformId: string,
  input: UpdatePlayPlatformRequest
): Promise<PlayPlatform> {
  const existing = await requireSystemPlatform(db, platformId);
  const { name, urlTemplate } = normalizeInput(input);
  if (name && name.toLowerCase() !== existing.name.toLowerCase()) {
    await assertNoDuplicate(db, null, name, platformId);
  }

  await updatePlayPlatform(
    db,
    platformId,
    {
      name,
      urlTemplate,
      trailingSlash: input.trailingSlash,
      displayOrder: input.displayOrder,
    },
    Date.now()
  );
  const updated = await findPlayPlatformById(db, platformId);
  if (!updated) throw new PlayPlatformError('SERVER_ERROR', '更新平台失败');
  return toPlayPlatformDto(updated);
}

export async function deleteSystemPlatform(
  db: D1Database,
  platformId: string
): Promise<void> {
  await requireSystemPlatform(db, platformId);
  await softDeletePlayPlatform(db, platformId, Date.now());
}

async function requireSystemPlatform(db: D1Database, platformId: string) {
  const existing = await findPlayPlatformById(db, platformId);
  if (!existing || existing.is_active !== 1) {
    throw new PlayPlatformError('NOT_FOUND', '在线播放平台不存在', 404);
  }
  if (existing.owner_id !== null) {
    throw new PlayPlatformError('FORBIDDEN', '该平台不属于系统数据', 403);
  }
  return existing;
}
