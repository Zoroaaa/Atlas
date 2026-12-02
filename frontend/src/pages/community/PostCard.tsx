/**
 * 社区帖子卡片：列表页与「相关推荐」共用。
 * 数据来源：props.post，contentData 为 JSON 字符串，解析失败按空对象处理。
 * 约束：未传入 onLike / onFavorite 时不渲染对应按钮，避免无效点击。
 */
import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { clsx } from 'clsx';
import { Heart, Star, MessageSquare, Eye, Bookmark, Users, Film, Tv, BookOpen, Library, Download } from 'lucide-react';
import { Card, Badge, ProxyImage } from '@/components/ui';
import type { CommunityPost } from '@/types/community';
import { normalizeImageUrl } from '@/utils/imageProxy';

interface PostCardProps {
  post: CommunityPost;
  onLike?: (postId: string) => void;
  onFavorite?: (postId: string) => void;
  onClick?: (postId: string) => void;
}

// 类型 → 图标 / 底色 / 徽章样式；新增类型需同步 types 与详情页渲染器
const POST_TYPE_CONFIG = {
  jav: { icon: Film, color: 'bg-rose-500', badgeVariant: 'error' as const },
  anime: { icon: Tv, color: 'bg-rose-500', badgeVariant: 'accent' as const },
  movie: { icon: Film, color: 'bg-amber-500', badgeVariant: 'primary' as const },
  manga: { icon: BookOpen, color: 'bg-violet-500', badgeVariant: 'primary' as const },
  novel: { icon: Library, color: 'bg-emerald-500', badgeVariant: 'primary' as const },
  actress: { icon: Users, color: 'bg-pink-500', badgeVariant: 'accent' as const },
};

/** 帖子卡片；点击整卡触发 onClick，点赞 / 收藏按钮阻止冒泡。 */
export const PostCard: React.FC<PostCardProps> = ({ post, onLike, onFavorite, onClick }) => {
  const { t } = useTranslation(['communityPages']);
  const [likeAnimating, setLikeAnimating] = useState(false);
  const [favAnimating, setFavAnimating] = useState(false);
  const typeConfig = POST_TYPE_CONFIG[post.postType];
  const TypeIcon = typeConfig.icon;

  // 7 天（604800000ms）以内显示相对时间，超过则直接显示日期
  const formatDate = (timestamp: number) => {
    if (!timestamp) return '';
    const d = new Date(timestamp);
    const now = Date.now();
    const diff = now - timestamp;
    if (diff < 60000) return t('communityPages:postCard.justNow');
    if (diff < 3600000) return t('communityPages:postCard.minutesAgo', { count: Math.floor(diff / 60000) });
    if (diff < 86400000) return t('communityPages:postCard.hoursAgo', { count: Math.floor(diff / 3600000) });
    if (diff < 604800000) return t('communityPages:postCard.daysAgo', { count: Math.floor(diff / 86400000) });
    return d.toLocaleDateString('zh-CN');
  };

  let contentData: Record<string, any> = {};
  try {
    contentData = typeof post.contentData === 'string' ? JSON.parse(post.contentData) : (post.contentData || {});
  } catch {
    contentData = {};
  }

  const handleLike = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (onLike) {
      setLikeAnimating(true);
      onLike(post.id);
      setTimeout(() => setLikeAnimating(false), 400);
    }
  };

  const handleFavorite = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (onFavorite) {
      setFavAnimating(true);
      onFavorite(post.id);
      setTimeout(() => setFavAnimating(false), 400);
    }
  };

  const handleClick = () => {
    if (onClick) onClick(post.id);
  };

  return (
    <Card
      className="overflow-hidden group cursor-pointer"
      hover
      onClick={handleClick}
      padding="none"
    >
      <div className="relative aspect-[16/10] max-h-[200px] overflow-hidden bg-stone-100 dark:bg-stone-800" onClick={(e) => e.stopPropagation()}>
        {post.coverImage ? (
          <ProxyImage
            src={normalizeImageUrl(post.coverImage)}
            alt={post.title}
            className="w-full h-full object-contain transition-transform duration-500 group-hover:scale-105"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center">
            <TypeIcon className="w-16 h-16 text-stone-300 dark:text-stone-600" />
          </div>
        )}

        <div className="absolute top-3 left-3">
          <Badge variant={typeConfig.badgeVariant} size="sm">
            <TypeIcon className="w-3 h-3 mr-1" />
            {t(`communityPages:postCard.types.${post.postType}`)}
          </Badge>
        </div>

        <div className="absolute top-3 right-3 flex gap-1.5">
          {post.postType === 'jav' && contentData.actresses?.length > 0 && (
            <Badge variant="default" size="sm" className="bg-black/60 text-white backdrop-blur-sm border-0">
              <Users className="w-3 h-3 mr-1" />
              {contentData.actresses.length}
            </Badge>
          )}
          {post.postType === 'anime' && (() => {
            const resCount = (contentData.nyaa?.length || 0) + (contentData.mikan?.length || 0) + (contentData.animetosho?.length || 0) + (contentData.dmhy?.length || 0);
            const rating = contentData.bgm?.[0]?.rating;
            return (resCount > 0 || rating) ? (
              <Badge variant="default" size="sm" className="bg-black/60 text-white backdrop-blur-sm border-0">
                {rating ? <><Star className="w-3 h-3 mr-1 fill-current" />{rating}</> : <><Download className="w-3 h-3 mr-1" />{resCount}</>}
              </Badge>
            ) : null;
          })()}
          {post.postType === 'movie' && contentData.results?.[0]?.rating > 0 && (
            <Badge variant="default" size="sm" className="bg-black/60 text-white backdrop-blur-sm border-0">
              <Star className="w-3 h-3 mr-1 fill-current" />
              {contentData.results[0].rating}
            </Badge>
          )}
          {post.postType === 'manga' && contentData.manga?.length > 0 && (
            <Badge variant="default" size="sm" className="bg-black/60 text-white backdrop-blur-sm border-0">
              <BookOpen className="w-3 h-3 mr-1" />
              {contentData.manga.length}
            </Badge>
          )}
          {post.postType === 'novel' && contentData.novels?.length > 0 && (
            <Badge variant="default" size="sm" className="bg-black/60 text-white backdrop-blur-sm border-0">
              <Library className="w-3 h-3 mr-1" />
              {contentData.novels.length}
            </Badge>
          )}
          {post.postType === 'actress' && contentData.cup && (
            <Badge variant="default" size="sm" className="bg-black/60 text-white backdrop-blur-sm border-0">
              {contentData.cup} Cup
            </Badge>
          )}
        </div>

        <div className="absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-black/70 to-transparent" />

        <div className="absolute bottom-3 left-3 flex items-center gap-1 text-white/90 text-xs">
          <Eye className="w-3.5 h-3.5" />
          <span>{post.viewCount.toLocaleString()}</span>
        </div>
      </div>

      <div className="p-4 space-y-3">
        <h3 className="font-semibold text-stone-900 dark:text-stone-100 text-sm leading-snug line-clamp-1 break-words" title={post.title}>
          {post.title}
        </h3>

        {post.caption && (
          <p className="text-xs text-stone-500 dark:text-stone-400 line-clamp-2 leading-relaxed">
            {post.caption.length > 50 ? post.caption.slice(0, 50) + '...' : post.caption}
          </p>
        )}

        <div className="flex items-center gap-2">
          {/* users 表没有头像列，后端也不返回 userAvatar；统一用首字母占位。
              头像与作者名都可进入作者主页，头像补 aria-label 保证键盘与读屏可用。 */}
          <Link
            to={`/community/author/${post.userId}`}
            onClick={(event) => event.stopPropagation()}
            aria-label={t('communityPages:postCard.viewAuthor', {
              name: post.userName || t('communityPages:postCard.anonymous'),
            })}
            title={t('communityPages:postCard.viewAuthor', {
              name: post.userName || t('communityPages:postCard.anonymous'),
            })}
            className="w-6 h-6 shrink-0 rounded-full bg-gradient-to-br from-[#d4a853] to-[#f59e0b] flex items-center justify-center text-[10px] font-bold text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-500"
          >
            {post.userName?.charAt(0)?.toUpperCase() || '?'}
          </Link>
          <Link
            to={`/community/author/${post.userId}`}
            onClick={(event) => event.stopPropagation()}
            className="text-xs text-stone-600 hover:text-primary-500 dark:text-stone-400 dark:hover:text-primary-300 truncate flex-1"
          >
            {post.userName || t('communityPages:postCard.anonymous')}
          </Link>
          <span className="text-xs text-stone-400 whitespace-nowrap">{formatDate(post.createdAt)}</span>
        </div>

        {post.tags && post.tags.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {post.tags.slice(0, 3).map((tag, idx) => (
              <span
                key={idx}
                className="px-2 py-0.5 text-[10px] rounded-full bg-stone-100 dark:bg-stone-700 text-stone-600 dark:text-stone-400"
              >
                {tag}
              </span>
            ))}
            {post.tags.length > 3 && (
              <span className="px-2 py-0.5 text-[10px] rounded-full bg-stone-100 dark:bg-stone-700 text-stone-400">
                +{post.tags.length - 3}
              </span>
            )}
          </div>
        )}

        <div className="flex items-center justify-between pt-2 border-t border-stone-100 dark:border-stone-700/50">
          <div className="flex items-center gap-3 text-xs text-stone-500">
            <MessageSquare className="w-3.5 h-3.5" />
            <span>{post.commentCount}</span>
          </div>

          <div className="flex items-center gap-1">
            {onLike && (
            <button
              onClick={handleLike}
              className={clsx(
                'p-1.5 rounded-lg transition-all duration-200',
                post.isLiked
                  ? 'text-red-500'
                  : 'text-stone-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20',
                likeAnimating && 'animate-bounce'
              )}
              title={post.isLiked ? t('communityPages:postCard.unlike') : t('communityPages:postCard.like')}
            >
              <Heart
                className={clsx(
                  'w-4 h-4 transition-all duration-300',
                  post.isLiked && 'fill-current scale-110',
                  likeAnimating && 'animate-ping'
                )}
              />
              <span className="ml-1 text-xs">{post.likeCount}</span>
            </button>
            )}

            {onFavorite && (
            <button
              onClick={handleFavorite}
              className={clsx(
                'p-1.5 rounded-lg transition-all duration-200 ml-1',
                post.isFavorited
                  ? 'text-amber-500'
                  : 'text-stone-400 hover:text-amber-500 hover:bg-amber-50 dark:hover:bg-amber-900/20',
                favAnimating && 'animate-bounce'
              )}
              title={post.isFavorited ? t('communityPages:postCard.unfavorite') : t('communityPages:postCard.favorite')}
            >
              <Bookmark
                className={clsx(
                  'w-4 h-4 transition-all duration-300',
                  post.isFavorited && 'fill-current scale-110',
                  favAnimating && 'animate-ping'
                )}
              />
            </button>
            )}
          </div>
        </div>
      </div>
    </Card>
  );
};
