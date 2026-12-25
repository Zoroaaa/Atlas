/**
 * S3 兼容封面存储驱动（AWS S3 / Cloudflare R2 S3 API / MinIO / 自建兼容服务）。
 *
 * 约束：与本地驱动实现同一 MediaBucket 接口，供业务层通过 env.MEDIA 无感知切换；
 * 不读取 process.env，配置由工厂显式传入，避免隐式依赖。
 */
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import type {
  MediaBucket,
  MediaHttpMetadata,
  MediaListOptions,
  MediaListResult,
  MediaObject,
  MediaObjectBody,
  MediaPutOptions,
  MediaPutValue,
} from './types';

export interface S3MediaConfig {
  endpoint?: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
}

const DEFAULT_LIST_LIMIT = 1000;
const DELETE_CHUNK_SIZE = 1000;

function isNotFoundError(err: unknown): boolean {
  const candidate = err as { name?: string; $metadata?: { httpStatusCode?: number } };
  return (
    candidate?.name === 'NotFound' ||
    candidate?.name === 'NoSuchKey' ||
    candidate?.$metadata?.httpStatusCode === 404
  );
}

function toMetadata(date: Date | undefined): Date {
  return date instanceof Date ? date : new Date();
}

function sanitizeCustomMetadata(input: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!input) return out;
  for (const [key, value] of Object.entries(input)) {
    // S3 自定义元数据只允许 ASCII 可打印字符，非 ASCII 字符替换为 ? 保持写入不失败
    out[key] = String(value).replace(/[^\x20-\x7E]/g, '?');
  }
  return out;
}

async function toBuffer(value: MediaPutValue): Promise<Buffer> {
  if (typeof value === 'string') return Buffer.from(value, 'utf8');
  if (value instanceof ArrayBuffer) return Buffer.from(new Uint8Array(value));
  if (ArrayBuffer.isView(value)) {
    return Buffer.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
  }
  if (typeof Blob !== 'undefined' && value instanceof Blob) {
    return Buffer.from(await value.arrayBuffer());
  }
  const stream = value as ReadableStream<Uint8Array>;
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      if (chunk) chunks.push(chunk);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

function makeBody(key: string, bytes: Uint8Array, base: Omit<MediaObjectBody, 'key' | 'body' | 'arrayBuffer' | 'text' | 'json' | 'blob'>): MediaObjectBody {
  const copy = new Uint8Array(bytes);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(copy);
      controller.close();
    },
  });
  return {
    ...base,
    key,
    body,
    async arrayBuffer(): Promise<ArrayBuffer> {
      return copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength) as ArrayBuffer;
    },
    async text(): Promise<string> {
      return Buffer.from(copy).toString('utf8');
    },
    async json<T = unknown>(): Promise<T> {
      return JSON.parse(Buffer.from(copy).toString('utf8')) as T;
    },
    async blob(): Promise<Blob> {
      return new Blob([copy]);
    },
  };
}

export class S3MediaBucket implements MediaBucket {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config: S3MediaConfig) {
    this.bucket = config.bucket;
    this.client = new S3Client({
      region: config.region,
      endpoint: config.endpoint,
      forcePathStyle: config.forcePathStyle,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    });
  }

  async head(key: string): Promise<MediaObject | null> {
    try {
      const res = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return {
        key,
        size: Number(res.ContentLength ?? 0),
        uploaded: toMetadata(res.LastModified),
        httpMetadata: {
          contentType: res.ContentType,
          cacheControl: res.CacheControl,
          contentDisposition: res.ContentDisposition,
          contentEncoding: res.ContentEncoding,
          contentLanguage: res.ContentLanguage,
        },
        customMetadata: res.Metadata ?? {},
        httpEtag: res.ETag ?? '',
      };
    } catch (err) {
      if (isNotFoundError(err)) return null;
      throw err;
    }
  }

  async get(key: string): Promise<MediaObjectBody | null> {
    try {
      const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      const body = res.Body as { transformToByteArray?: () => Promise<Uint8Array> } | undefined;
      const bytes = body?.transformToByteArray ? await body.transformToByteArray() : new Uint8Array(0);
      const base = {
        size: Number(res.ContentLength ?? bytes.byteLength),
        uploaded: toMetadata(res.LastModified),
        httpMetadata: {
          contentType: res.ContentType,
          cacheControl: res.CacheControl,
          contentDisposition: res.ContentDisposition,
          contentEncoding: res.ContentEncoding,
          contentLanguage: res.ContentLanguage,
        } as MediaHttpMetadata,
        customMetadata: res.Metadata ?? {},
        httpEtag: res.ETag ?? '',
      };
      return makeBody(key, bytes, base);
    } catch (err) {
      if (isNotFoundError(err)) return null;
      throw err;
    }
  }

  async put(key: string, value: MediaPutValue, options: MediaPutOptions = {}): Promise<void> {
    const buffer = await toBuffer(value);
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: buffer,
        ContentType: options.httpMetadata?.contentType,
        CacheControl: options.httpMetadata?.cacheControl,
        ContentDisposition: options.httpMetadata?.contentDisposition,
        ContentEncoding: options.httpMetadata?.contentEncoding,
        ContentLanguage: options.httpMetadata?.contentLanguage,
        Metadata: sanitizeCustomMetadata(options.customMetadata),
      }),
    );
  }

  async delete(keys: string | string[]): Promise<void> {
    const list = Array.isArray(keys) ? keys : [keys];
    if (list.length === 0) return;
    if (list.length === 1) {
      await this.client
        .send(new DeleteObjectCommand({ Bucket: this.bucket, Key: list[0] }))
        .catch((err) => {
          if (!isNotFoundError(err)) throw err;
        });
      return;
    }
    for (let start = 0; start < list.length; start += DELETE_CHUNK_SIZE) {
      const chunk = list.slice(start, start + DELETE_CHUNK_SIZE);
      await this.client.send(
        new DeleteObjectsCommand({
          Bucket: this.bucket,
          Delete: { Objects: chunk.map((Key) => ({ Key })), Quiet: true },
        }),
      );
    }
  }

  async list(options: MediaListOptions = {}): Promise<MediaListResult> {
    const limit = Math.max(1, Math.min(DEFAULT_LIST_LIMIT, options.limit ?? DEFAULT_LIST_LIMIT));
    const res = await this.client.send(
      new ListObjectsV2Command({
        Bucket: this.bucket,
        Prefix: options.prefix,
        ContinuationToken: options.cursor,
        MaxKeys: limit,
      }),
    );
    const objects: MediaObject[] = (res.Contents ?? []).map((item) => ({
      key: item.Key ?? '',
      size: Number(item.Size ?? 0),
      uploaded: toMetadata(item.LastModified),
      httpMetadata: {},
      customMetadata: {},
      httpEtag: item.ETag ?? '',
    }));
    const truncated = Boolean(res.IsTruncated);
    return {
      objects,
      truncated,
      cursor: truncated ? res.NextContinuationToken : undefined,
    };
  }
}
