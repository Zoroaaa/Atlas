/**
 * DMHY（动漫花园）RSS 解析与抓取。
 *
 * 注意：单次响应约 2MB（含完整 description HTML），因此：
 *   - 只解析前 DMHY_MAX_ITEMS 条，避免无意义的内存/CPU 开销；
 *   - 由搜索路由的 10 分钟 Cache API 兜住重复关键词请求。
 * enclosure 是 base32 形式的 btih，统一转 40 位 hex，兼容客户端。
 */
import type { DmhyItem } from './types';
import { fetchWithRetry } from '@/utils/fetch';
import { xmlTag, decodeXmlEntities, parseRssDate, btihBase32ToHex } from './parse';

const DMHY_RSS_URL = 'https://share.dmhy.org/topics/rss/rss.xml';
const DMHY_MAX_ITEMS = 30;

/** 解析 DMHY RSS；缺 magnet 的条目直接丢弃，不生成假链接 */
function parseDmhyRss(xml: string): DmhyItem[] {
  if (!xml.includes('<item')) return [];

  const results: DmhyItem[] = [];
  const seen = new Set<string>();
  const itemRe = /<item>([\s\S]*?)<\/item>/gi;
  let m: RegExpExecArray | null;

  while ((m = itemRe.exec(xml)) !== null && results.length < DMHY_MAX_ITEMS) {
    const item = m[1];
    const title = xmlTag(item, 'title');
    if (!title) continue;

    // enclosure 优先；部分条目把 magnet 放在 description 的 <a href> 里
    const enclosure = item.match(/<enclosure[^>]*\burl="([^"]+)"/i)?.[1] || '';
    let magnet = enclosure.startsWith('magnet:?') ? decodeXmlEntities(enclosure) : '';
    if (!magnet) {
      const magnetMatch = item.match(/magnet:\?xt=urn:btih:[^"'\s<]+/i);
      magnet = magnetMatch ? decodeXmlEntities(magnetMatch[0]) : '';
    }
    if (!magnet) continue;

    // DMHY 的 magnet 里 dn 为空，补上标题，BT 客户端才能显示可读文件名
    if (/[?&]dn=(&|$)/.test(magnet)) {
      magnet = magnet.replace(/([?&])dn=(&|$)/, `$1dn=${encodeURIComponent(title)}$2`);
    }

    // base32 btih → hex，避免部分 BT 客户端不识别
    const hashMatch = magnet.match(/urn:btih:([a-z2-7]{32})/i);
    if (hashMatch) {
      const hex = btihBase32ToHex(hashMatch[1]);
      if (hex) magnet = magnet.replace(hashMatch[1], hex);
    }

    if (seen.has(magnet)) continue;
    seen.add(magnet);

    // RSS 里没有文件大小（enclosure length 恒为 1），size 留空由前端隐藏
    // <author> 是发布者账号（如 c8l），字幕组在标题前缀 [组名] 里
    const group = title.match(/^\[([^\]]+)\]/)?.[1]?.trim() || '';
    // <link>/<guid> 给的是 http，统一升 https，避免前端外链走明文
    const link = xmlTag(item, 'link').replace(/^http:\/\//i, 'https://');

    results.push({
      title,
      magnet,
      size: '',
      pubDate: parseRssDate(xmlTag(item, 'pubDate')),
      group,
      detailUrl: link,
    });
  }

  return results;
}

export async function fetchDmhy(keyword: string): Promise<DmhyItem[]> {
  const url = `${DMHY_RSS_URL}?keyword=${encodeURIComponent(keyword)}`;
  const r = await fetchWithRetry(url, {
    headers: {
      'Accept': 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
      'User-Agent': 'Mozilla/5.0 (compatible; Atlas/1.0; +https://github.com/Zoroaaa)',
    },
    signal: AbortSignal.timeout(15000),
  }, { retries: 1, baseDelay: 500 });

  if (!r.ok) throw new Error(`dmhy_http_${r.status}`);
  const xml = await r.text();
  // 被 CF/验证码拦截时返回 HTML，必须报错而不是当作“无结果”
  if (/<html[\s>]/i.test(xml)) throw new Error('dmhy_blocked: response is HTML');

  return parseDmhyRss(xml);
}
