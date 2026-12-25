/**
 * Node 运行时补齐 Workers 专有全局：Cache API 与 ExecutionContext。
 *
 * 约束：业务代码大量使用 caches.default（搜索结果、榜单、熔断、统计缓存），
 * Node 没有该全局，这里用进程内 LRU 内存缓存实现 match/put/delete 最小子集；
 * 多进程部署时各进程缓存独立，仅作为性能缓存，不承担一致性职责。
 */

interface CacheEntry {
  body: Uint8Array;
  status: number;
  statusText: string;
  headers: Array<[string, string]>;
  expiresAt: number;
}

const MAX_CACHE_ENTRIES = 2000;
const MAX_CACHE_BYTES = 64 * 1024 * 1024;
const DEFAULT_CACHE_TTL_SECONDS = 300;

function cacheKeyOf(input: RequestInfo | URL): string {
  if (typeof input === 'string') return `GET ${new URL(input).toString()}`;
  if (input instanceof URL) return `GET ${input.toString()}`;
  const request = input as Request;
  const method = (request.method || 'GET').toUpperCase();
  return `${method} ${request.url}`;
}

function parseTtlSeconds(response: Response): number {
  const cacheControl = response.headers.get('cache-control') || '';
  const match = /(?:^|,)\s*(?:s-maxage|max-age)=(\d+)/i.exec(cacheControl);
  if (match) {
    const seconds = Number(match[1]);
    if (Number.isFinite(seconds) && seconds > 0) return seconds;
  }
  return DEFAULT_CACHE_TTL_SECONDS;
}

/** 进程内 Cache API 最小实现，只实现业务实际用到的 default.match/put/delete */
class MemoryCache {
  private readonly entries = new Map<string, CacheEntry>();
  private totalBytes = 0;

  async match(input: RequestInfo | URL): Promise<Response | undefined> {
    const key = cacheKeyOf(input);
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.remove(key, entry);
      return undefined;
    }
    // 触达后移到 Map 末尾，淘汰时优先移除最久未访问项
    this.entries.delete(key);
    this.entries.set(key, entry);
    return new Response(entry.body.slice(), {
      status: entry.status,
      statusText: entry.statusText,
      headers: entry.headers,
    });
  }

  async put(input: RequestInfo | URL, response: Response): Promise<void> {
    if (response.status === 206) return;
    const cacheControl = response.headers.get('cache-control') || '';
    if (/\bno-store\b/i.test(cacheControl)) return;
    const key = cacheKeyOf(input);
    const buffer = new Uint8Array(await response.arrayBuffer());
    if (buffer.byteLength > MAX_CACHE_BYTES) return;
    const entry: CacheEntry = {
      body: buffer,
      status: response.status,
      statusText: response.statusText,
      headers: Array.from(response.headers.entries()),
      expiresAt: Date.now() + parseTtlSeconds(response) * 1000,
    };
    const previous = this.entries.get(key);
    if (previous) this.remove(key, previous);
    this.entries.set(key, entry);
    this.totalBytes += buffer.byteLength;
    this.evictIfNeeded();
  }

  async delete(input: RequestInfo | URL): Promise<boolean> {
    const key = cacheKeyOf(input);
    const entry = this.entries.get(key);
    if (!entry) return false;
    this.remove(key, entry);
    return true;
  }

  private remove(key: string, entry: CacheEntry): void {
    if (this.entries.delete(key)) {
      this.totalBytes -= entry.body.byteLength;
    }
  }

  private evictIfNeeded(): void {
    for (const [key, entry] of this.entries) {
      const expired = entry.expiresAt <= Date.now();
      const overLimit = this.entries.size > MAX_CACHE_ENTRIES || this.totalBytes > MAX_CACHE_BYTES;
      if (!expired && !overLimit) break;
      this.remove(key, entry);
    }
  }
}

const memoryCache = new MemoryCache();

/** 安装 caches 全局（仅在 Node 没有原生 caches 时生效，不影响 Workers 运行时） */
export function installCachesShim(): void {
  const globalRef = globalThis as unknown as { caches?: { default?: unknown } };
  if (globalRef.caches?.default) return;
  globalRef.caches = { default: memoryCache };
}

/** 与 Workers ExecutionContext 对齐的最小实现，跟踪 waitUntil 任务供优雅退出等待 */
export class NodeExecutionContext {
  private readonly pending = new Set<Promise<void>>();

  /** 后台任务挂载点；吞掉未处理异常只记录日志，避免进程因后台任务崩溃 */
  waitUntil(promise: Promise<unknown>): void {
    const tracked = Promise.resolve(promise)
      .then(
        () => undefined,
        (err) => {
          console.error('[waitUntil] background task failed:', err);
        },
      )
      .finally(() => {
        this.pending.delete(tracked);
      });
    this.pending.add(tracked);
  }

  passThroughOnException(): void {
    // Node 运行时不存在 Worker 的异常穿透语义，保持空实现
  }

  /** 等待当前所有后台任务结束 */
  async drain(): Promise<void> {
    while (this.pending.size > 0) {
      await Promise.all(Array.from(this.pending));
    }
  }

  get pendingCount(): number {
    return this.pending.size;
  }
}
