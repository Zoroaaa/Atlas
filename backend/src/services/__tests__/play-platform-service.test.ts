/**
 * 在线播放平台服务测试：归属、重名与数量上限是最容易被绕过的边界。
 *
 * 只 mock 仓储层，验证服务层的权限判断与规范化，不依赖真实 D1。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/repositories/play-platform-repository', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/repositories/play-platform-repository')>();
  return {
    ...actual,
    listVisiblePlayPlatforms: vi.fn(),
    listSystemPlayPlatforms: vi.fn(),
    findPlayPlatformById: vi.fn(),
    findDuplicatePlayPlatform: vi.fn(),
    countUserPlayPlatforms: vi.fn(),
    insertPlayPlatform: vi.fn(),
    updatePlayPlatform: vi.fn(),
    softDeletePlayPlatform: vi.fn(),
  };
});

import {
  createUserPlatform,
  updateUserPlatform,
  deleteUserPlatform,
  updateSystemPlatform,
} from '../play-platform-service';
import * as repo from '@/repositories/play-platform-repository';
import type { PlayPlatformRow } from '@/repositories/play-platform-repository';

const platformRow = (overrides: Partial<PlayPlatformRow> = {}): PlayPlatformRow => ({
  id: 'p1',
  category: 'jav',
  name: 'MissAV',
  url_template: 'https://missav.ws/cn/search/{code}',
  trailing_slash: 0,
  display_order: 1,
  is_active: 1,
  owner_id: 'u1',
  created_at: 1,
  updated_at: 1,
  ...overrides,
});

beforeEach(() => {
  vi.mocked(repo.findPlayPlatformById).mockReset();
  vi.mocked(repo.findDuplicatePlayPlatform).mockReset().mockResolvedValue(null);
  vi.mocked(repo.countUserPlayPlatforms).mockReset().mockResolvedValue(0);
  vi.mocked(repo.insertPlayPlatform).mockReset().mockResolvedValue(undefined);
  vi.mocked(repo.updatePlayPlatform).mockReset().mockResolvedValue(undefined);
  vi.mocked(repo.softDeletePlayPlatform).mockReset().mockResolvedValue(undefined);
});

describe('创建个人平台', () => {
  it('重名时拒绝创建', async () => {
    vi.mocked(repo.findDuplicatePlayPlatform).mockResolvedValue({ id: 'dup' });

    await expect(
      createUserPlatform({} as D1Database, 'u1', {
        name: 'MissAV',
        urlTemplate: 'https://example.com/{code}',
      })
    ).rejects.toMatchObject({ code: 'DUPLICATE_ERROR' });
  });

  it('达到个人上限时拒绝创建', async () => {
    vi.mocked(repo.countUserPlayPlatforms).mockResolvedValue(50);

    await expect(
      createUserPlatform({} as D1Database, 'u1', {
        name: 'MySite',
        urlTemplate: 'https://example.com/{code}',
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('名称与地址模板会去除首尾空格并按本人归属写入', async () => {
    vi.mocked(repo.findPlayPlatformById).mockResolvedValue(
      platformRow({ name: 'MySite', url_template: 'https://example.com/{code}' })
    );

    await createUserPlatform({} as D1Database, 'u1', {
      name: '  MySite  ',
      urlTemplate: '  https://example.com/{code}  ',
    });

    expect(repo.insertPlayPlatform).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        name: 'MySite',
        urlTemplate: 'https://example.com/{code}',
        ownerId: 'u1',
      })
    );
  });

  it('全空格名称会被拒绝', async () => {
    await expect(
      createUserPlatform({} as D1Database, 'u1', {
        name: '   ',
        urlTemplate: 'https://example.com/{code}',
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});

describe('修改与删除个人平台', () => {
  it('不能修改他人的平台', async () => {
    vi.mocked(repo.findPlayPlatformById).mockResolvedValue(platformRow({ owner_id: 'other' }));

    await expect(updateUserPlatform({} as D1Database, 'u1', 'p1', { name: 'NewName' }))
      .rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 });
  });

  it('不能修改系统平台', async () => {
    vi.mocked(repo.findPlayPlatformById).mockResolvedValue(platformRow({ owner_id: null }));

    await expect(updateUserPlatform({} as D1Database, 'u1', 'p1', { name: 'NewName' }))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('修改自己的平台时重名检查排除自身', async () => {
    vi.mocked(repo.findPlayPlatformById)
      .mockResolvedValueOnce(platformRow())
      .mockResolvedValueOnce(platformRow({ name: 'NewName' }));

    await updateUserPlatform({} as D1Database, 'u1', 'p1', { name: 'NewName' });

    expect(repo.findDuplicatePlayPlatform).toHaveBeenCalledWith(
      expect.anything(),
      'u1',
      'jav',
      'NewName',
      'p1'
    );
  });

  it('不能删除他人的平台', async () => {
    vi.mocked(repo.findPlayPlatformById).mockResolvedValue(platformRow({ owner_id: 'other' }));

    await expect(deleteUserPlatform({} as D1Database, 'u1', 'p1'))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(repo.softDeletePlayPlatform).not.toHaveBeenCalled();
  });
});

describe('系统平台维护', () => {
  it('不能把用户私有平台当系统平台修改', async () => {
    vi.mocked(repo.findPlayPlatformById).mockResolvedValue(platformRow());

    await expect(updateSystemPlatform({} as D1Database, 'p1', { name: 'NewName' }))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('系统平台重名检查只比较系统数据', async () => {
    vi.mocked(repo.findPlayPlatformById)
      .mockResolvedValueOnce(platformRow({ owner_id: null }))
      .mockResolvedValueOnce(platformRow({ owner_id: null, name: 'NewName' }));

    await updateSystemPlatform({} as D1Database, 'p1', { name: 'NewName' });

    expect(repo.findDuplicatePlayPlatform).toHaveBeenCalledWith(
      expect.anything(),
      null,
      'jav',
      'NewName',
      'p1'
    );
  });
});
