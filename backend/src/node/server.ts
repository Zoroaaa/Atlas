/**
 * Node 运行时 HTTP 入口：启动 @hono/node-server 承载原 Worker fetch handler。
 *
 * 约束：复用 backend/src/index.ts 的默认导出（路由/cron 逻辑不变），
 * 只在这里注入 SQLite 版 Env、执行上下文与可选静态资源；Worker/wrangler 路径不经过本文件。
 */
import { existsSync } from 'node:fs';
import { serve } from '@hono/node-server';
import { installCachesShim, NodeExecutionContext } from './shims';
import { createNodeRuntime } from './env';
import { createStaticHandler } from './static';
import { startScheduler, type SchedulerHandle } from './scheduler';

installCachesShim();

const PORT = Number(process.env.PORT || '8787');
const HOSTNAME = process.env.HOST || '0.0.0.0';
const SCHEDULER_ENABLED = !['0', 'false', 'no', 'off'].includes(
  (process.env.SCHEDULER_ENABLED || 'true').trim().toLowerCase(),
);
const STATIC_DIR = process.env.STATIC_DIR ? process.env.STATIC_DIR.trim() : '';

/** 后端路径（/api、/proxy）必须交给 Worker handler，不能被静态回退截获 */
function isBackendPath(pathname: string): boolean {
  return (
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    pathname === '/proxy' ||
    pathname.startsWith('/proxy/')
  );
}

/** 把反向代理传入的客户端 IP 归一成业务代码使用的 CF-Connecting-IP */
function normalizeClientIp(request: Request): Request {
  if (request.headers.get('cf-connecting-ip')) return request;
  const forwarded = request.headers.get('x-forwarded-for') || request.headers.get('x-real-ip');
  const ip = forwarded?.split(',')[0]?.trim();
  if (!ip) return request;
  try {
    // 直接构造的 Request 的 headers 可变；失败时退回复制构造
    request.headers.set('cf-connecting-ip', ip);
    return request;
  } catch {
    try {
      const headers = new Headers(request.headers);
      headers.set('cf-connecting-ip', ip);
      return new Request(request, { headers });
    } catch {
      return request;
    }
  }
}

async function main(): Promise<void> {
  const runtime = createNodeRuntime();
  const { env } = runtime;

  // 动态加载确保 caches shim 在业务模块求值前安装
  const workerModule = await import('@/index');
  const worker = workerModule.default;

  const staticHandler = STATIC_DIR ? createStaticHandler(STATIC_DIR) : null;
  if (staticHandler) {
    if (existsSync(STATIC_DIR)) {
      console.log(`[server] 静态资源目录: ${STATIC_DIR}`);
    } else {
      console.warn(`[server] STATIC_DIR 不存在: ${STATIC_DIR}`);
    }
  }

  let scheduler: SchedulerHandle = { async stop() {} };
  const activeContexts = new Set<NodeExecutionContext>();
  const backgroundContexts = new Set<NodeExecutionContext>();

  const fetchHandler = async (request: Request): Promise<Response> => {
    const pathname = new URL(request.url).pathname;
    if (staticHandler && !isBackendPath(pathname)) {
      const method = request.method.toUpperCase();
      if (method === 'GET' || method === 'HEAD') {
        return staticHandler(request);
      }
    }
    const normalizedRequest = normalizeClientIp(request);
    const ctx = new NodeExecutionContext();
    activeContexts.add(ctx);
    try {
      const response = await worker.fetch(
        normalizedRequest,
        env,
        ctx as unknown as ExecutionContext,
      );
      return response;
    } finally {
      activeContexts.delete(ctx);
      // 请求结束后继续跟踪 waitUntil 任务，但转入一个全局集合由退出流程等待
      if (ctx.pendingCount > 0) {
        backgroundContexts.add(ctx);
        void ctx
          .drain()
          .catch(() => undefined)
          .finally(() => backgroundContexts.delete(ctx));
      }
    }
  };

  const server = serve(
    { fetch: fetchHandler, port: PORT, hostname: HOSTNAME },
    (info) => {
      console.log(
        `[server] Atlas Node 已启动: http://${info.address}:${info.port} ` +
          `(db=${runtime.databasePath}, media=${runtime.storageDriver}, scheduler=${SCHEDULER_ENABLED ? 'on' : 'off'})`,
      );
    },
  );

  scheduler = startScheduler({
    worker: worker as unknown as import('./scheduler').ScheduledWorker,
    env,
    enabled: SCHEDULER_ENABLED,
  });

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[server] 收到 ${signal}，开始优雅退出`);
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      setTimeout(resolve, 5000);
    });
    await scheduler.stop();
    await Promise.race([
      Promise.all(
        [...activeContexts, ...backgroundContexts].map((ctx) => ctx.drain().catch(() => undefined)),
      ),
      new Promise((resolve) => setTimeout(resolve, 10_000)),
    ]);
    // 直接关闭 SQLite 连接，避免 WAL 文件未合并
    runtime.close();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

await main();
