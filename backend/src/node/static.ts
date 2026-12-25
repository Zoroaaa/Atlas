/**
 * 可选的 Node 静态资源托管：设置 STATIC_DIR 后由 Node 直接提供 frontend/dist。
 *
 * 约束：仅处理非 /api、非 /proxy 的 GET/HEAD；带扩展名的不存在文件返回 404，
 * 其余路径回退 index.html，保持与 Workers 静态资源单页应用回退一致。
 */
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.mp4': 'video/mp4',
};

function contentTypeOf(filePath: string): string {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

function cacheControlOf(relPath: string): string {
  if (relPath.startsWith('assets/')) return 'public, max-age=31536000, immutable';
  if (relPath === 'sw.js' || relPath.endsWith('.html')) return 'no-cache';
  return 'public, max-age=3600';
}

async function serveFile(filePath: string, relPath: string, method: string): Promise<Response | null> {
  let info;
  try {
    info = await stat(filePath);
  } catch {
    return null;
  }
  if (!info.isFile()) return null;
  const headers = new Headers({
    'Content-Type': contentTypeOf(filePath),
    'Content-Length': String(info.size),
    'Cache-Control': cacheControlOf(relPath),
  });
  if (method === 'HEAD') {
    return new Response(null, { status: 200, headers });
  }
  const body = await readFile(filePath);
  return new Response(body, { status: 200, headers });
}

export type StaticHandler = (request: Request) => Promise<Response>;

export function createStaticHandler(staticDir: string): StaticHandler {
  const root = path.resolve(staticDir);

  return async (request: Request): Promise<Response> => {
    const method = request.method.toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405 });
    }
    const url = new URL(request.url);
    let decoded: string;
    try {
      decoded = decodeURIComponent(url.pathname);
    } catch {
      return new Response('Bad Request', { status: 400 });
    }
    if (decoded.includes('\0')) return new Response('Bad Request', { status: 400 });
    const normalized = path.posix.normalize(decoded);
    if (normalized === '..' || normalized.startsWith('../')) {
      return new Response('Not Found', { status: 404 });
    }
    const relPath = normalized.replace(/^\/+/, '');
    const candidate = path.resolve(root, relPath || 'index.html');
    if (candidate !== root && !candidate.startsWith(root + path.sep)) {
      return new Response('Not Found', { status: 404 });
    }

    if (relPath) {
      const file = await serveFile(candidate, relPath, method);
      if (file) return file;
      // 带扩展名的资源缺失直接 404；无扩展名的前端路由回退 SPA 入口
      const lastSegment = relPath.split('/').pop() || '';
      if (lastSegment.includes('.')) {
        return new Response('Not Found', { status: 404 });
      }
    }

    const index = await serveFile(path.join(root, 'index.html'), 'index.html', method);
    if (index) return index;
    return new Response('Static index.html not found', { status: 503 });
  };
}
