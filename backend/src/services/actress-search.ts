/**
 * 女优资料与作品搜索：抓取 JavBus 的 /searchstar、/star、/search 页面。
 *
 * 原 minnano-av.com 对 Worker 请求一律返回验证页，故改用 JavBus 自身数据。
 * JavBus 是日文站，中文俗称/简繁体必须先经 normalizeActressKeyword 转成日文名。
 */

import { getHtml, isPlaceholderAvatar, normalizeJavbusUrl, parseActressList, parseGrid, type ActressListEntry, type JavItem } from '@/services/jav-utils';
import { actressNameKey, normalizeActressKeyword } from '@/services/actress-name-map';
import { mapWithConcurrency } from '@/utils';

const JAVBUS_BASE = 'https://www.javbus.com';

// ── 类型 ─────────────────────────────────────────────────

export interface ActressProfile {
  /** JavBus star slug（如 2xi） */
  id: string;
  /** 显示名（日文名） */
  name: string;
  /** 生日（如 1990-08-14） */
  birthday?: string;
  /** 年龄 */
  age?: number;
  /** 身高 cm */
  height?: number;
  /** 胸围 cm */
  bust?: number;
  /** 罩杯 */
  cup?: string;
  /** 腰围 cm */
  waist?: number;
  /** 臀围 cm */
  hip?: number;
  /** 出身地 */
  prefecture?: string;
  /** 爱好 */
  hobby?: string;
  /** 头像图 URL */
  cover?: string;
  /** 详情页 URL（JavBus star 页） */
  detailUrl: string;
}

// ── 解析 ─────────────────────────────────────────────────

/** 提取数值（"163cm" → 163） */
function toInt(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const m = raw.match(/\d+/);
  return m ? Number(m[0]) : undefined;
}

/**
 * 解析 JavBus star 页资料块
 *
 *   <div class="avatar-box">
 *     <div class="photo-frame"><img src="/pics/actress/2xi_a.jpg" title="葵つかさ"></div>
 *     <div class="photo-info">
 *       <span class="pb10">葵つかさ</span>
 *       <p>生日: 1990-08-14</p><p>年齡: 36</p><p>身高: 163cm</p><p>罩杯: E</p>
 *       <p>胸圍: 88cm</p><p>腰圍: 58cm</p><p>臀圍: 86cm</p><p>出生地: 大阪府</p><p>愛好: ...</p>
 *     </div>
 *   </div>
 */
function parseStarProfile(
  html: string,
  entry: { key: string; name: string; cover?: string },
  detailUrl: string
): ActressProfile | null {
  if (!html || html.length < 500) return null;

  // 无码女优的容器是 class="avatar-box aave"，正则必须允许额外 class
  const blockM = html.match(/class="avatar-box[^"]*"[\s\S]*?<\/div>\s*<\/div>/i);
  const block = blockM ? blockM[0] : html;

  const imgM = block.match(/<img[^>]+src="([^"]+)"/i);
  const imgSrc = imgM?.[1];
  // nowprinting 是源站占位图，不能当真实头像
  const cover = imgSrc && !isPlaceholderAvatar(imgSrc) ? normalizeJavbusUrl(imgSrc) : entry.cover;

  const nameM = block.match(/<span[^>]*class="[^"]*pb10[^"]*"[^>]*>([^<]+)<\/span>/i);
  const name = (nameM ? nameM[1] : entry.name).trim();
  if (!name) return null;

  // 字段：<p>标签: 值</p>（繁体/简体标签都兼容）
  const fields = new Map<string, string>();
  const pRe = /<p[^>]*>\s*([^<:：]+?)\s*[:：]\s*([^<]*?)\s*<\/p>/gi;
  let pM: RegExpExecArray | null;
  while ((pM = pRe.exec(block)) !== null) {
    fields.set(pM[1].trim(), pM[2].trim());
  }
  const field = (...labels: string[]): string | undefined => {
    for (const label of labels) {
      const v = fields.get(label);
      if (v) return v;
    }
    return undefined;
  };

  return {
    id: entry.key,
    name,
    birthday: field('生日'),
    age: toInt(field('年齡', '年龄')),
    height: toInt(field('身高')),
    bust: toInt(field('胸圍', '胸围')),
    cup: field('罩杯'),
    waist: toInt(field('腰圍', '腰围')),
    hip: toInt(field('臀圍', '臀围')),
    prefecture: field('出生地'),
    hobby: field('愛好', '爱好'),
    cover,
    detailUrl,
  };
}

// ── 主入口 ───────────────────────────────────────────────

/** 最多抓取的女优资料页数量：列表页可能命中大量同名条目，只取前 N 个。 */
const MAX_DETAIL_FETCH = 10;

/** 资料页并发与基础间隔：JavBus 对突发请求敏感，10 个页面不能一次性并发打出去 */
const DETAIL_FETCH_CONCURRENCY = 3;
const DETAIL_FETCH_GAP_MS = 120;

/**
 * 女优搜索候选：原始名优先，归一化名兜底。
 *
 * 库内演员名本来就是 JavBus 原名（如「藤森里穂」），opencc 简→日会把它误转成
 * 「藤森裏穂」；先按原名搜索可避免整类名字查不到，中文简体输入再退回归一化名。
 * 作品搜索页同时匹配标题，中文输入需归一化名优先，避免误命中标题。
 */
export function actressSearchCandidates(
  keyword: string,
  normalizedKeyword?: string,
  options: { preferRaw?: boolean } = {}
): string[] {
  const raw = keyword.trim();
  const normalized = (normalizedKeyword ?? normalizeActressKeyword(keyword)).trim();
  const ordered = options.preferRaw === false ? [normalized, raw] : [raw, normalized];
  return Array.from(new Set(ordered.filter(Boolean)));
}

/**
 * 搜索女优：/searchstar/ 取列表 → 并发抓前 N 个 star 页资料块
 *
 * 抛出异常仅在「资料源不可用」时（无响应 / 返回非 JavBus 结果页），
 * 以便上层把失败透出给用户；真正「未匹配到女优」返回空数组。
 */
export async function fetchActresses(
  keyword: string,
  normalizedKeyword?: string
): Promise<ActressProfile[]> {
  if (!keyword.trim()) return [];

  let list: ActressListEntry[] = [];
  for (const candidate of actressSearchCandidates(keyword, normalizedKeyword)) {
    const searchUrl = `${JAVBUS_BASE}/searchstar/${encodeURIComponent(candidate)}`;
    const html = await getHtml(searchUrl, 15000);

    if (!html) throw new Error('女优资料源无响应（JavBus 连接失败）');
    if (html.length < 500 || !/id="waterfall"/.test(html)) {
      throw new Error('女优资料源返回异常内容');
    }

    list = parseActressList(html, MAX_DETAIL_FETCH);
    if (list.length > 0) break;
  }
  if (list.length === 0) return []; // 真实未匹配

  const fetched = await mapWithConcurrency(list, DETAIL_FETCH_CONCURRENCY, async (entry, index) => {
    const detailUrl = `${JAVBUS_BASE}${entry.path}`;
    // 按序错开首次请求；并发度已由 mapWithConcurrency 限制
    if (index > 0) await new Promise((resolve) => setTimeout(resolve, DETAIL_FETCH_GAP_MS));
    try {
      const html = await getHtml(detailUrl, 10000);
      return parseStarProfile(html, entry, detailUrl);
    } catch {
      return null;
    }
  });

  // 资料页抓取失败，退化为列表项（只有 name + 头像 + 链接），不影响整次搜索
  return fetched.map((profile, i) => {
    if (profile) return profile;
    const entry = list[i];
    return { id: entry.key, name: entry.name, cover: entry.cover, detailUrl: `${JAVBUS_BASE}${entry.path}` };
  });
}

// ── JavBus 女优作品搜索 ──────────────────────────────────

/** 女优作品列表最多返回条数（JavBus 搜索页首屏）。 */
const JAVBUS_ACTRESS_WORKS_LIMIT = 20;

/** 抓取 JavBus 女优搜索页前 20 条作品；与资料抓取解耦，关键词同样需转日文名。 */
export async function fetchActressWorks(
  keyword: string,
  normalizedKeyword?: string
): Promise<JavItem[]> {
  const candidates = actressSearchCandidates(keyword, normalizedKeyword, { preferRaw: false });
  if (candidates.length === 0) return [];

  for (const candidate of candidates) {
    const searchUrl = `${JAVBUS_BASE}/search/${encodeURIComponent(candidate)}`;
    const html = await getHtml(searchUrl, 15000);
    // 失败必须抛出：返回空数组会被上层当成「该女优没有作品」
    if (!html) throw new Error('作品源无响应（JavBus 连接失败）');
    if (html.length < 500) throw new Error('作品源返回异常内容');

    const items = parseGrid(html, 'javbus-actress-works').slice(0, JAVBUS_ACTRESS_WORKS_LIMIT);
    if (items.length > 0) return items;
  }

  return [];
}

// ── 女优详情展开（原地展开用）────────────────────────────

export interface ActressDetailData {
  /** 仅在 page=1 返回，翻页时前端沿用第一次的资料 */
  profile?: ActressProfile;
  works: JavItem[];
  page: number;
  maxPage: number;
  hasMore: boolean;
  normalizedKeyword: string;
}

/** 解析 star 页分页区块中出现的最大页码（只是下界，不假设一定有末页链接） */
function parseStarWindowMax(html: string, starId: string): number {
  const escaped = starId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(
    `href="(?:https?:\\/\\/www\\.javbus\\.com)?\\/(?:uncensored\\/)?star\\/${escaped}\\/(\\d+)"`,
    'gi'
  );
  let max = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    const page = Number(match[1]);
    if (Number.isFinite(page) && page > max) max = page;
  }
  return max;
}

/** 同名条目优先，其次退回列表第一条（JavBus 搜索按相关度排序） */
function pickActressEntry(
  list: ActressListEntry[],
  candidates: string[]
): ActressListEntry {
  const keys = new Set(candidates.map(actressNameKey));
  return list.find((entry) => keys.has(actressNameKey(entry.name))) ?? list[0];
}

/**
 * 展开女优：/searchstar 定位 star → star 页同时取资料与指定页作品。
 *
 * 搜索词按「原名 → 归一化名」依次尝试，避免 opencc 把日文原名误转后查无此人。
 * star 页结构异常时，第 1 页退回旧 /search 首屏与 /searchstar 资料，避免整块不可用；
 * 源站不可用时抛出异常，由上层区分「加载失败」与「没有作品」。
 */
export async function fetchActressDetail(
  keyword: string,
  normalizedKeyword: string | undefined,
  page: number
): Promise<ActressDetailData> {
  const candidates = actressSearchCandidates(keyword, normalizedKeyword);
  let list: ActressListEntry[] = [];
  let matchedKeyword = candidates[0] ?? keyword.trim();

  for (const candidate of candidates) {
    const searchHtml = await getHtml(
      `${JAVBUS_BASE}/searchstar/${encodeURIComponent(candidate)}`,
      15000
    );
    if (!searchHtml) throw new Error('女优资料源无响应（JavBus 连接失败）');
    if (searchHtml.length < 500 || !/id="waterfall"/.test(searchHtml)) {
      throw new Error('女优资料源返回异常内容');
    }

    list = parseActressList(searchHtml, MAX_DETAIL_FETCH);
    if (list.length > 0) {
      matchedKeyword = candidate;
      break;
    }
  }
  if (list.length === 0) {
    return { works: [], page, maxPage: 1, hasMore: false, normalizedKeyword: matchedKeyword };
  }

  const entry = pickActressEntry(list, candidates);
  const detailUrl = `${JAVBUS_BASE}${entry.path}`;
  const targetUrl = page > 1 ? `${detailUrl}/${page}` : detailUrl;
  const html = await getHtml(targetUrl, 15000);

  // star 页结构变化或拦截时，第 1 页退回旧的搜索页链路；后续页无法分页，直接报错
  if (!html || html.length < 500 || !/id="waterfall"/.test(html)) {
    if (page > 1) throw new Error('女优作品源返回异常内容');
    return fallbackActressDetail(keyword, matchedKeyword, entry);
  }

  let works = parseGrid(html, 'javbus-actress');
  const windowMax = parseStarWindowMax(html, entry.key);
  const profile = page <= 1
    ? parseStarProfile(html, entry, detailUrl) ?? {
        id: entry.key,
        name: entry.name,
        cover: entry.cover,
        detailUrl,
      }
    : undefined;

  if (works.length === 0 && page <= 1) {
    try {
      works = await fetchActressWorks(keyword, matchedKeyword);
    } catch {
      // 作品区为空且搜索页也失败时保留空结果，资料仍可展示
    }
  }

  const maxPage = Math.max(page, windowMax);
  return {
    profile,
    works,
    page,
    maxPage,
    hasMore: maxPage > page,
    normalizedKeyword: matchedKeyword,
  };
}

/** star 页不可用时的第 1 页回退：搜索页给作品，搜索女优列表给资料 */
async function fallbackActressDetail(
  keyword: string,
  normalized: string,
  entry: { key: string; name: string; cover?: string; path: string }
): Promise<ActressDetailData> {
  let works: JavItem[] = [];
  try {
    works = await fetchActressWorks(keyword, normalized);
  } catch {
    // 源站作品搜索也失败时返回空作品，由前端展示错误/空态
  }

  let profile: ActressProfile | undefined;
  try {
    const profiles = await fetchActresses(keyword, normalized);
    profile = profiles.find((item) => item.id === entry.key) ?? profiles[0];
  } catch {
    profile = {
      id: entry.key,
      name: entry.name,
      cover: entry.cover,
      detailUrl: `${JAVBUS_BASE}${entry.path}`,
    };
  }

  return {
    profile: profile ?? {
      id: entry.key,
      name: entry.name,
      cover: entry.cover,
      detailUrl: `${JAVBUS_BASE}${entry.path}`,
    },
    works,
    page: 1,
    maxPage: 1,
    hasMore: false,
    normalizedKeyword: normalized,
  };
}
