/**
 * 有码月榜入口（网页匿名）。
 * 具体抓取逻辑在 javdb-ranking-channel.mjs，本文件只固定通道参数。
 */
import { runRankingChannel } from './javdb-ranking-channel.mjs';

await runRankingChannel({ section: 'censored', period: 'month' });
