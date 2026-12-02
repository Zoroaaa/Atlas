/**
 * JavBus 实体页面 URL 与关注路径的统一转换。
 *
 * 关注与取数使用完整 JavBus 路径（如 /director/o7），页面 URL 只保留不带类型前缀的 slug（o7），
 * 避免出现 /discover/entity/director/director/o7 这类重复前缀导致路由与接口参数错位。
 */
import type { JavEntityKind } from '@/types';

/** kind → JavBus 列表页路径段（标签在 JavBus 上是 genre） */
export const ENTITY_KIND_SEGMENT: Record<JavEntityKind, string> = {
  director: 'director',
  studio: 'studio',
  label: 'label',
  series: 'series',
  tag: 'genre',
};

/** 可能出现在实体路径首段的类型名，用于剥离历史遗留的重复前缀 */
const ENTITY_PATH_HEADS = new Set<string>([
  ...Object.values(ENTITY_KIND_SEGMENT),
  'tag',
]);

/**
 * 从任意形态的实体路径中取出 slug。
 *
 * 兼容 /director/o7、director/o7、director/director/o7、genre/2a、
 * 以及 encodeURIComponent 后带 %2F 的旧链接。
 */
export function normalizeEntityKey(kind: JavEntityKind, raw: string | undefined): string {
  if (!raw) return '';
  let value = raw.trim();
  try {
    value = decodeURIComponent(value);
  } catch {
    // 非法百分号编码按原值处理，避免整个页面因 decode 抛错白屏
  }
  value = value.replace(/^\/+/, '').replace(/\/+$/, '');
  // 只剥离「类型/」前缀；id 本身不含斜杠时保持原样，避免误伤
  while (value.includes('/')) {
    const index = value.indexOf('/');
    const head = value.slice(0, index);
    if (ENTITY_PATH_HEADS.has(head) || head === kind) {
      value = value.slice(index + 1);
    } else {
      break;
    }
  }
  return value;
}

/** 由 kind + slug 还原关注与取数使用的完整 JavBus 路径 */
export function buildEntityApiPath(kind: JavEntityKind, key: string): string {
  return `/${ENTITY_KIND_SEGMENT[kind]}/${key}`;
}

/** 生成实体聚合页链接；key 只保留 slug，名称放 query 便于分享 */
export function buildEntityPageHref(
  kind: JavEntityKind,
  apiPathOrKey: string | undefined,
  name?: string
): string | undefined {
  const key = normalizeEntityKey(kind, apiPathOrKey);
  if (!key) return undefined;
  const query = name ? `?name=${encodeURIComponent(name)}` : '';
  return `/discover/entity/${kind}/${encodeURIComponent(key)}${query}`;
}
