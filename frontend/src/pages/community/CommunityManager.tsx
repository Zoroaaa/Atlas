import React, { useState, useEffect } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { Hash } from 'lucide-react';
import { Badge } from '@/components/ui';
import { useCommunityStore } from '@/stores/communityStore';
import { BrowseTab } from './BrowseTab';
import { MyPostsTab } from './MyPostsTab';
import { FavoritesTab } from './FavoritesTab';
import { TagsTab } from './TagsTab';

type TabKey = 'browse' | 'my-posts' | 'favorites' | 'tags';

export const CommunityManager: React.FC = () => {
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTag = searchParams.get('tags') || '';

  const toggleTagFilter = (tagName: string) => {
    const normalized = tagName.replace(/^#/, '');
    const next = new URLSearchParams(searchParams);
    if (activeTag === normalized) {
      next.delete('tags');
    } else {
      next.set('tags', normalized);
    }
    setSearchParams(next, { replace: true });
  };

  const pathToTab = (pathname: string): TabKey => {
    if (pathname === '/community/browse') return 'browse';
    if (pathname === '/community/my-shares') return 'my-posts';
    if (pathname === '/community/my-favorites') return 'favorites';
    if (pathname === '/community/tags') return 'tags';
    return 'browse';
  };

  const [activeTab, setActiveTab] = useState<TabKey>(() => pathToTab(location.pathname));

  useEffect(() => {
    setActiveTab(pathToTab(location.pathname));
  }, [location.pathname]);

  const { tags, fetchTags } = useCommunityStore();

  useEffect(() => {
    fetchTags();
  }, [fetchTags]);

  return (
    <div className="space-y-6">
      {/* 热门标签 - 仅发现页显示 */}
      {activeTab === 'browse' && tags.length > 0 && (
        <div className="flex items-center gap-3 flex-wrap">
          <Hash className="w-4 h-4 text-primary-500 shrink-0" />
          {[...tags]
            .sort((a, b) => (b.postsCount || 0) - (a.postsCount || 0))
            .map((t) => {
              const tagValue = t.tagName.replace(/^#/, '');
              const isSelected = activeTag === tagValue;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => toggleTagFilter(tagValue)}
                  aria-pressed={isSelected}
                  className="rounded-full transition-transform hover:scale-105 focus:outline-none"
                >
                  <Badge
                    variant="default"
                    size="md"
                    className={isSelected ? 'ring-2 ring-primary-500/70 font-semibold' : 'cursor-pointer'}
                    style={{
                      backgroundColor: isSelected ? t.tagColor + '28' : t.tagColor + '15',
                      color: t.tagColor,
                      border: `1px solid ${isSelected ? t.tagColor : t.tagColor + '30'}`,
                    }}
                  >
                    #{tagValue}
                    {(t.postsCount || 0) > 0 && (
                      <span className="ml-1 opacity-60">({t.postsCount})</span>
                    )}
                  </Badge>
                </button>
              );
            })}
        </div>
      )}

      <div className="min-h-[400px]">
        {activeTab === 'browse' && <BrowseTab />}
        {activeTab === 'my-posts' && <MyPostsTab />}
        {activeTab === 'favorites' && <FavoritesTab />}
        {activeTab === 'tags' && <TagsTab />}
      </div>
    </div>
  );
};
