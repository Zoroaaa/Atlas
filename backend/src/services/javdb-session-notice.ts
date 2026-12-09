/**
 * JavDB 登录 cookie 过期提醒：提前 2 天邮件通知管理员，未处理则每 8 小时重复。
 *
 * 约束：只读 javdb_session 的过期时间，不解密 cookie；已过期的不再提醒
 * （抓取日志里会有明确失败记录），避免无意义的持续轰炸。
 */
import type { Env } from '@/types';
import { listAdminEmails } from '@/repositories/user-repository';
import { getJavdbSessionNoticeState, markJavdbSessionNotice } from './javdb-session';
import { sendEmail } from './email-sender';

/** 提前提醒的窗口：2 天 */
const LEAD_MS = 2 * 24 * 60 * 60 * 1000;
/** 未处理时的重复间隔：8 小时 */
const REPEAT_MS = 8 * 60 * 60 * 1000;

function formatShanghaiTime(timestamp: number): string {
  return new Date(timestamp + 8 * 3600_000).toISOString().replace('T', ' ').slice(0, 16);
}

/** 检查并在需要时发送提醒；返回是否真的发出了邮件 */
export async function runJavdbSessionNotice(env: Env): Promise<boolean> {
  const state = await getJavdbSessionNoticeState(env.DB);
  if (!state?.expiresAt) return false;

  const now = Date.now();
  const remaining = state.expiresAt - now;
  // 已过期：交给抓取失败日志，不再重复提醒
  if (remaining <= 0) return false;
  // 距过期还早，没到提前两天的窗口
  if (remaining > LEAD_MS) return false;
  // 8 小时内已提醒过
  if (state.noticeSentAt && now - state.noticeSentAt < REPEAT_MS) return false;

  const emails = await listAdminEmails(env.DB);
  if (emails.length === 0) {
    console.warn('[javdb-notice] 没有可用的管理员邮箱，跳过提醒');
    return false;
  }

  const hours = Math.max(1, Math.round(remaining / 3_600_000));
  const expireText = formatShanghaiTime(state.expiresAt);
  const consoleUrl = `${(env.SITE_URL || 'https://atlas.wort.uk').replace(/\/$/, '')}/admin-panel/javdb-session`;
  const subject = `【Atlas】JavDB 登录 Cookie 将在约 ${hours} 小时后过期`;

  const html = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;line-height:1.6;color:#1f2937">
      <h2 style="margin:0 0 12px;font-size:18px">JavDB 登录 Cookie 即将过期</h2>
      <p>当前登录态预计在 <strong>${expireText}</strong>（约 ${hours} 小时后）失效。</p>
      <p>失效后<strong>无码榜与 TOP250</strong> 会抓取失败；有码榜与即将发售不受影响。</p>
      <p>处理方式：登录 javdb.com 后复制 Cookie，在后台「JavDB 会话」粘贴保存，或在已登录浏览器里重新获取。</p>
      <p style="margin:20px 0">
        <a href="${consoleUrl}" style="display:inline-block;padding:10px 16px;border-radius:8px;background:#2563eb;color:#fff;text-decoration:none">前往管理后台</a>
      </p>
      <p style="color:#6b7280;font-size:12px">未处理时每 8 小时提醒一次，直至 Cookie 更新或过期。</p>
    </div>
  `.trim();

  let sent = false;
  for (const to of emails) {
    const result = await sendEmail(env, {
      to,
      subject,
      html,
      tags: [{ name: 'type', value: 'javdb_cookie_notice' }],
    });
    if (result.ok) sent = true;
    else console.error(`[javdb-notice] 发送失败 ${to}: ${result.error}`);
  }

  // 只有真的发出去才记录时间，否则下一轮小时任务会立刻重试
  if (sent) await markJavdbSessionNotice(env.DB, now);
  return sent;
}
