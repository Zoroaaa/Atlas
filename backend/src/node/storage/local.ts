/**
 * 本地目录封面存储驱动：对象按 key 原样落到 MEDIA_LOCAL_DIR，元数据写同目录 `.meta/` 侧车文件。
 *
 * 约束：key 必须是相对路径且不能包含 `..`；上传先写临时文件再 rename，避免 Nginx 读到半截文件。
 * 列表按 key 字典序返回（与 R2 一致），跳过 `.meta` 目录。
 */
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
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

const META_DIR = '.meta';
const DEFAULT_LIST_LIMIT = 1000;

interface SidecarMeta {
  httpMetadata?: MediaHttpMetadata;
  customMetadata?: Record<string, string>;
  uploadedAt?: number;
}

function validateKey(key: string): string[] {
  if (!key || key.startsWith('/') || key.includes('\\') || key.includes('\0')) {
    throw new Error(`非法的对象 key: ${key}`);
  }
  const normalized = path.posix.normalize(key);
  if (normalized !== key || normalized === '.' || normalized === '..' || normalized.startsWith('../')) {
    throw new Error(`非法的对象 key: ${key}`);
  }
  const segments = key.split('/');
  if (segments[0] === META_DIR) {
    throw new Error(`对象 key 不能使用保留前缀 ${META_DIR}: ${key}`);
  }
  return segments;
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

function toPlainMetadata(raw: SidecarMeta | null | undefined): {
  httpMetadata: MediaHttpMetadata;
  customMetadata: Record<string, string>;
} {
  return {
    httpMetadata: raw?.httpMetadata && typeof raw.httpMetadata === 'object' ? raw.httpMetadata : {},
    customMetadata: raw?.customMetadata && typeof raw.customMetadata === 'object' ? raw.customMetadata : {},
  };
}

async function writeAtomic(target: string, data: Buffer | string): Promise<void> {
  await mkdir(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp-${randomUUID()}`;
  await writeFile(tmp, data);
  await rename(tmp, target);
}

function makeBody(key: string, buffer: Buffer, base: Omit<MediaObjectBody, 'key' | 'body' | 'arrayBuffer' | 'text' | 'json' | 'blob'>): MediaObjectBody {
  const bytes = new Uint8Array(buffer);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
  return {
    ...base,
    key,
    body,
    async arrayBuffer(): Promise<ArrayBuffer> {
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    },
    async text(): Promise<string> {
      return Buffer.from(bytes).toString('utf8');
    },
    async json<T = unknown>(): Promise<T> {
      return JSON.parse(Buffer.from(bytes).toString('utf8')) as T;
    },
    async blob(): Promise<Blob> {
      return new Blob([bytes]);
    },
  };
}

export class LocalMediaBucket implements MediaBucket {
  readonly root: string;

  constructor(rootDir: string) {
    this.root = path.resolve(rootDir);
  }

  private objectPath(key: string): string {
    const segments = validateKey(key);
    return path.join(this.root, ...segments);
  }

  private metaPath(key: string): string {
    const segments = validateKey(key);
    return path.join(this.root, META_DIR, ...segments) + '.json';
  }

  private async readSidecar(key: string): Promise<SidecarMeta | null> {
    try {
      const text = await readFile(this.metaPath(key), 'utf8');
      return JSON.parse(text) as SidecarMeta;
    } catch {
      return null;
    }
  }

  async head(key: string): Promise<MediaObject | null> {
    const filePath = this.objectPath(key);
    let info;
    try {
      info = await stat(filePath);
    } catch {
      return null;
    }
    if (!info.isFile()) return null;
    const sidecar = await this.readSidecar(key);
    const { httpMetadata, customMetadata } = toPlainMetadata(sidecar);
    return {
      key,
      size: info.size,
      uploaded: info.mtime,
      httpMetadata,
      customMetadata,
      httpEtag: `"${info.size}-${Math.floor(info.mtimeMs)}"`,
    };
  }

  async get(key: string): Promise<MediaObjectBody | null> {
    const filePath = this.objectPath(key);
    let buffer: Buffer;
    try {
      buffer = await readFile(filePath);
    } catch {
      return null;
    }
    let info;
    try {
      info = await stat(filePath);
    } catch {
      return null;
    }
    const sidecar = await this.readSidecar(key);
    const { httpMetadata, customMetadata } = toPlainMetadata(sidecar);
    const base = {
      size: info.size,
      uploaded: info.mtime,
      httpMetadata,
      customMetadata,
      httpEtag: `"${info.size}-${Math.floor(info.mtimeMs)}"`,
    };
    return makeBody(key, buffer, base);
  }

  async put(key: string, value: MediaPutValue, options: MediaPutOptions = {}): Promise<void> {
    const filePath = this.objectPath(key);
    const buffer = await toBuffer(value);
    await writeAtomic(filePath, buffer);
    const meta: SidecarMeta = {
      httpMetadata: options.httpMetadata ?? {},
      customMetadata: options.customMetadata ?? {},
      uploadedAt: Date.now(),
    };
    await writeAtomic(this.metaPath(key), JSON.stringify(meta));
  }

  async delete(keys: string | string[]): Promise<void> {
    const list = Array.isArray(keys) ? keys : [keys];
    for (const key of list) {
      const filePath = this.objectPath(key);
      const metaPath = this.metaPath(key);
      await Promise.all([
        unlink(filePath).catch(() => undefined),
        unlink(metaPath).catch(() => undefined),
      ]);
    }
  }

  async list(options: MediaListOptions = {}): Promise<MediaListResult> {
    const prefix = options.prefix ?? '';
    const limit = Math.max(1, options.limit ?? DEFAULT_LIST_LIMIT);
    const cursor = options.cursor;

    // 按前缀中的目录部分收窄扫描起点；key 过滤仍以完整字符串前缀为准
    const slashIndex = prefix.lastIndexOf('/');
    const startRel = slashIndex >= 0 ? prefix.slice(0, slashIndex) : '';
    const startAbs = startRel ? path.join(this.root, ...startRel.split('/')) : this.root;

    const collected: MediaObject[] = [];
    const walk = async (absDir: string, relPrefix: string): Promise<void> => {
      let entries;
      try {
        entries = await readdir(absDir, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const entry of entries) {
        if (collected.length > limit) return;
        if (!relPrefix && entry.name === META_DIR) continue;
        const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        const abs = path.join(absDir, entry.name);
        if (entry.isDirectory()) {
          // 目录名必须仍是 prefix 的前缀（或位于其祖先路径），否则整棵子树都不可能匹配
          const dirPrefix = `${rel}/`;
          if (prefix && !prefix.startsWith(dirPrefix) && !dirPrefix.startsWith(prefix)) continue;
          await walk(abs, rel);
          continue;
        }
        if (!entry.isFile()) continue;
        if (prefix && !rel.startsWith(prefix)) continue;
        if (cursor && rel <= cursor) continue;
        let info;
        try {
          info = await stat(abs);
        } catch {
          continue;
        }
        collected.push({
          key: rel,
          size: info.size,
          uploaded: info.mtime,
          httpMetadata: {},
          customMetadata: {},
          httpEtag: `"${info.size}-${Math.floor(info.mtimeMs)}"`,
        });
        if (collected.length > limit) return;
      }
    };

    await walk(startAbs, startRel);
    const truncated = collected.length > limit;
    const objects = truncated ? collected.slice(0, limit) : collected;
    return {
      objects,
      truncated,
      cursor: truncated ? objects[objects.length - 1]?.key : undefined,
    };
  }
}
