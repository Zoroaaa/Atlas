/**
 * AnimeTosho 搜索页解析与抓取。
 *
 * URL: https://animetosho.org/search?q={keyword}
 *
 * 原 JSON 端点 feed.animetosho.org/json 已无 A 记录（公共 DNS 只返回 SOA），
 * Workers 侧 DNS 解析失败，表现为「数据源暂时不可用」；站点页面本身正常。
 * 因此改为解析搜索页 HTML，返回格式复用 NyaaTorrent（结构一致）。
 */
import type { NyaaTorrent } from './types';
import { formatBytes } from '@/utils/format';
import { decodeXmlEntities, btihBase32ToHex } from './parse';

export async function fetchAnimeTosho(keyword: string): Promise<NyaaTorrent[]> {
  const url = `https://animetosho.org/search?q=${encodeURIComponent(keyword)}`;
  const r = await fetch(url, {
    headers: {
      'Accept': 'text/html,application/xhtml+xml',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    },
    signal: AbortSignal.timeout(15000),
  });

  if (!r.ok) {
    throw new Error(`animetosho_http_${r.status}`);
  }

  const html = await r.text();
  // 搜索页单页最多 75 条；与其它源保持同一量级，取前 30 条
  return parseAnimeToshoHtml(html).slice(0, 30);
}

/** AnimeTosho 通用 trackers */
const AT_TRACKERS = [
  'udp://open.stealth.si:80/announce',
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'http://nyaa.tracker.wf:7777/announce',
].map(t => `&tr=${encodeURIComponent(t)}`).join('');

/**
 * 解析 AnimeTosho 搜索结果页。
 * 每条记录形如：
 *   <div class="home_list_entry ...">
 *     <div class="size" title="Total file size: 38,431,887,673 bytes">35.79 GB</div>
 *     <div class="link"><a href="https://animetosho.org/view/xxx.n2077734">标题</a></div>
 *     ... <a href="magnet:?xt=urn:btih:<base32>&...">Magnet</a>
 *     <span title="Seeders: 4 / Leechers: 1">
 *     <a href="https://nyaa.si/download/2077734.torrent">
 */
function parseAnimeToshoHtml(html: string): NyaaTorrent[] {
  const chunks = html.split(/<div class="home_list_entry[^"]*"/).slice(1);
  const items: NyaaTorrent[] = [];

  for (const chunk of chunks) {
    const link = chunk.match(/<div class="link"><a href="(https:\/\/animetosho\.org\/view\/[^"]+)"[^>]*>([\s\S]*?)<\/a><\/div>/);
    if (!link) continue;

    const detailUrl = link[1];
    const title = decodeXmlEntities(link[2].replace(/<[^>]+>/g, '')).trim();
    if (!title) continue;

    const sizeMatch = chunk.match(/<div class="size"[^>]*title="Total file size: ([\d,]+) bytes"/);
    const size = sizeMatch ? formatBytes(parseInt(sizeMatch[1].replace(/,/g, '')) || 0) : '';

    // 页面里的 btih 是 32 位 base32，转成 40 位 hex 后统一拼 magnet
    const magnetMatch = chunk.match(/href="magnet:\?xt=urn:btih:([A-Za-z0-9]{32,40})/);
    let magnet = '';
    if (magnetMatch) {
      const raw = magnetMatch[1];
      const hex = raw.length === 32 ? btihBase32ToHex(raw) : raw.toLowerCase();
      magnet = `magnet:?xt=urn:btih:${hex.toUpperCase()}${AT_TRACKERS}`;
    }

    const seedMatch = chunk.match(/title="Seeders: (\d+) \/ Leechers: (\d+)"/);
    const nyaaId = chunk.match(/nyaa\.si\/view\/(\d+)/)?.[1]
      || detailUrl.match(/\.n(\d+)$/)?.[1]
      || '';
    const torrentUrl = chunk.match(/href="(https:\/\/nyaa\.si\/download\/\d+\.torrent)"/)?.[1] || '';
    const dateMatch = chunk.match(/title="Date\/time submitted: (\d{2})\/(\d{2})\/(\d{4})/);
    const date = dateMatch ? `${dateMatch[3]}-${dateMatch[2]}-${dateMatch[1]}` : '';

    items.push({
      id: nyaaId || detailUrl,
      title,
      magnet,
      torrentUrl,
      size,
      date,
      seeders: seedMatch ? parseInt(seedMatch[1]) || 0 : 0,
      leechers: seedMatch ? parseInt(seedMatch[2]) || 0 : 0,
      completed: 0,
      trusted: false,
      category: 'Anime',
      source: 'animetosho' as const,
      sourceLabel: 'AnimeTosho',
      hasSeedData: !!seedMatch,
      detailUrl,
    });
  }

  return items;
}
