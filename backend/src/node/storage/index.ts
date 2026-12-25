/**
 * 封面存储驱动工厂：按 MEDIA_STORAGE_DRIVER（local 默认 / s3）创建实现。
 */
import { LocalMediaBucket } from './local';
import { S3MediaBucket } from './s3';
import type { MediaBucket } from './types';

export type MediaStorageDriver = 'local' | 's3';

export interface MediaStorageFactoryConfig {
  driver: string | undefined;
  localDir: string;
  s3?: {
    endpoint?: string;
    region?: string;
    bucket?: string;
    accessKeyId?: string;
    secretAccessKey?: string;
    forcePathStyle?: string;
  };
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback;
  return !['0', 'false', 'no', 'off'].includes(value.trim().toLowerCase());
}

/** 创建封面存储驱动；配置缺失时抛错，避免启动后到首次取图才失败 */
export function createMediaBucket(config: MediaStorageFactoryConfig): MediaBucket {
  const driver = (config.driver || 'local').trim().toLowerCase();
  if (driver === 's3') {
    const s3 = config.s3 ?? {};
    const missing = [
      ['S3_BUCKET', s3.bucket],
      ['S3_ACCESS_KEY_ID', s3.accessKeyId],
      ['S3_SECRET_ACCESS_KEY', s3.secretAccessKey],
    ]
      .filter(([, value]) => !value)
      .map(([name]) => name);
    if (missing.length > 0) {
      throw new Error(`S3 存储驱动缺少必填环境变量: ${missing.join(', ')}`);
    }
    return new S3MediaBucket({
      endpoint: s3.endpoint,
      region: s3.region || 'auto',
      bucket: s3.bucket as string,
      accessKeyId: s3.accessKeyId as string,
      secretAccessKey: s3.secretAccessKey as string,
      forcePathStyle: parseBoolean(s3.forcePathStyle, true),
    });
  }
  if (driver === 'local') {
    return new LocalMediaBucket(config.localDir);
  }
  throw new Error(`不支持的 MEDIA_STORAGE_DRIVER: ${driver}（可选 local / s3）`);
}

export type { MediaBucket };
