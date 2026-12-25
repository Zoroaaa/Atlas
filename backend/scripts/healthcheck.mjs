/**
 * 容器健康检查：探测本机 /api/health，超时或非 2xx 返回非 0。
 */
const port = process.env.PORT || '8787';
const url = `http://127.0.0.1:${port}/api/health`;

try {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  const res = await fetch(url, { signal: controller.signal });
  clearTimeout(timer);
  if (!res.ok) {
    console.error(`healthcheck failed: HTTP ${res.status}`);
    process.exit(1);
  }
  const body = await res.json().catch(() => null);
  if (!body || body.success !== true) {
    console.error('healthcheck failed: unexpected body');
    process.exit(1);
  }
} catch (err) {
  console.error(`healthcheck error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
