/**
 * 社区 API：标签、帖子、评论、举报与个人中心接口。
 *
 * 约束：创建类写操作先经 shared zod 校验；列表响应直接解包 data，不做字段映射。
 */

import { apiClient } from './client';
import { parseRequest } from '../validation';
import type {
  CommunityTag,
  CommunityPost,
  CommunityComment,
  CreateTagRequest,
  UpdateTagRequest,
  UpdatePostStatusRequest,
  CreatePostRequest,
  UpdatePostRequest,
  CreateCommentRequest,
  ReportRequest,
  CommunityUserStats,
  PostsResponse,
  CommentsResponse,
} from '@/types';

/** 社区接口集合；点赞/收藏返回服务端最终状态，供调用方校正乐观更新。 */
export const communityApi = {
  // ── 标签管理 ────────────────────────────────────────────────

  getTags: async (): Promise<CommunityTag[]> => {
    const response = await apiClient.get<{ success: boolean; data: CommunityTag[] }>('/community/tags');
    return response.success ? response.data : [];
  },

  createTag: async (data: CreateTagRequest): Promise<{ data: CommunityTag; message: string }> => {
    const { createTagSchema } = await import('@codeseek/shared/schemas/community');
    const payload = await parseRequest<CreateTagRequest>(createTagSchema, data);
    return apiClient.post('/community/tags', payload);
  },

  updateTag: async (id: string, data: UpdateTagRequest): Promise<{ message: string }> => {
    const { updateTagSchema } = await import('@codeseek/shared/schemas/community');
    const payload = await parseRequest<UpdateTagRequest>(updateTagSchema, data);
    return apiClient.put(`/community/tags/${id}`, payload);
  },

  deleteTag: async (id: string): Promise<{ message: string }> => {
    return apiClient.delete(`/community/tags/${id}`);
  },

  // ── 帖子管理 ────────────────────────────────────────────────

  getPosts: async (params?: {
    page?: number;
    pageSize?: number;
    postType?: string;
    tags?: string;
    sort?: string;
    search?: string;
    /** 仅管理员可用：active / hidden，后端对普通用户强制 active */
    status?: 'active' | 'hidden';
  }): Promise<PostsResponse> => {
    const queryParams = new URLSearchParams();
    const page = params?.page ?? 1;
    const pageSize = params?.pageSize ?? 20;
    queryParams.append('page', String(page));
    queryParams.append('pageSize', String(pageSize));
    if (params?.postType) queryParams.append('postType', params.postType);
    if (params?.tags) queryParams.append('tags', params.tags);
    if (params?.sort) queryParams.append('sort', params.sort);
    if (params?.search) queryParams.append('search', params.search);
    if (params?.status) queryParams.append('status', params.status);

    const response = await apiClient.get<{ success: boolean; data: PostsResponse }>(`/community/posts?${queryParams.toString()}`);
    return response.data;
  },

  getPost: async (id: string): Promise<CommunityPost> => {
    const response = await apiClient.get<{ success: boolean; data: CommunityPost }>(`/community/posts/${id}`);
    return response.data;
  },

  createPost: async (data: CreatePostRequest): Promise<{ data: CommunityPost; message: string }> => {
    const { createPostSchema } = await import('@codeseek/shared/schemas/community');
    const payload = await parseRequest<CreatePostRequest>(createPostSchema, data);
    return apiClient.post('/community/posts', payload);
  },

  updatePost: async (id: string, data: UpdatePostRequest): Promise<{ message: string }> => {
    const { updatePostSchema } = await import('@codeseek/shared/schemas/community');
    const payload = await parseRequest<UpdatePostRequest>(updatePostSchema, data);
    return apiClient.put(`/community/posts/${id}`, payload);
  },

  deletePost: async (id: string): Promise<{ message: string }> => {
    return apiClient.delete(`/community/posts/${id}`);
  },

  /** 管理员隐藏/恢复帖子（社区无审核流，只有 active / hidden 两态） */
  updatePostStatus: async (id: string, status: 'active' | 'hidden'): Promise<{ message: string }> => {
    const { updatePostStatusSchema } = await import('@codeseek/shared/schemas/community');
    const payload = await parseRequest<UpdatePostStatusRequest>(updatePostStatusSchema, { status });
    return apiClient.put(`/community/posts/${id}/status`, payload);
  },

  // ── 互动功能 ────────────────────────────────────────────────

  toggleLike: async (postId: string): Promise<{ liked: boolean }> => {
    const response = await apiClient.post<{ success: boolean; data: { liked: boolean }; message: string }>(
      `/community/posts/${postId}/like`,
      {}
    );
    return response.success && response.data ? response.data : { liked: false };
  },

  toggleFavorite: async (postId: string): Promise<{ favorited: boolean }> => {
    const response = await apiClient.post<{ success: boolean; data: { favorited: boolean }; message: string }>(
      `/community/posts/${postId}/favorite`,
      {}
    );
    return response.success && response.data ? response.data : { favorited: false };
  },

  // ── 评论管理 ────────────────────────────────────────────────

  getComments: async (postId: string): Promise<CommentsResponse> => {
    const response = await apiClient.get<{ success: boolean; data: CommentsResponse }>(`/community/posts/${postId}/comments`);
    return response.data;
  },

  createComment: async (data: CreateCommentRequest): Promise<{ data: CommunityComment; message: string }> => {
    const { createCommentSchema } = await import('@codeseek/shared/schemas/community');
    const payload = await parseRequest<CreateCommentRequest>(createCommentSchema, data);
    return apiClient.post('/community/comments', payload);
  },

  deleteComment: async (id: string): Promise<{ message: string }> => {
    return apiClient.delete(`/community/comments/${id}`);
  },

  // ── 举报功能 ────────────────────────────────────────────────

  reportPost: async (postId: string, data: ReportRequest): Promise<{ data: { reportId: string }; message: string }> => {
    const { reportPostSchema } = await import('@codeseek/shared/schemas/community');
    const payload = await parseRequest<ReportRequest>(reportPostSchema, data);
    return apiClient.post(`/community/posts/${postId}/report`, payload);
  },

  // ── 个人中心 ────────────────────────────────────────────────

  getMyPosts: async (params?: { page?: number; pageSize?: number; status?: string }): Promise<PostsResponse> => {
    const queryParams = new URLSearchParams();
    const page = params?.page ?? 1;
    const pageSize = params?.pageSize ?? 20;
    queryParams.append('page', String(page));
    queryParams.append('pageSize', String(pageSize));
    if (params?.status) queryParams.append('status', params.status);

    const response = await apiClient.get<{ success: boolean; data: PostsResponse }>(`/community/posts/my-posts?${queryParams.toString()}`);
    return response.data;
  },

  getAuthorPosts: async (
    userId: string,
    params?: { page?: number; pageSize?: number }
  ): Promise<PostsResponse & { author: { id: string; username: string; postCount: number } }> => {
    const queryParams = new URLSearchParams();
    queryParams.append('page', String(params?.page ?? 1));
    queryParams.append('pageSize', String(params?.pageSize ?? 20));
    const response = await apiClient.get<{
      success: boolean;
      data: PostsResponse & { author: { id: string; username: string; postCount: number } };
    }>(`/community/author/${encodeURIComponent(userId)}?${queryParams.toString()}`);
    return response.data;
  },

  getMyFavorites: async (params?: { page?: number; pageSize?: number }): Promise<PostsResponse> => {
    const queryParams = new URLSearchParams();
    const page = params?.page ?? 1;
    const pageSize = params?.pageSize ?? 20;
    queryParams.append('page', String(page));
    queryParams.append('pageSize', String(pageSize));

    const response = await apiClient.get<{ success: boolean; data: PostsResponse }>(`/community/posts/my-favorites?${queryParams.toString()}`);
    return response.data;
  },

  // ── 统计数据 ────────────────────────────────────────────────

  getUserStats: async (): Promise<CommunityUserStats> => {
    const response = await apiClient.get<{ success: boolean; data: CommunityUserStats }>('/community/user-stats');
    return response.data;
  },
};
