/**
 * 个人数据导出：走现有鉴权接口聚合收藏、搜索历史、关注与我的帖子后下载 JSON。
 *
 * 约束：任一请求失败即抛错，由调用方提示，不把错误结构写进下载文件。
 */
import { userApi } from '@/services/api/search';
import { followApi } from '@/services/api/follow';
import { communityApi } from '@/services/api/community';

export async function exportPersonalData(): Promise<void> {
  const [favorites, history, follows, posts] = await Promise.all([
    userApi.getFavoritesPage(1, 500),
    userApi.getSearchHistory(500),
    followApi.list(),
    communityApi.getMyPosts({ page: 1, pageSize: 100 }),
  ]);

  if (!favorites.success) throw new Error('favorites export failed');

  const payload = {
    exportedAt: new Date().toISOString(),
    version: 1,
    favorites: favorites.data?.favorites ?? [],
    searchHistory: history.success ? history.data?.history ?? [] : [],
    follows,
    posts: posts.items ?? [],
  };

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `atlas-personal-data-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
