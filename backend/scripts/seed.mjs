/**
 * 独立种子入口：`node scripts/seed.mjs [--db <path>]`
 * 仅用于全新环境；种子全部使用 INSERT OR IGNORE，不会覆盖已有配置。
 */
import { resolveDatabasePath, runSeeds } from './db-tools.mjs';

const args = process.argv.slice(2);
let explicitDb;
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--db') explicitDb = args[i + 1];
}
const dbPath = resolveDatabasePath(explicitDb);
console.log(`[seed] database: ${dbPath}`);
runSeeds(dbPath);
