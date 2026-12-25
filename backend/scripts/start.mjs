/**
 * Node 运行时启动入口：先按配置自动执行迁移，再加载构建后的服务入口。
 *
 * 默认把数据库与本地封面目录落到仓库根 data/ 下，可用 DATABASE_PATH / MEDIA_LOCAL_DIR 覆盖；
 * 设置 AUTO_MIGRATE=false 可跳过启动迁移（由独立迁移步骤负责）。
 */
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { REPO_ROOT, resolveDatabasePath, runMigrations } from './db-tools.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverEntry = path.resolve(__dirname, '..', 'dist', 'server.mjs');

if (!process.env.DATABASE_PATH) {
  process.env.DATABASE_PATH = resolveDatabasePath();
}
if (!process.env.MEDIA_LOCAL_DIR) {
  process.env.MEDIA_LOCAL_DIR = path.join(REPO_ROOT, 'data', 'media');
}
if (!process.env.STATIC_DIR) {
  const distDir = path.join(REPO_ROOT, 'frontend', 'dist');
  if (existsSync(distDir)) process.env.STATIC_DIR = distDir;
}

if (process.env.AUTO_MIGRATE !== 'false') {
  console.log(`[start] database: ${process.env.DATABASE_PATH}`);
  runMigrations(process.env.DATABASE_PATH);
}

if (!existsSync(serverEntry)) {
  console.error(`[start] 未找到服务入口 ${serverEntry}，请先执行 npm run node:build --workspace=backend`);
  process.exit(1);
}

await import(pathToFileURL(serverEntry).href);
