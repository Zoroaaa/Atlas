/**
 * 从 Atlas 内部接口拉取 JavDB 登录 cookie，并写入 GitHub Actions 的环境变量文件。
 *
 * 用法（GitHub Actions）：
 *   node scripts/javdb/load-session-env.mjs >> "$GITHUB_ENV"
 *
 * 约束：cookie 只经 stdout 以 GITHUB_ENV heredoc 形式输出，不打印到日志；
 * 会话不存在时以退出码 1 结束，让 workflow 明确失败而不是带着空 cookie 继续抓取。
 */
const IMPORT_URL = process.env.ATLAS_RANKING_IMPORT_URL || '';
const SECRET = process.env.RANKINGS_IMPORT_SECRET || '';

if (!IMPORT_URL || !SECRET) {
  console.error('Missing ATLAS_RANKING_IMPORT_URL or RANKINGS_IMPORT_SECRET');
  process.exit(1);
}

const origin = new URL(IMPORT_URL).origin;

let response;
try {
  response = await fetch(`${origin}/api/internal/javdb/session`, {
    headers: {
      accept: 'application/json',
      'x-rankings-secret': SECRET,
      'user-agent': 'Atlas-Javdb-Session/1.0',
    },
    signal: AbortSignal.timeout(20_000),
  });
} catch (error) {
  console.error(`session request failed: ${error?.message || error}`);
  process.exit(1);
}

if (response.status === 404) {
  console.error('JavDB 会话未配置：请在管理后台「JavDB 会话」生成上传码并本地登录');
  process.exit(1);
}
if (!response.ok) {
  console.error(`session request failed: HTTP ${response.status}`);
  process.exit(1);
}

const payload = await response.json();
const cookie = payload?.data?.cookie;
if (!cookie) {
  console.error('JavDB 会话响应缺少 cookie');
  process.exit(1);
}

// heredoc 形式避免 cookie 里的分号与空格被 GITHUB_ENV 解析成多行
process.stdout.write(`JAVDB_COOKIE<<__ATLAS_JAVDB_COOKIE__\n${cookie}\n__ATLAS_JAVDB_COOKIE__\n`);
process.stderr.write('JavDB 会话已加载\n');
