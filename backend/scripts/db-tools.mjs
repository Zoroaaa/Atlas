/**
 * Node 部署的数据库工具：把 database/migrations 与 database/seeds 应用到本地 SQLite。
 *
 * 约束：迁移记录写入 d1_migrations（与 wrangler 同名表），每个迁移文件在独立事务内执行；
 * 已应用迁移只增不改，编号按文件名排序。seeds 只用于全新环境。
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
/** 仓库根目录（backend/scripts 向上两级） */
export const REPO_ROOT = path.resolve(__dirname, '..', '..');
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'database', 'migrations');
const SEEDS_DIR = path.join(REPO_ROOT, 'database', 'seeds');

/** 解析数据库路径：显式参数 > DATABASE_PATH > 仓库根 data/atlas.sqlite3 */
export function resolveDatabasePath(explicit) {
  const raw = explicit || process.env.DATABASE_PATH || path.join('data', 'atlas.sqlite3');
  return path.resolve(REPO_ROOT, raw);
}

function openDatabase(dbPath) {
  mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA foreign_keys = ON');
  return db;
}

function listSqlFiles(dir) {
  return readdirSync(dir)
    .filter((name) => name.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b, 'en'));
}

function executeSqlFile(db, filePath) {
  const sql = readFileSync(filePath, 'utf8');
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(sql);
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // 已自动回滚时忽略
    }
    throw err;
  }
}

/** 应用未执行的迁移；返回本次新应用的迁移文件名列表 */
export function runMigrations(dbPath, logger = console) {
  const db = openDatabase(dbPath);
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS d1_migrations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT UNIQUE,
        applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);
    const applied = new Set(
      db.prepare('SELECT name FROM d1_migrations').all().map((row) => String(row.name)),
    );
    const files = listSqlFiles(MIGRATIONS_DIR);
    const newlyApplied = [];
    for (const file of files) {
      if (applied.has(file)) continue;
      const fullPath = path.join(MIGRATIONS_DIR, file);
      db.exec('SAVEPOINT migration_sp');
      try {
        db.exec(readFileSync(fullPath, 'utf8'));
        db.prepare('INSERT INTO d1_migrations (name) VALUES (?)').run(file);
        db.exec('RELEASE migration_sp');
      } catch (err) {
        db.exec('ROLLBACK TO migration_sp');
        db.exec('RELEASE migration_sp');
        throw new Error(`迁移执行失败 ${file}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
      }
      newlyApplied.push(file);
      logger.log(`[migrate] applied ${file}`);
    }
    logger.log(`[migrate] 完成：已应用 ${newlyApplied.length} 个，总迁移 ${files.length} 个`);
    return newlyApplied;
  } finally {
    db.close();
  }
}

/** 导入默认种子数据（仅全新环境使用）；返回本次执行的种子文件列表 */
export function runSeeds(dbPath, logger = console) {
  const db = openDatabase(dbPath);
  try {
    const files = listSqlFiles(SEEDS_DIR);
    for (const file of files) {
      executeSqlFile(db, path.join(SEEDS_DIR, file));
      logger.log(`[seed] applied ${file}`);
    }
    logger.log(`[seed] 完成：共 ${files.length} 个种子文件`);
    return files;
  } finally {
    db.close();
  }
}
