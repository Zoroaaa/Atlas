/**
 * Nyaa RSS 解析与抓取。
 *
 * 约束：Workers 出站 IP 请求 nyaa.si 会触发 bot 验证，当前在 searchAnime 中禁用；
 * fetchNyaa 保留导出便于后续恢复或单独测试。
 */
import type { NyaaTorrent } from './types';
import { fetchWithRetry } from '@/utils/fetch';
import { xmlTag, parseRssDate } from './parse';

const NYAA_TRACKERS = [
  'http://nyaa.tracker.wf:7777/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://tracker.torrent.eu.org:451/announce',
].map(t => `&tr=${encodeURIComponent(t)}`).join('');

const NYAA_CAT_MAP: Record<string, string> = {
  '1_1': 'Anime Music Video',
  '1_2': 'Anime Eng',
  '1_3': 'Anime Non-Eng',
  '1_4': 'Anime Raw',
  '1_0': 'Anime',
  '0_0': 'All',
};

/** 解析 Nyaa RSS XML，返回 NyaaTorrent 列表 */
function parseNyaaRss(xml: string): NyaaTorrent[] {
  // 拿到 HTML 说明被 bot protection 拦截或重定向，抛出而非静默返回 []
  if (/<html[\s>]/i.test(xml)) {
    throw new Error('nyaa_rss_blocked: response is HTML (bot protection or redirect)');
  }
  if (!xml.includes('<item')) {
    return []; // 正常无结果
  }

  const results: NyaaTorrent[] = [];
  const itemRe = /<item>([\s\S]*?)<\/item>/gi;
  let m: RegExpExecArray | null;

  while ((m = itemRe.exec(xml)) !== null) {
    const item = m[1];

    const title = xmlTag(item, 'title');
    if (!title) continue;

    const infoHash = xmlTag(item, 'nyaa:infoHash').toLowerCase();
    // infoHash 是 40 位 hex，缺失则跳过（非正常 torrent 条目）
    if (!infoHash || !/^[a-f0-9]{40}$/.test(infoHash)) continue;

    // 从 <link> 提取 view ID
    const linkM = item.match(/<link>\s*(https?:\/\/nyaa\.si\/view\/(\d+))\s*<\/link>/i);
    const viewId = linkM?.[2] ?? '';

    const magnet     = `magnet:?xt=urn:btih:${infoHash}&dn=${encodeURIComponent(title)}${NYAA_TRACKERS}`;
    const catId      = xmlTag(item, 'nyaa:categoryId');
    const trusted    = xmlTag(item, 'nyaa:trusted').toLowerCase() === 'yes';
    const size       = xmlTag(item, 'nyaa:size');
    const date       = parseRssDate(xmlTag(item, 'pubDate'));
    const seeders    = parseInt(xmlTag(item, 'nyaa:seeders'))   || 0;
    const leechers   = parseInt(xmlTag(item, 'nyaa:leechers'))  || 0;
    const completed  = parseInt(xmlTag(item, 'nyaa:downloads')) || 0;

    results.push({
      id:          viewId,
      title,
      magnet,
      torrentUrl:  viewId ? `https://nyaa.si/download/${viewId}.torrent` : '',
      size,
      date,
      seeders,
      leechers,
      completed,
      trusted,
      category:    NYAA_CAT_MAP[catId] ?? 'Anime',
      source:      'nyaa',
      sourceLabel: 'Nyaa.si',
      hasSeedData: true,
      detailUrl:   viewId ? `https://nyaa.si/view/${viewId}` : '',
    });
  }
  return results;
}

/** Nyaa RSS 主搜索，带 429 重试（指数退避，最多 2 次）
 *  注意：当前因部署环境无法解决 nyaa.si 验证，未在 searchAnime 中调用，保留导出便于后续恢复或单独测试。
 */
export async function fetchNyaa(keyword: string): Promise<NyaaTorrent[]> {
  const url = `https://nyaa.si/?page=rss&q=${encodeURIComponent(keyword)}&c=1_0&f=0`;
  const r = await fetchWithRetry(url, {
    headers: {
      'Accept': 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
      'User-Agent': 'Mozilla/5.0 (compatible; FeedFetcher/1.0)',
    },
    signal: AbortSignal.timeout(15000),
  }, { retries: 2, baseDelay: 1500 });

  if (!r.ok) {
    throw new Error(`nyaa_rss_http_${r.status}`);
  }

  const xml = await r.text();
  return parseNyaaRss(xml);
}
