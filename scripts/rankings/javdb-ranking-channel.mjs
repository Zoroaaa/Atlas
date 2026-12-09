/**
 * 单个 JavDB 榜单通道抓取（网页）。
 *
 * 有码榜匿名可抓；无码榜要求登录，必须通过 JAVDB_COOKIE 注入会话。
 * 输出 { "movies": [...] }，与 javdb-cli --json 一致，供 javdb-to-atlas.mjs 转换。
 */
import fs from 'node:fs';
import { fetchHtml, hasAuthCookie, parseMovieItems } from '../lib/javdb-web.mjs';

const PERIOD_PARAM = { week: 'weekly', month: 'monthly' };

function mapMovie(item) {
  return {
    number: item.code,
    title: item.title,
    origin_title: item.title,
    cover_url: item.cover,
    thumb_url: item.cover,
    id: item.id,
  };
}

/** 抓取榜单网页；页面顺序即名次 */
async function fetchRanking(section, period) {
  const html = await fetchHtml(`/rankings/movies?p=${PERIOD_PARAM[period]}&t=${section}`);
  const movies = parseMovieItems(html).map(mapMovie);
  if (movies.length === 0) throw new Error('empty movie list');
  return movies;
}

/** 抓取并写出 ${section}-${period}.json；失败时写空列表并以退出码 1 结束 */
export async function runRankingChannel({ section, period }) {
  const file = `${section}-${period}.json`;
  try {
    // 无码榜未登录时会返回登录墙页面，提前给出可读原因
    if (section !== 'censored' && !hasAuthCookie()) {
      throw new Error('uncensored ranking requires JAVDB_COOKIE');
    }
    const movies = await fetchRanking(section, period);
    fs.writeFileSync(file, JSON.stringify({ movies }), 'utf8');
    console.log(`${file} ${movies.length} movies`);
  } catch (error) {
    fs.writeFileSync(file, '{"movies":[]}', 'utf8');
    console.error(`${section}/${period} ranking fetch failed: ${error?.message || error}`);
    process.exitCode = 1;
  }
}
