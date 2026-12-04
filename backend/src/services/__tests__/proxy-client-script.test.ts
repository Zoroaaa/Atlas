// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { PROXY_CLIENT_SCRIPT } from '../proxy-client-script';

/**
 * 后端 tsconfig 不加载 DOM lib，这里通过 globalThis 的窄类型访问 jsdom 环境，
 * 避免为单个测试引入全局 DOM 类型。
 */
interface TestElement {
  getAttribute: (name: string) => string | null;
}

interface TestWindow {
  location: { origin: string };
  history: { replaceState: (state: null, title: string, url: string) => void };
  __atlasApplyProxyDocument__?: (payload: string) => void;
}

const testGlobal = globalThis as unknown as {
  window: TestWindow;
  document: { getElementById: (id: string) => TestElement | null };
  Element: { prototype: { getAttribute: (this: TestElement, name: string) => string | null } };
};

/** btoa 只接受 latin1；测试 HTML 均为 ASCII，直接编码即可。 */
function encodePayload(html: string): string {
  return btoa(html);
}

describe('代理客户端脚本', () => {
  it('写入目标 HTML 并把相对/绝对地址改写到 /proxy 前缀', async () => {
    const { window, document, Element } = testGlobal;
    window.history.replaceState(null, '', '/proxy/https://www.javbus.com/abc');
    new Function(PROXY_CLIENT_SCRIPT)();

    expect(typeof window.__atlasApplyProxyDocument__).toBe('function');

    window.__atlasApplyProxyDocument__!(
      encodePayload(
        '<!DOCTYPE html><html><head><title>demo</title></head><body>' +
          '<a id="link" href="/next">next</a>' +
          '<img id="cover" src="https://cdn.example.com/a.png">' +
          '</body></html>'
      )
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    const origin = window.location.origin;
    const link = document.getElementById('link')!;
    const cover = document.getElementById('cover')!;
    // 真实属性必须走代理；页面脚本通过被 hook 的 getAttribute 应看到原始地址
    const rawGetAttribute = Element.prototype.getAttribute;
    expect(rawGetAttribute.call(link, 'href')).toBe(`${origin}/proxy/https://www.javbus.com/next`);
    expect(rawGetAttribute.call(cover, 'src')).toBe(`${origin}/proxy/https://cdn.example.com/a.png`);
    expect(link.getAttribute('href')).toBe('https://www.javbus.com/next');
    expect(cover.getAttribute('src')).toBe('https://cdn.example.com/a.png');
  });
});
