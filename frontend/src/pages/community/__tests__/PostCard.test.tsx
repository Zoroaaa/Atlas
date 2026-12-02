import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { PostCard } from '../PostCard';
import type { CommunityPost } from '@/types/community';

const basePost: CommunityPost = {
  id: 'p1',
  userId: 'u1',
  userName: 'Alice',
  postType: 'jav',
  title: '测试帖子',
  coverImage: '',
  contentData: '{}',
  caption: '',
  tags: [],
  viewCount: 0,
  likeCount: 0,
  commentCount: 0,
  favoriteCount: 0,
  status: 'active',
  createdAt: 0,
  updatedAt: 0,
};

const renderCard = () =>
  render(
    <MemoryRouter>
      <PostCard post={basePost} />
    </MemoryRouter>
  );

describe('PostCard 作者入口', () => {
  it('头像与作者名都链接到作者主页', () => {
    renderCard();
    const authorLinks = screen
      .getAllByRole('link')
      .filter((link) => link.getAttribute('href') === '/community/author/u1');
    expect(authorLinks).toHaveLength(2);
  });

  it('头像链接带可读 aria-label 且键盘可达', () => {
    renderCard();
    const avatarLink = screen
      .getAllByRole('link')
      .find((link) => link.getAttribute('href') === '/community/author/u1' && link.getAttribute('aria-label'));
    expect(avatarLink).toBeTruthy();
    expect(avatarLink!.getAttribute('aria-label')).toContain('Alice');
    // 原生 <a> 默认可聚焦，确认没有被显式移出 Tab 序列
    expect(avatarLink!.getAttribute('tabindex')).not.toBe('-1');
  });
});
