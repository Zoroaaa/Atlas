/**
 * Node 运行时 Env 构造：把环境变量映射为 Worker 版本的 Env 绑定，并替换 DB/MEDIA。
 *
 * 约束：敏感值只从环境变量读取，不写死、不打印；JWT_SECRET 缺失直接启动失败，
 * 避免服务起来后所有登录态都验证失败。
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { Env } from '@/types';
import type { D1Database, R2Bucket } from '@cloudflare/workers-types';
import { SqliteD1Database } from './d1';
import { createMediaBucket } from './storage';

/** 与 backend/src/types/index.ts 的 Env 字段一一对应；新增配置项时同步补充 */
const ENV_STRING_KEYS = [
  'JWT_SECRET',
  'RESEND_API_KEY',
  'MAILTRAP_API_TOKEN',
  'MAILTRAP_API_URL',
  'BREVO_API_KEY',
  'APP_VERSION',
  'APP_ENV',
  'SITE_URL',
  'FRONTEND_URL',
  'BACKEND_URL',
  'PROXY_HOST',
  'MEDIA_PUBLIC_BASE',
  'DEFAULT_FROM_EMAIL',
  'DEFAULT_FROM_NAME',
  'JWT_EXPIRY_DAYS',
  'ENABLE_ACTION_LOGGING',
  'GITHUB_CLIENT_ID',
  'GITHUB_CLIENT_SECRET',
  'GITHUB_RELEASE_TOKEN',
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'TMDB_API_KEY',
  'RANKINGS_IMPORT_SECRET',
  'JAVDB_WEB_BASE',
  'ENABLE_ALIAS_AI',
  'ALIAS_AI_MODEL',
  'VAPID_PUBLIC_KEY',
  'VAPID_PRIVATE_KEY',
  'VAPID_SUBJECT',
] as const;

export interface NodeRuntime {
  env: Env;
  db: SqliteD1Database;
  databasePath: string;
  storageDriver: string;
  mediaLocalDir: string;
  close(): void;
}

export function createNodeRuntime(): NodeRuntime {
  const jwtSecret = process.env.JWT_SECRET;
  if (!jwtSecret) {
    throw new Error('缺少必填环境变量 JWT_SECRET（用于签发/校验登录令牌与退订链接）');
  }

  const databasePath = path.resolve(process.env.DATABASE_PATH || path.join('data', 'atlas.sqlite3'));
  mkdirSync(path.dirname(databasePath), { recursive: true });
  const db = new SqliteD1Database(databasePath);

  const mediaLocalDir = path.resolve(process.env.MEDIA_LOCAL_DIR || path.join('data', 'media'));
  const storageDriver = (process.env.MEDIA_STORAGE_DRIVER || 'local').trim().toLowerCase();
  if (storageDriver === 'local') {
    // 提前创建数据目录，挂载到 Nginx 时不会因为目录不存在而启动失败
    mkdirSync(mediaLocalDir, { recursive: true });
  }
  const media = createMediaBucket({
    driver: storageDriver,
    localDir: mediaLocalDir,
    s3: {
      endpoint: process.env.S3_ENDPOINT,
      region: process.env.S3_REGION,
      bucket: process.env.S3_BUCKET,
      accessKeyId: process.env.S3_ACCESS_KEY_ID,
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
      forcePathStyle: process.env.S3_FORCE_PATH_STYLE,
    },
  });

  const env = {} as Env;
  for (const key of ENV_STRING_KEYS) {
    const value = process.env[key];
    if (value !== undefined) {
      (env as unknown as Record<string, string>)[key] = value;
    }
  }
  env.DB = db as unknown as D1Database;
  env.MEDIA = media as unknown as R2Bucket;

  return {
    env,
    db,
    databasePath,
    storageDriver,
    mediaLocalDir,
    close() {
      db.close();
    },
  };
}
