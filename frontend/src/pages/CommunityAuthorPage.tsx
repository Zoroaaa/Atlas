/**
 * 社区作者主页（/community/author/:userId）：只读展示作者信息与活跃帖子。
 *
 * 约束：挂载在 CommunityPanelLayout 下，不重复渲染外壳；不新增作者关注模型，
 * 避免与实体关注体系冲突；帖子卡片复用 PostCard。
 */
import React, { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, UserRound } from 'lucide-react';
import { communityApi } from '@/services/api/community';
import { EmptyBlock, LoadingBlock, Pagination } from '@/components/workbench';
import { PostCard } from '@/pages/community/PostCard';

const PAGE_SIZE = 20;

export const CommunityAuthorPage: React.FC = () => {
  const { t } = useTranslation(['communityPages']);
  const navigate = useNavigate();
  const { userId } = useParams();
  const [page, setPage] = useState(1);

  const { data, isLoading } = useQuery({
    queryKey: ['community-author', userId, page],
    queryFn: () => communityApi.getAuthorPosts(userId!, { page, pageSize: PAGE_SIZE }),
    enabled: !!userId,
    staleTime: 60 * 1000,
  });

  const totalPages = Math.max(1, Math.ceil((data?.total ?? 0) / PAGE_SIZE));

  return (
    <div className="mx-auto w-full max-w-[1280px]">
      <div className="flex items-center gap-1 pb-3">
        <button
          type="button"
          onClick={() => navigate('/community')}
          className="inline-flex flex-none items-center gap-0.5 rounded-lg px-1.5 py-1.5 text-sm font-medium text-surface-600 transition-colors hover:bg-surface-100 hover:text-surface-900 dark:text-surface-300 dark:hover:bg-surface-800 dark:hover:text-surface-100"
        >
          <ChevronLeft className="h-5 w-5" aria-hidden="true" />
          <span>{t('communityPages:authorProfile.back')}</span>
        </button>
      </div>

      <div className="mb-5 flex items-center gap-3">
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#d4a853] to-[#f59e0b] text-base font-bold text-white">
          {data?.author?.username?.charAt(0)?.toUpperCase() || <UserRound className="h-5 w-5" />}
        </div>
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight text-surface-900 dark:text-surface-100">
            {data?.author?.username || t('communityPages:authorProfile.title')}
          </h1>
          {data?.author ? (
            <p className="mt-0.5 text-sm text-surface-500 dark:text-surface-400">
              {t('communityPages:authorProfile.postsCount', { count: data.author.postCount })}
            </p>
          ) : null}
        </div>
      </div>

      <div className="rounded-2xl border border-surface-200/70 bg-white p-4 shadow-sm dark:border-surface-800/70 dark:bg-[#111113] sm:p-6">
        {isLoading ? (
          <LoadingBlock rows={5} />
        ) : !data ? (
          <EmptyBlock
            icon={<UserRound className="h-7 w-7" />}
            title={t('communityPages:authorProfile.notFound')}
            className="bg-transparent"
          />
        ) : data.items.length === 0 ? (
          <EmptyBlock
            icon={<UserRound className="h-7 w-7" />}
            title={t('communityPages:authorProfile.empty')}
            className="bg-transparent"
          />
        ) : (
          <>
            <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {data.items.map((post) => (
                <PostCard
                  key={post.id}
                  post={post}
                  onClick={() => navigate(`/community/post/${post.id}`)}
                />
              ))}
            </div>
            {totalPages > 1 ? (
              <Pagination page={page} totalPages={totalPages} onChange={setPage} />
            ) : null}
          </>
        )}
      </div>
    </div>
  );
};

export default CommunityAuthorPage;
