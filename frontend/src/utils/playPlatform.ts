/**
 * 在线播放地址生成：按模板替换番号，并按平台要求补齐路径末尾斜杠。
 */
import type { PlayPlatform } from '@/types';

type PlayUrlTemplate = Pick<PlayPlatform, 'urlTemplate' | 'trailingSlash'>;

/** 在查询参数/hash 之前补齐路径结尾的 /，并折叠多余的斜杠 */
function withTrailingSlash(url: string): string {
  const hashIndex = url.indexOf('#');
  const hash = hashIndex >= 0 ? url.slice(hashIndex) : '';
  const beforeHash = hashIndex >= 0 ? url.slice(0, hashIndex) : url;
  const queryIndex = beforeHash.indexOf('?');
  const query = queryIndex >= 0 ? beforeHash.slice(queryIndex) : '';
  const path = (queryIndex >= 0 ? beforeHash.slice(0, queryIndex) : beforeHash).replace(/\/+$/, '');
  return `${path}/${query}${hash}`;
}

/** 按番号生成播放地址；番号为空返回 null，避免生成无效链接 */
export function buildJavPlayUrl(platform: PlayUrlTemplate, code: string | undefined): string | null {
  const normalized = code?.trim().toLowerCase();
  if (!normalized) return null;
  const url = platform.urlTemplate.replace('{code}', normalized);
  return platform.trailingSlash ? withTrailingSlash(url) : url;
}
