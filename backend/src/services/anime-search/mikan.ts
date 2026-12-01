/**
 * Mikan RSS 解析与抓取。
 *
 * Mikan RSS 不直接提供 magnet 链接：
 *   <link>       → 番剧页面 URL（非 magnet）
 *   <enclosure>  → .torrent 文件下载地址
 * 策略：下载 .torrent → bencode 解析提取 infoHash → 拼接 magnet。
 * 该源属于高成本源，只对前 N 条解析磁力，其余保留番剧页链接。
 */
import type { MikanItem } from './types';
import { fetchWithRetry } from '@/utils/fetch';
import { formatBytes } from '@/utils/format';
import { xmlTag, parseRssDate } from './parse';

const MIKAN_TRACKERS = [
  'udp://open.stealth.si:80/announce',
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://tracker.openbittorrent.com:6969/announce',
].map(t => `&tr=${encodeURIComponent(t)}`).join('');

// ── 最小 bencode 解码器（只解析 .torrent 以提取 info hash）────────────

function decodeBencodeString(buf: Uint8Array, pos: [number]): Uint8Array {
  let lenStr = '';
  while (buf[pos[0]] !== 0x3a) { // ':'
    lenStr += String.fromCharCode(buf[pos[0]]);
    pos[0]++;
  }
  pos[0]++; // skip ':'
  const len = parseInt(lenStr, 10);
  const str = buf.slice(pos[0], pos[0] + len);
  pos[0] += len;
  return str;
}

/**
 * 从 .torrent 文件二进制数据中提取 infoHash（SHA1 of info dict）
 */
async function extractInfoHashFromTorrent(data: ArrayBuffer): Promise<string | null> {
  const buf = new Uint8Array(data);
  const pos: [number] = [0];

  // 外层必须是 dict (d)
  if (buf[pos[0]] !== 0x64) return null; // 'd'
  pos[0]++;

  // 找到 "info" key 对应的值（跳过其他 key-value）
  while (buf[pos[0]] !== 0x65) { // 直到外层 'e'
    // 读 key
    if (buf[pos[0]] >= 0x30 && buf[pos[0]] <= 0x39) { // digit = string key
      const keyBytes = decodeBencodeString(buf, pos);
      const key = new TextDecoder().decode(keyBytes);
      if (key === 'info') {
        // 找到了！info dict 的起始位置
        const infoStart = pos[0];
        // 跳过整个 info dict value（不解析内部，只定位结束位置）
        skipBencodeValue(buf, pos);
        const infoEnd = pos[0];
        // SHA1 of info dict bytes = infoHash
        const infoBytes = buf.slice(infoStart, infoEnd);
        return arrayBufferToHexSHA1(infoBytes.buffer as ArrayBuffer || infoBytes);
      } else {
        // 跳过 value
        skipBencodeValue(buf, pos);
      }
    } else {
      break; // unexpected char
    }
  }

  return null;
}

function skipBencodeValue(buf: Uint8Array, pos: [number]): void {
  const c = buf[pos[0]];
  if (c === 0x69) { // 'i' -> int
    pos[0]++;
    while (buf[pos[0]] !== 0x65) pos[0]++;
    pos[0]++; // skip 'e'
  } else if (c === 0x6c) { // 'l' -> list
    pos[0]++;
    while (buf[pos[0]] !== 0x65) skipBencodeValue(buf, pos);
    pos[0]++; // skip 'e'
  } else if (c === 0x64) { // 'd' -> dict
    pos[0]++;
    while (buf[pos[0]] !== 0x65) {
      if (buf[pos[0]] >= 0x30 && buf[pos[0]] <= 0x39) {
        decodeBencodeString(buf, pos); // key
        skipBencodeValue(buf, pos);     // value
      } else {
        break;
      }
    }
    pos[0]++; // skip 'e'
  } else if (c >= 0x30 && c <= 0x39) { // digit -> string
    decodeBencodeString(buf, pos);
  } else {
    pos[0]++;
  }
}

async function arrayBufferToHexSHA1(data: ArrayBuffer): Promise<string> {
  const hashBuffer = await crypto.subtle.digest('SHA-1', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

/** 从 torrent URL 下载并提取 infoHash，生成 magnet */
async function torrentUrlToMagnet(
  torrentUrl: string,
  title: string,
  pageUrl?: string,
  timeoutMs = 10000,
): Promise<string> {
  // 策略1：下载 .torrent → bencode 解析 infoHash
  try {
    const r = await fetch(torrentUrl, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    if (!r.ok) {
      console.warn('[mikan] torrent download HTTP', r.status, 'for', torrentUrl);
      return '';
    }
    const data = await r.arrayBuffer();
    // 最小校验：.torrent 文件应该以 'd' (dict) 开头
    if (data.byteLength < 20 || new Uint8Array(data)[0] !== 0x64) {
      console.warn('[mikan] invalid torrent file, size=', data.byteLength, 'for', title);
      return '';
    }
    const infoHash = await extractInfoHashFromTorrent(data);
    if (infoHash) {
      return `magnet:?xt=urn:btih:${infoHash}&dn=${encodeURIComponent(title)}${MIKAN_TRACKERS}`;
    }
    console.warn('[mikan] bencode parse succeeded but info hash not found for', title);
  } catch (e) {
    console.warn('[mikan] torrent download/parse failed:', e instanceof Error ? e.message : e, 'for', title);
  }

  // 策略2：fallback — 从番剧页面 HTML 提取 magnet
  if (pageUrl) {
    try {
      const pr = await fetch(pageUrl, {
        signal: AbortSignal.timeout(timeoutMs),
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
      });
      if (!pr.ok) return '';
      const html = await pr.text();
      // 匹配 magnet:?xt=urn:btih:...
      const magnetMatch = html.match(/magnet:\?xt=urn:btih:[a-fA-F0-9]{40}/i);
      if (magnetMatch) {
        return magnetMatch[0] + MIKAN_TRACKERS;
      }
    } catch {
      // 页面提取也失败，静默返回空
    }
  }

  return '';
}

/**
 * Mikan 只为前 N 条下载 .torrent 解析 infoHash。
 * 每条都要一次出站请求（失败还要再抓番剧页），不限流会在高峰期拖垮整源并触发总超时；
 * 其余条目保留番剧页链接，用户仍可跳转。
 */
const MIKAN_TORRENT_LIMIT = 10;
/** Mikan 单次搜索最多返回条数 */
const MIKAN_MAX_ITEMS = 30;
/** 磁力解析整体预算（ms）：超预算的条目退化为番剧页链接，避免整源超时 */
const MIKAN_MAGNET_BUDGET_MS = 7000;

/** 从 enclosure 标签按属性名取值（属性顺序不固定，不能写死 url 在 length 之前） */
function enclosureAttr(tag: string, name: string): string {
  return tag.match(new RegExp(`${name}\\s*=\\s*"([^"]*)"`, 'i'))?.[1] || '';
}

export async function fetchMikan(keyword: string): Promise<MikanItem[]> {
  const url = `https://mikanani.me/RSS/Search?searchstr=${encodeURIComponent(keyword)}`;
  const r = await fetchWithRetry(url, {
    headers: {
      'Accept': 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
      'User-Agent': 'Mozilla/5.0 (compatible; FeedFetcher/1.0)',
    },
    signal: AbortSignal.timeout(15000),
  }, { retries: 1, baseDelay: 1000 });

  if (!r.ok) {
    throw new Error(`mikan_http_${r.status}`);
  }

  const xml = await r.text();

  // 被 CF/验证码拦截时返回 HTML，必须报错而不是当作「无结果」
  if (/<html[\s>]/i.test(xml)) {
    throw new Error('mikan_blocked: response is HTML (bot protection or redirect)');
  }

  if (!xml.includes('<item')) {
    return []; // 正常无结果
  }

  const rawItems: Array<{
    title: string;
    size: string;
    pubDate: string;
    group: string;
    torrentUrl: string;
    pageUrl: string;
  }> = [];
  const itemRe = /<item>([\s\S]*?)<\/item>/gi;
  let m: RegExpExecArray | null;

  while ((m = itemRe.exec(xml)) !== null && rawItems.length < MIKAN_MAX_ITEMS) {
    const item = m[1];

    const title = xmlTag(item, 'title');
    if (!title) continue;

    // 实测格式：<enclosure type="application/x-bittorrent" length="3865470464" url="https://...torrent" />
    const enclosureTag = item.match(/<enclosure\b[^>]*>/i)?.[0] || '';
    const torrentUrl = enclosureAttr(enclosureTag, 'url');
    const sizeBytes = parseInt(enclosureAttr(enclosureTag, 'length'), 10) || 0;

    // <link> 番剧页面 URL
    const pageUrl = xmlTag(item, 'link');

    // 从 <description> 提取字幕组名
    const desc = xmlTag(item, 'description');
    const groupMatch = desc.match(/字幕组[：:]\s*(.+?)(?:<br\s*\/?>|\s*$)/i);
    const group = groupMatch?.[1]?.trim() || '';

    rawItems.push({
      title,
      size: sizeBytes ? formatBytes(sizeBytes) : '',
      pubDate: parseRssDate(xmlTag(item, 'pubDate')),
      group,
      torrentUrl,
      pageUrl,
    });
  }

  // 只对前 MIKAN_TORRENT_LIMIT 条解析 torrent，其余直接给页面链接
  const results: MikanItem[] = [];
  const magnetTargets = rawItems.slice(0, MIKAN_TORRENT_LIMIT);
  const BATCH_SIZE = 5;
  const deadline = Date.now() + MIKAN_MAGNET_BUDGET_MS;
  let parsedCount = 0;

  for (let i = 0; i < magnetTargets.length; i += BATCH_SIZE) {
    const remaining = deadline - Date.now();
    if (remaining <= 500) break;
    const batch = magnetTargets.slice(i, i + BATCH_SIZE);
    const magnets = await Promise.allSettled(
      batch.map(item => torrentUrlToMagnet(item.torrentUrl, item.title, item.pageUrl, Math.min(remaining, 10000)))
    );

    for (let j = 0; j < batch.length; j++) {
      const item = batch[j];
      const settled = magnets[j];
      const magnet = settled.status === 'fulfilled' ? settled.value : '';
      results.push({
        title: item.title,
        magnet,
        size: item.size,
        pubDate: item.pubDate,
        group: item.group,
        detailUrl: item.pageUrl,
      });
    }
    parsedCount += batch.length;
  }

  for (const item of rawItems.slice(parsedCount)) {
    results.push({
      title: item.title,
      magnet: '',
      size: item.size,
      pubDate: item.pubDate,
      group: item.group,
      detailUrl: item.pageUrl,
    });
  }

  return results;
}
