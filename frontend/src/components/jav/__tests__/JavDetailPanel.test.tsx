import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('@/components/follow/FollowButton', () => ({
  FollowButton: ({ name }: { name: string }) => <button type="button">follow-{name}</button>,
}));

// 在线播放入口会读平台列表；本用例只验证标签与演员样式，隔离数据请求
vi.mock('@/hooks/usePlayPlatforms', () => ({
  useMyPlayPlatforms: () => ({ data: { system: [], mine: [] } }),
}));

import { JavDetailPanel } from '../JavDetailPanel';
import type { JavDetail } from '@/types';

const detail: JavDetail = {
  code: 'ABP-123',
  title: '测试标题',
  cover: 'https://example.com/cover.jpg',
  releaseDate: '2024-01-01',
  duration: '120',
  director: '苺原',
  directorLinks: [{ kind: 'director', name: '苺原', path: '/director/o7' }],
  tags: ['巨乳', '單體作品'],
  tagLinks: [{ kind: 'tag', name: '巨乳', path: '/genre/2a' }],
  actresses: ['女優A', '女優B'],
  magnets: [],
  detailUrl: 'https://www.javbus.com/ABP-123',
};

describe('搜索详情卡片：标签与演员复用共享实现', () => {
  it('标签使用黄色下划线链接样式', () => {
    render(<JavDetailPanel detail={detail} status="success" onClose={vi.fn()} />);
    const tag = screen.getByTitle('巨乳');
    expect(tag.className).toContain('text-primary-600');
    expect(tag.className).toContain('underline');
    expect(tag.className).toContain('decoration-dotted');
  });

  it('演员红字红底 + 红下划线，旁边有关注按钮，点击调用女优卡片回调', () => {
    const onActressClick = vi.fn();
    render(
      <JavDetailPanel
        detail={detail}
        status="success"
        onClose={vi.fn()}
        onActressClick={onActressClick}
      />
    );

    const actor = screen.getByTitle('女優A');
    expect(actor.className).toContain('border-accent-500');
    expect(screen.getByText('follow-女優A')).toBeInTheDocument();

    fireEvent.click(actor);
    expect(onActressClick).toHaveBeenCalledWith('女優A');
  });

  it('有样品图时渲染预览图栏目，图片走代理地址', () => {
    const withSamples: JavDetail = {
      ...detail,
      sampleImages: [
        '/imgs/bigsample/22yb_b_1.jpg',
        'https://awsimgsrc.dmm.co.jp/pics_dig/digital/video/waaa00624/waaa00624jp-1.jpg',
      ],
    };
    render(<JavDetailPanel detail={withSamples} status="success" onClose={vi.fn()} />);

    expect(screen.getByText('预览图')).toBeInTheDocument();
    const images = screen.getAllByRole('button', { name: /预览图 \d+ 查看大图/ });
    expect(images).toHaveLength(2);
    expect(images[0]).toHaveAttribute('src', expect.stringContaining('proxy-image'));
    expect(images[0]).toHaveAttribute('src', expect.stringContaining('kind=preview'));
  });

  it('预览图放大后可切换到下一张', () => {
    const withSamples: JavDetail = {
      ...detail,
      sampleImages: [
        '/imgs/bigsample/22yb_b_1.jpg',
        'https://awsimgsrc.dmm.co.jp/pics_dig/digital/video/waaa00624/waaa00624jp-1.jpg',
      ],
    };
    render(<JavDetailPanel detail={withSamples} status="success" onClose={vi.fn()} />);

    const images = screen.getAllByRole('button', { name: /预览图 \d+ 查看大图/ });
    fireEvent.click(images[0]);

    expect(screen.getByText('1 / 2')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '下一张' }));
    expect(screen.getByText('2 / 2')).toBeInTheDocument();
  });

  it('已有预览图时可点击刷新并重新加载代理图', async () => {
    const withSamples: JavDetail = {
      ...detail,
      sampleImages: ['https://awsimgsrc.dmm.co.jp/pics_dig/digital/video/waaa00624/waaa00624jp-1.jpg'],
    };
    const onRefresh = vi.fn(async () => undefined);
    render(
      <JavDetailPanel
        detail={withSamples}
        status="success"
        onClose={vi.fn()}
        onRefreshSampleImages={onRefresh}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '刷新预览图' }));
    await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /预览图 1 查看大图/ }).getAttribute('src')).toContain('v=1')
    );
  });
});
