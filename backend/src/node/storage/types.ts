/**
 * 封面存储抽象：业务代码仍通过 Env['MEDIA']（R2Bucket 兼容子集）访问对象，
 * 由本地目录驱动或 S3 兼容驱动在 Node 运行时提供实现，Worker 路径保持原生 R2 不变。
 */

export interface MediaHttpMetadata {
  contentType?: string;
  cacheControl?: string;
  contentDisposition?: string;
  contentEncoding?: string;
  contentLanguage?: string;
}

export interface MediaObject {
  key: string;
  size: number;
  uploaded: Date;
  httpMetadata: MediaHttpMetadata;
  customMetadata: Record<string, string>;
  httpEtag: string;
}

export interface MediaObjectBody extends MediaObject {
  body: ReadableStream<Uint8Array>;
  arrayBuffer(): Promise<ArrayBuffer>;
  text(): Promise<string>;
  json<T = unknown>(): Promise<T>;
  blob(): Promise<Blob>;
}

export interface MediaPutOptions {
  httpMetadata?: MediaHttpMetadata;
  customMetadata?: Record<string, string>;
}

export type MediaPutValue =
  | string
  | ArrayBuffer
  | ArrayBufferView
  | Blob
  | ReadableStream<Uint8Array>;

export interface MediaListOptions {
  prefix?: string;
  limit?: number;
  cursor?: string;
}

export interface MediaListResult {
  objects: MediaObject[];
  truncated: boolean;
  cursor?: string;
}

export interface MediaBucket {
  head(key: string): Promise<MediaObject | null>;
  get(key: string): Promise<MediaObjectBody | null>;
  put(key: string, value: MediaPutValue, options?: MediaPutOptions): Promise<void>;
  delete(keys: string | string[]): Promise<void>;
  list(options?: MediaListOptions): Promise<MediaListResult>;
}
