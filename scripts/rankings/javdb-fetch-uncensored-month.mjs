/**
 * 无码月榜入口（需登录态）。
 * 具体抓取逻辑在 javdb-ranking-channel.mjs，本文件只固定通道参数。
 */
import { runRankingChannel } from './javdb-ranking-channel.mjs';

await runRankingChannel({ section: 'uncensored', period: 'month' });
