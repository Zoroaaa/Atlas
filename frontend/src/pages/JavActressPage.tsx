/**
 * 女优主页入口（/discover/actress/:name）。
 *
 * 复用现有女优搜索与详情能力：重定向到工作台女优子模式，保证链接可分享、可刷新，
 * 不在新页面重复实现女优作品与详情逻辑。
 */
import React from 'react';
import { Navigate, useParams } from 'react-router-dom';

export const JavActressPage: React.FC = () => {
  const { name } = useParams();
  // useParams 已解码一次，这里直接编码回 query，避免重复 decode
  return <Navigate to={`/main?tab=jav&sub=actress&q=${encodeURIComponent(name ?? '')}`} replace />;
};

export default JavActressPage;
