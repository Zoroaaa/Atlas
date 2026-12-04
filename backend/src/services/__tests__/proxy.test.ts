import { describe, expect, it } from 'vitest';
import {
  bytesToBase64,
  extractProxyTarget,
  isPrivateProxyHost,
  parseProxyTargetUrl,
  rewriteSetCookie,
} from '../proxy';
import { isProxyHostAllowed } from '../proxy-allowed-hosts';
import { PROXY_CLIENT_SCRIPT } from '../proxy-client-script';

const BASE = 'https://atlas.wort.uk';

describe('extractProxyTarget', () => {
  it('提取目标地址并保留查询参数', () => {
    const url = new URL(`${BASE}/proxy/https://www.javbus.com/abc?x=1&y=2`);
    expect(extractProxyTarget(url)).toBe('https://www.javbus.com/abc?x=1&y=2');
  });

  it('修复被折叠成单斜杠的协议', () => {
    const url = new URL(`${BASE}/proxy/https:/www.javbus.com/abc`);
    expect(extractProxyTarget(url)).toBe('https://www.javbus.com/abc');
  });

  it('允许省略协议，按 https 处理', () => {
    const url = new URL(`${BASE}/proxy/www.javbus.com/abc`);
    expect(extractProxyTarget(url)).toBe('https://www.javbus.com/abc');
  });

  it('空路径与非代理路径返回 null', () => {
    expect(extractProxyTarget(new URL(`${BASE}/proxy`))).toBeNull();
    expect(extractProxyTarget(new URL(`${BASE}/proxy/`))).toBeNull();
    expect(extractProxyTarget(new URL(`${BASE}/api/proxy`))).toBeNull();
  });
});

describe('parseProxyTargetUrl', () => {
  it('接受带完整域名的 http/https 地址', () => {
    expect(parseProxyTargetUrl('https://www.javdb.com/v/abc')?.hostname).toBe('www.javdb.com');
    expect(parseProxyTargetUrl('http://mikanani.me/')?.protocol).toBe('http:');
  });

  it('拒绝非 http(s)、带账号信息、无域名与 IP 直连', () => {
    expect(parseProxyTargetUrl('ftp://example.com/a')).toBeNull();
    expect(parseProxyTargetUrl('https://user:pass@example.com/')).toBeNull();
    expect(parseProxyTargetUrl('https://localhost/')).toBeNull();
    expect(parseProxyTargetUrl('https://127.0.0.1/')).toBeNull();
    expect(parseProxyTargetUrl('https://[::1]/')).toBeNull();
  });
});

describe('isPrivateProxyHost', () => {
  it('拦截回环、内网与保留地址', () => {
    expect(isPrivateProxyHost('localhost')).toBe(true);
    expect(isPrivateProxyHost('foo.localhost')).toBe(true);
    expect(isPrivateProxyHost('router.local')).toBe(true);
    expect(isPrivateProxyHost('10.1.2.3')).toBe(true);
    expect(isPrivateProxyHost('192.168.1.1')).toBe(true);
    expect(isPrivateProxyHost('172.20.0.1')).toBe(true);
    expect(isPrivateProxyHost('169.254.0.1')).toBe(true);
  });

  it('放行公网域名', () => {
    expect(isPrivateProxyHost('www.javbus.com')).toBe(false);
    expect(isPrivateProxyHost('8.8.8.8')).toBe(false);
  });
});

describe('isProxyHostAllowed', () => {
  const allowed = new Set(['javbus.com', 'mikanani.me']);

  it('父域覆盖子域，www 已归一化', () => {
    expect(isProxyHostAllowed('www.javbus.com', allowed)).toBe(true);
    expect(isProxyHostAllowed('img.javbus.com', allowed)).toBe(true);
    expect(isProxyHostAllowed('javbus.com', allowed)).toBe(true);
  });

  it('拒绝相似域名与路径拼接攻击', () => {
    expect(isProxyHostAllowed('eviljavbus.com', allowed)).toBe(false);
    expect(isProxyHostAllowed('javbus.com.evil.com', allowed)).toBe(false);
  });
});

describe('rewriteSetCookie', () => {
  const target = new URL('https://www.javbus.com/abc/def');

  it('收敛 Domain、重写 Path 并补回 Secure', () => {
    const rewritten = rewriteSetCookie(
      'sid=abc; Path=/abc; Domain=.javbus.com; Secure; HttpOnly; SameSite=Lax',
      target,
      true
    );
    expect(rewritten).toBe('sid=abc; HttpOnly; SameSite=Lax; Path=/proxy/https://www.javbus.com/abc; Secure');
  });

  it('本地 http 调试时不写 Secure，浏览器才会接收', () => {
    const rewritten = rewriteSetCookie('sid=abc; Path=/; Secure', target, false);
    expect(rewritten).toBe('sid=abc; Path=/proxy/https://www.javbus.com/');
    expect(rewritten.includes('Secure')).toBe(false);
  });
});

describe('PROXY_CLIENT_SCRIPT', () => {
  it('注入脚本可被 JS 引擎解析（不做执行）', () => {
    expect(() => new Function(PROXY_CLIENT_SCRIPT)).not.toThrow();
  });
});

describe('bytesToBase64', () => {
  it('按 UTF-8 编码输出 base64', () => {
    expect(bytesToBase64(new TextEncoder().encode('hello'))).toBe('aGVsbG8=');
    expect(new TextDecoder().decode(Uint8Array.from(atob(bytesToBase64(new TextEncoder().encode('中文'))), (ch) => ch.charCodeAt(0)))).toBe('中文');
  });
});
