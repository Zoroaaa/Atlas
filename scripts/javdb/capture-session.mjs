/**
 * 本地抓取 JavDB 登录 cookie 并上传到 Atlas（无第三方依赖，走 Chrome DevTools 协议）。
 *
 * 用法：
 *   node scripts/javdb/capture-session.mjs --token <后台生成的一次性上传码> [--api https://atlas.wort.uk]
 *
 * 流程：启动独立 Chrome profile -> 打开 javdb.com 登录页 -> 等待用户完成登录
 *      -> 确认 /users/profile 为登录态 -> 导出 cookie -> POST 到 /api/internal/javdb/session/upload
 *
 * 约束：
 *   - 图形验证码只能人工完成，脚本不代替登录；
 *   - cookie 只在本进程内存与上传请求体中出现，不写日志、不落盘；
 *   - 需要本机安装 Chrome；找不到时用 --chrome 指定路径。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// ── 参数解析 ─────────────────────────────────────────────

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (!key.startsWith('--')) continue;
    args[key.slice(2)] = argv[i + 1];
    i++;
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const TOKEN = String(args.token || '').trim();
const API_BASE = String(args.api || process.env.ATLAS_API_BASE || 'https://atlas.wort.uk').replace(/\/$/, '');
const CHROME = String(args.chrome || process.env.CHROME_PATH || findChrome() || '');
const PORT = 9333;
const LOGIN_URL = 'https://javdb.com/login';
const LOGIN_TIMEOUT_MS = 8 * 60 * 1000;

function findChrome() {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  return candidates.find((item) => fs.existsSync(item)) || '';
}

if (!TOKEN) {
  console.error('缺少 --token：请先在管理后台「JavDB 会话」里生成一次性上传码');
  process.exit(1);
}
if (!CHROME) {
  console.error('找不到 Chrome，请用 --chrome 指定浏览器可执行文件路径');
  process.exit(1);
}

// ── 浏览器与 CDP ─────────────────────────────────────────

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const profileDir = path.join(os.tmpdir(), `atlas-javdb-profile-${Date.now()}`);
const chrome = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profileDir}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--start-maximized',
  LOGIN_URL,
], { stdio: 'ignore' });

async function getPageWsUrl() {
  for (let i = 0; i < 30; i++) {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const list = await response.json();
      const page = list.find((target) => target.type === 'page' && target.url.includes('javdb'));
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch {
      // Chrome 还在启动
    }
    await sleep(1000);
  }
  throw new Error('Chrome DevTools 未就绪');
}

async function connect(url) {
  const ws = new WebSocket(url);
  let nextId = 1;
  const pending = new Map();

  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    }
  });

  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', reject);
  });

  return {
    send(method, params = {}) {
      const id = nextId++;
      ws.send(JSON.stringify({ id, method, params }));
      return new Promise((resolve) => pending.set(id, resolve));
    },
    close() {
      ws.close();
    },
  };
}

// 登录判据：个人页出现退出入口，而不是被重定向回登录页；避免把游客会话当登录态
const CHECK_SIGNED_IN = `(async () => {
  try {
    const response = await fetch('/users/profile', { credentials: 'include' });
    const text = await response.text();
    return JSON.stringify({
      signedIn: response.ok && (text.includes('sign_out') || text.includes('登出') || text.includes('退出登录')),
    });
  } catch (error) {
    return JSON.stringify({ signedIn: false, error: String(error) });
  }
})()`;

async function waitForLogin(client) {
  const deadline = Date.now() + LOGIN_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const { result } = await client.send('Runtime.evaluate', {
      expression: CHECK_SIGNED_IN,
      awaitPromise: true,
      returnByValue: true,
    });
    try {
      const state = JSON.parse(result?.result?.value || '{}');
      if (state.signedIn) return true;
    } catch {
      // 页面还没加载完，继续轮询
    }
    await sleep(3000);
  }
  return false;
}

async function readCookies(client) {
  const { result } = await client.send('Network.getAllCookies');
  const cookies = (result?.cookies || []).filter(
    (cookie) => cookie.domain.endsWith('javdb.com') && cookie.name && cookie.value
  );
  if (cookies.length === 0) return null;

  // 只有登录会话 cookie 代表登录有效期；cf_clearance、验证码等短命 cookie
  // 会在几小时内过期，取全部最小值会把「预计过期」算成 20 小时以内。
  // Chrome 的 expires 是秒级时间戳，-1 表示会话 cookie（关浏览器即失效，无法预估）。
  const sessionCookie =
    cookies.find((cookie) => cookie.name === '_jdb_session') ||
    cookies.find((cookie) => /session|remember/i.test(cookie.name));
  const rawExpires = Number(sessionCookie?.expires);
  // Chrome 可能返回带小数的秒级时间戳，必须取整，否则服务端 int 校验会拒绝整份请求
  const expiresAt = Number.isFinite(rawExpires) && rawExpires > 0 ? Math.round(rawExpires * 1000) : null;

  return {
    cookie: cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join('; '),
    expiresAt,
  };
}

async function upload({ cookie, expiresAt }) {
  const response = await fetch(`${API_BASE}/api/internal/javdb/session/upload`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ token: TOKEN, cookie, expiresAt }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`上传失败: HTTP ${response.status} ${text.slice(0, 200)}`);
  return text;
}

// ── 主流程 ───────────────────────────────────────────────

async function main() {
  console.log('正在打开 JavDB 登录页，请在浏览器窗口内完成登录（含图形验证码）...');
  const client = await connect(await getPageWsUrl());
  await client.send('Network.enable');
  await client.send('Runtime.enable');

  const signedIn = await waitForLogin(client);
  if (!signedIn) {
    console.error('等待登录超时，未检测到登录态');
    process.exitCode = 1;
    return;
  }

  const session = await readCookies(client);
  if (!session) {
    console.error('未读取到 javdb.com 的 cookie');
    process.exitCode = 1;
    return;
  }

  await upload(session);
  console.log(`登录 cookie 已上传（${session.cookie.split('; ').length} 项）`);
}

main()
  .catch((error) => {
    console.error(error?.message || error);
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      await fetch(`http://127.0.0.1:${PORT}/json/close`, { method: 'PUT' });
    } catch {
      // DevTools 已关闭时忽略
    }
    chrome.kill();
    await sleep(500);
    // 临时 profile 只用于本次登录，避免留存登录态
    try {
      fs.rmSync(profileDir, { recursive: true, force: true });
    } catch {
      // Windows 上可能被 Chrome 短暂占用，留给系统临时目录清理
    }
  });
