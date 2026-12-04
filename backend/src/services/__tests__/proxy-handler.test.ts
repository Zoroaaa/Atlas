import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '@/types';
import { handleProxyRequest } from '../proxy';
import { resetProxyHostCache } from '../proxy-allowed-hosts';
import { PROXY_COOKIE_NAME, signProxyToken } from '../proxy-auth';

const JWT_SECRET = 'test-proxy-secret';
const TARGET = 'https://www.javbus.com/abc';

/** 按 SQL 形状返回结果的最小 D1 桩：覆盖会话校验、白名单读取与限流写入。 */
function createFakeDb(options: { sessionAlive: boolean }) {
  return {
    prepare(sql: string) {
      const normalized = sql.replace(/\s+/g, ' ').trim();
      const statement = {
        all: async () => {
          if (normalized.includes('FROM search_sources')) {
            return {
              results: [
                { homepage_url: 'https://www.javbus.com', url_template: 'https://www.javbus.com/{keyword}' },
              ],
            };
          }
          return { results: [] };
        },
        first: async () => {
          if (normalized.includes('FROM user_sessions')) {
            return options.sessionAlive ? { id: 'session-1' } : null;
          }
          return null;
        },
        run: async () => ({ meta: { changes: 1 }, success: true }),
        bind: () => statement,
      };
      return statement;
    },
  } as unknown as D1Database;
}

const env = (sessionAlive = true) =>
  ({ DB: createFakeDb({ sessionAlive }), JWT_SECRET } as unknown as Env);

async function proxyRequest(host = 'www.javbus.com') {
  const token = await signProxyToken('user-1', 'session-1', JWT_SECRET);
  return new Request(`https://atlas.example/proxy/https://${host}/abc`, {
    headers: {
      Accept: 'text/html,application/xhtml+xml',
      Cookie: `${PROXY_COOKIE_NAME}=${token}; site_cookie=keep-me`,
      Authorization: 'Bearer should-not-be-forwarded',
    },
  });
}

describe('handleProxyRequest', () => {
  beforeEach(() => {
    resetProxyHostCache();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('无代理 Cookie 时返回 401 登录页，不发起上游请求', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const response = await handleProxyRequest(
      new Request('https://atlas.example/proxy/https://www.javbus.com/abc'),
      env()
    );

    expect(response.status).toBe(401);
    expect(await response.text()).toContain('请先登录 Atlas');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('会话失效时清 Cookie 并拒绝访问', async () => {
    const response = await handleProxyRequest(await proxyRequest(), env(false));
    expect(response.status).toBe(401);
    expect(response.headers.get('Set-Cookie')).toContain(`${PROXY_COOKIE_NAME}=;`);
  });

  it('HTML 响应注入引导脚本，并改写 Cookie 路径与安全头', async () => {
    const fetchMock = vi.fn(async (request: Request) => {
      // 校验转发请求：目标地址正确、Atlas 凭证已被剥离
      expect(request.url).toBe(TARGET);
      expect(request.headers.get('Authorization')).toBeNull();
      expect(request.headers.get('Cookie')).toBe('site_cookie=keep-me');
      return new Response(
        '<!DOCTYPE html><html><head><title>demo</title></head><body><a href="/next">next</a><script>window.location="/go";</script></body></html>',
        {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': "default-src 'none'",
            'Set-Cookie': 'sid=abc; Path=/abc; Domain=.javbus.com; Secure; HttpOnly',
            'X-Frame-Options': 'DENY',
          },
        }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const response = await handleProxyRequest(await proxyRequest(), env());
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
    expect(response.headers.get('X-Robots-Tag')).toContain('noindex');
    expect(response.headers.get('Content-Security-Policy')).toBeNull();
    expect(response.headers.get('X-Frame-Options')).toBeNull();
    expect(response.headers.get('Set-Cookie')).toBe(
      'sid=abc; HttpOnly; Path=/proxy/https://www.javbus.com/abc; Secure'
    );

    const html = await response.text();
    expect(html).toContain('window.__atlasApplyProxyDocument__(');
    // 原始 HTML 被 base64 内嵌；location 已在服务端替换为代理别名
    const payload = /window\.__atlasApplyProxyDocument__\("([^"]+)"\)/.exec(html)?.[1];
    expect(payload).toBeTruthy();
    const decoded = new TextDecoder().decode(
      Uint8Array.from(atob(payload as string), (ch) => ch.charCodeAt(0))
    );
    expect(decoded).toContain('window.__location__yproxy__="/go"');
  });

  it('非白名单域名直接拒绝，不发起上游请求', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const response = await handleProxyRequest(await proxyRequest('evil.example.com'), env());
    expect(response.status).toBe(403);
    expect(await response.text()).toContain('不在可代理范围');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('跳转到白名单内域名时改写成代理地址', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(null, {
          status: 302,
          headers: {
            Location: 'https://www.javbus.com/login?next=%2Fabc',
            'Set-Cookie': 'sid=abc; Path=/',
          },
        })
      )
    );

    const response = await handleProxyRequest(await proxyRequest(), env());
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(
      'https://atlas.example/proxy/https://www.javbus.com/login?next=%2Fabc'
    );
    expect(response.headers.get('Set-Cookie')).toContain('Path=/proxy/https://www.javbus.com/');
  });
});
