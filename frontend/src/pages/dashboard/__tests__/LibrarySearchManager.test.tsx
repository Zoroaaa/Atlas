import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import '@/i18n';
import { LibrarySearchManager } from '../LibrarySearchManager';
import { libraryApi } from '@/services/api/library';

vi.mock('@/services/api/library', async () => {
  const actual = await vi.importActual<typeof import('@/services/api/library')>('@/services/api/library');
  return {
    ...actual,
    libraryApi: {
      ...actual.libraryApi,
      search: vi.fn(),
      getRecord: vi.fn(),
    },
  };
});

function renderWithProviders(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>
  );
}

describe('LibrarySearchManager 本地库直搜', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('提交关键词后调用 libraryApi.search 并渲染结果卡片', async () => {
    vi.mocked(libraryApi.search).mockResolvedValue({
      items: [
        {
          id: 'rec-1',
          recordType: 'jav',
          title: '本地库测试作品',
          code: 'ABC-123',
          actors: ['演员甲'],
          releaseDate: '2025-01-01',
          tags: ['标签A'],
          detailCompleted: true,
          lastUpdatedAt: 1700000000000,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
      hasMore: false,
    });

    renderWithProviders(<LibrarySearchManager />);

    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'ABC-123' } });
    fireEvent.submit(input.closest('form')!);

    await waitFor(() => {
      expect(libraryApi.search).toHaveBeenCalledWith({
        q: 'ABC-123',
        type: undefined,
        page: 1,
        pageSize: 20,
      });
    });

    expect(await screen.findByText('本地库测试作品')).toBeInTheDocument();
    expect(screen.getByText('ABC-123')).toBeInTheDocument();
  });
});
