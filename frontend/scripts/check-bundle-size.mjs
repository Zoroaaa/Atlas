/**
 * 前端产物体积预算校验
 *
 * 读取 dist/index.html 找出首屏真正加载的 JS（入口 + modulepreload），
 * 与单文件上限、非默认语言包隔离一同校验，超限直接退出 1。
 *
 * 基线（2026-12-01，i18n 拆包后，按文件字节数统计）：
 *   首屏 JS gzip ≈ 218KB / raw ≈ 724KB，单 chunk 最大为入口文件 raw ≈ 533KB。
 * 注意：Vite 报告的 raw 大小是字符数，中文文案会让实际字节更大，这里统一用文件字节数。
 * 预算留约 20% 余量。
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

const DIST_DIR = path.resolve(process.cwd(), 'dist');
const ASSETS_DIR = path.join(DIST_DIR, 'assets');

// 预算值（KB）：首屏 JS 是用户首访必付成本，单 chunk 防止某个路由无限膨胀
const BUDGET = {
  initialJsGzipKB: 280,
  initialJsRawKB: 850,
  maxChunkRawKB: 650,
};

const KB = 1024;

/** 按 gzip 压缩后的字节数（与 CDN 传输量口径一致） */
const gzipSize = (buffer) => gzipSync(buffer, { level: 9 }).length;

const formatKB = (bytes) => `${(bytes / KB).toFixed(1)} KB`;

const fail = (messages) => {
  console.error('\n✗ 产物体积超出预算：');
  for (const message of messages) console.error(`  - ${message}`);
  console.error('\n如为合理增长，请同步上调 scripts/check-bundle-size.mjs 中的 BUDGET 并说明原因。\n');
  process.exit(1);
};

if (!existsSync(path.join(DIST_DIR, 'index.html'))) {
  console.error('未找到 dist/index.html，请先运行 npm run build --workspace=frontend');
  process.exit(1);
}

const html = readFileSync(path.join(DIST_DIR, 'index.html'), 'utf8');

// 首屏 JS = 入口 <script type="module"> + <link rel="modulepreload">
const initialRefs = new Set();
for (const match of html.matchAll(/<script[^>]*\ssrc="([^"]+\.js)"[^>]*>/g)) {
  initialRefs.add(match[1]);
}
for (const match of html.matchAll(/<link[^>]*>/g)) {
  const tag = match[0];
  if (!tag.includes('rel="modulepreload"')) continue;
  const href = /href="([^"]+\.js)"/.exec(tag)?.[1];
  if (href) initialRefs.add(href);
}

const assetPath = (ref) => path.join(DIST_DIR, ref.replace(/^\//, ''));

let initialRaw = 0;
let initialGzip = 0;
const errors = [];

for (const ref of initialRefs) {
  const file = assetPath(ref);
  const buffer = readFileSync(file);
  initialRaw += buffer.length;
  initialGzip += gzipSize(buffer);

  // 非默认语言包必须按需加载，混进首屏说明又变回了全量静态打包
  if (/(^|\/)(en|zh-TW)-[^/]+\.js$/.test(ref)) {
    errors.push(`非默认语言包进入首屏：${ref}`);
  }
}

if (initialGzip > BUDGET.initialJsGzipKB * KB) {
  errors.push(`首屏 JS gzip ${formatKB(initialGzip)} 超过 ${BUDGET.initialJsGzipKB} KB`);
}
if (initialRaw > BUDGET.initialJsRawKB * KB) {
  errors.push(`首屏 JS raw ${formatKB(initialRaw)} 超过 ${BUDGET.initialJsRawKB} KB`);
}

// 单 chunk 上限：懒加载路由也应受约束，避免某个页面把主包体量复制一遍
const jsFiles = readdirSync(ASSETS_DIR).filter((name) => name.endsWith('.js'));
let largest = { name: '', size: 0 };
let totalGzip = 0;
for (const name of jsFiles) {
  const file = path.join(ASSETS_DIR, name);
  const size = statSync(file).size;
  totalGzip += gzipSize(readFileSync(file));
  if (size > largest.size) largest = { name, size };
  if (size > BUDGET.maxChunkRawKB * KB) {
    errors.push(`单 chunk ${name} raw ${formatKB(size)} 超过 ${BUDGET.maxChunkRawKB} KB`);
  }
}

console.log('\n产物体积：');
console.log(`  首屏 JS   gzip ${formatKB(initialGzip)} / ${BUDGET.initialJsGzipKB} KB   raw ${formatKB(initialRaw)} / ${BUDGET.initialJsRawKB} KB`);
console.log(`  最大 chunk ${largest.name} raw ${formatKB(largest.size)} / ${BUDGET.maxChunkRawKB} KB`);
console.log(`  全部 JS   ${jsFiles.length} 个文件，gzip 合计 ${formatKB(totalGzip)}`);

if (errors.length > 0) fail(errors);

console.log('✓ 体积在预算内\n');
