/**
 * 独立迁移入口：`node scripts/migrate.mjs [--db <path>]`
 */
import { resolveDatabasePath, runMigrations } from './db-tools.mjs';

const args = process.argv.slice(2);
let explicitDb;
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--db') explicitDb = args[i + 1];
}
const dbPath = resolveDatabasePath(explicitDb);
console.log(`[migrate] database: ${dbPath}`);
runMigrations(dbPath);
