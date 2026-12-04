/**
 * 代理页客户端脚本：在目标站文档写入前重写资源地址、location 与 history 行为。
 *
 * 约束：脚本必须保持普通（非严格）模式，依赖 arguments 与形参联动改写 XHR URL；
 * 所有状态收在 IIFE 闭包内，导出时只保留一个临时全局函数，避免与目标站变量冲突。
 */
export const PROXY_CLIENT_SCRIPT = String.raw`
(function () {
  var PROXY_PATH = '/proxy/';
  var LOCATION_TOKEN = '__location__yproxy__';
  var proxy_host = window.location.host;
  var proxy_protocol = window.location.protocol;
  var proxy_host_with_schema = proxy_protocol + '//' + proxy_host + PROXY_PATH;

  function rawOriginalUrl() {
    var href = window.location.href;
    if (href.indexOf(proxy_host_with_schema) === 0) {
      return href.substring(proxy_host_with_schema.length);
    }
    return href;
  }

  Object.defineProperty(window, 'original_website_url_str', { get: rawOriginalUrl, configurable: true });
  Object.defineProperty(window, 'original_website_url', {
    get: function () { return new URL(rawOriginalUrl()); },
    configurable: true
  });
  Object.defineProperty(window, 'original_website_host', {
    get: function () {
      var value = rawOriginalUrl();
      var scheme = value.indexOf('://');
      return (scheme >= 0 ? value.substring(scheme + 3) : value).split('/')[0];
    },
    configurable: true
  });
  Object.defineProperty(window, 'original_website_host_with_schema', {
    get: function () {
      var value = rawOriginalUrl();
      var scheme = value.indexOf('://');
      return (scheme >= 0 ? value.substring(0, scheme + 3) : 'https://') + window.original_website_host + '/';
    },
    configurable: true
  });

  function changeURL(relativePath) {
    if (relativePath == null) return null;
    var value = (relativePath instanceof URL) ? relativePath.href : String(relativePath);
    if (/^(blob|data|about|javascript|mailto|tel|sms|chrome|edge|chrome-extension|moz-extension):/i.test(value)) {
      return value;
    }
    try {
      var prefixes = [
        proxy_host_with_schema,
        proxy_protocol + '//' + proxy_host + '/',
        PROXY_PATH,
        proxy_host + PROXY_PATH,
        proxy_host + '/proxy',
        proxy_host
      ];
      for (var i = 0; i < prefixes.length; i++) {
        var prefix = prefixes[i];
        if (value.indexOf(prefix) === 0) value = value.substring(prefix.length);
        if (value.indexOf('/' + prefix) === 0) value = value.substring(prefix.length + 1);
      }
      var hostForms = [window.original_website_host_with_schema.slice(0, -1), window.original_website_host];
      for (var j = 0; j < hostForms.length; j++) {
        var hostForm = hostForms[j];
        if (value.indexOf('/' + hostForm) === 0) value = value.substring(hostForm.length + 1);
      }
    } catch (e) {}
    try {
      var original = rawOriginalUrl();
      var absolute = new URL(value, original).href;
      absolute = absolute.split(window.location.href).join(original);
      absolute = absolute.split(encodeURI(window.location.href)).join(encodeURI(original));
      absolute = absolute.split(encodeURIComponent(window.location.href)).join(encodeURIComponent(original));
      absolute = absolute.split(proxy_host).join(window.original_website_host);
      absolute = absolute.split(encodeURI(proxy_host)).join(encodeURI(window.original_website_host));
      absolute = absolute.split(encodeURIComponent(proxy_host)).join(encodeURIComponent(window.original_website_host));
      return proxy_host_with_schema + absolute;
    } catch (e) {
      return value;
    }
  }

  function getOriginalUrl(url) {
    if (url == null) return null;
    if (url.indexOf(proxy_host_with_schema) === 0) return url.substring(proxy_host_with_schema.length);
    if (url.indexOf(PROXY_PATH) === 0) return url.substring(PROXY_PATH.length);
    return url;
  }

  // ── 网络请求 ─────────────────────────────────────────────
  function networkInject() {
    var originalOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url) {
      url = changeURL(url);
      return originalOpen.apply(this, arguments);
    };

    var originalFetch = window.fetch;
    window.fetch = function (input, init) {
      var url;
      if (typeof input === 'string') {
        url = input;
      } else if (input instanceof Request) {
        url = input.url;
      } else {
        url = String(input);
      }
      var changed = changeURL(url);
      if (typeof input === 'string') {
        return originalFetch.call(window, changed, init);
      }
      return originalFetch.call(window, new Request(changed, input), init);
    };
  }

  function windowOpenInject() {
    var originalOpen = window.open;
    window.open = function (url, name, specs) {
      return originalOpen.call(window, changeURL(url), name, specs);
    };
  }

  function appendChildInject() {
    var originalAppendChild = Node.prototype.appendChild;
    Node.prototype.appendChild = function (child) {
      try {
        if (child.src) child.src = changeURL(child.src);
        if (child.href) child.href = changeURL(child.href);
      } catch (e) {}
      return originalAppendChild.call(this, child);
    };
  }

  // ── 元素属性 ─────────────────────────────────────────────
  function elementPropertyInject() {
    var originalSetAttribute = HTMLElement.prototype.setAttribute;
    HTMLElement.prototype.setAttribute = function (name, value) {
      if (name === 'src' || name === 'href' || name === 'action') {
        value = changeURL(value);
      }
      return originalSetAttribute.call(this, name, value);
    };

    var originalGetAttribute = HTMLElement.prototype.getAttribute;
    HTMLElement.prototype.getAttribute = function (name) {
      var value = originalGetAttribute.call(this, name);
      if (name === 'src' || name === 'href' || name === 'action') {
        return getOriginalUrl(value);
      }
      return value;
    };

    var propertyList = [
      [HTMLAnchorElement, 'href'],
      [HTMLScriptElement, 'src'],
      [HTMLImageElement, 'src'],
      [HTMLLinkElement, 'href'],
      [HTMLIFrameElement, 'src'],
      [HTMLVideoElement, 'src'],
      [HTMLAudioElement, 'src'],
      [HTMLSourceElement, 'src'],
      [HTMLObjectElement, 'data'],
      [HTMLFormElement, 'action']
    ];
    for (var i = 0; i < propertyList.length; i++) {
      var ctor = propertyList[i][0];
      var property = propertyList[i][1];
      if (!ctor || !ctor.prototype) continue;
      var descriptor = Object.getOwnPropertyDescriptor(ctor.prototype, property);
      if (!descriptor || !descriptor.get || !descriptor.set) continue;
      (function (descriptor) {
        Object.defineProperty(ctor.prototype, property, {
          get: function () {
            return getOriginalUrl(descriptor.get.call(this));
          },
          set: function (value) {
            descriptor.set.call(this, changeURL(value));
          },
          configurable: true
        });
      })(descriptor);
    }
  }

  // ── location / history ───────────────────────────────────
  function ProxyLocation(originalLocation) {
    this.originalLocation = originalLocation;
  }
  ProxyLocation.prototype.reload = function (forcedReload) {
    this.originalLocation.reload(forcedReload);
  };
  ProxyLocation.prototype.replace = function (url) {
    this.originalLocation.replace(changeURL(url));
  };
  ProxyLocation.prototype.assign = function (url) {
    this.originalLocation.assign(changeURL(url));
  };
  ProxyLocation.prototype.toString = function () {
    return this.originalLocation.href;
  };
  Object.defineProperty(ProxyLocation.prototype, 'href', {
    get: function () { return rawOriginalUrl(); },
    set: function (url) { this.originalLocation.href = changeURL(url); }
  });
  Object.defineProperty(ProxyLocation.prototype, 'origin', {
    get: function () { return new URL(rawOriginalUrl()).origin; }
  });

  ['protocol', 'host', 'hostname', 'port', 'pathname', 'search', 'hash'].forEach(function (part) {
    Object.defineProperty(ProxyLocation.prototype, part, {
      get: function () { return new URL(rawOriginalUrl())[part]; },
      set: function (value) {
        var original = new URL(rawOriginalUrl());
        original[part] = value;
        this.originalLocation.href = proxy_host_with_schema + original.href;
      }
    });
  });

  function locationInject() {
    Object.defineProperty(document, 'URL', {
      get: function () { return rawOriginalUrl(); },
      configurable: true
    });

    var tokenDescriptor = {
      get: function () { return new ProxyLocation(window.location); },
      set: function (url) { window.location.href = changeURL(url); },
      configurable: true
    };
    Object.defineProperty(document, LOCATION_TOKEN, tokenDescriptor);
    Object.defineProperty(window, LOCATION_TOKEN, tokenDescriptor);

    // 兜底：部分库会把 location 复制到自定义对象上再改
    Object.defineProperty(Object.prototype, LOCATION_TOKEN, {
      get: function () { return this == null ? undefined : this.location; },
      set: function (value) { if (this != null) this.location = value; },
      configurable: true,
      enumerable: false
    });
  }

  function historyInject() {
    var originalPushState = History.prototype.pushState;
    var originalReplaceState = History.prototype.replaceState;

    function normalizeHistoryUrl(url) {
      if (!url) return url;
      var value = String(url);
      var original = rawOriginalUrl();
      var originalWithSlash = original.charAt(original.length - 1) === '/' ? original : original + '/';
      if (value.indexOf('/' + original) === 0) value = value.substring(original.length + 1);
      if (value.indexOf('/' + originalWithSlash) === 0) value = value.substring(originalWithSlash.length + 1);
      if (value.indexOf(originalWithSlash) === 0) value = value.substring(originalWithSlash.length);
      return changeURL(value);
    }

    History.prototype.pushState = function (state, title, url) {
      if (!url) return originalPushState.apply(this, arguments);
      return originalPushState.call(this, state, title, normalizeHistoryUrl(url));
    };
    History.prototype.replaceState = function (state, title, url) {
      if (!url) return originalReplaceState.apply(this, arguments);
      return originalReplaceState.call(this, state, title, normalizeHistoryUrl(url));
    };
  }

  // ── DOM 地址改写 ─────────────────────────────────────────
  var rawGetAttr = Element.prototype.getAttribute;
  var rawSetAttr = Element.prototype.setAttribute;

  function removeIntegrity(element) {
    if (element && element.hasAttribute && element.hasAttribute('integrity')) {
      element.removeAttribute('integrity');
    }
  }

  function convertAttr(element, name, converter) {
    if (!element.hasAttribute || !element.hasAttribute(name)) return;
    var raw = rawGetAttr.call(element, name);
    var next;
    try {
      next = converter(raw);
    } catch (e) {
      return;
    }
    if (next == null || next === raw) return;
    rawSetAttr.call(element, name, next);
  }

  function convertSrcset(srcset) {
    var isWhitespace = function (ch) { return ch.trim() === ''; };
    var length = srcset.length;
    var result = [];
    var index = 0;
    while (index < length) {
      while (index < length && (isWhitespace(srcset[index]) || srcset[index] === ',')) index++;
      if (index >= length) break;
      var end = index;
      while (end < length && !isWhitespace(srcset[end])) end++;
      var url = srcset.slice(index, end);
      var descriptor = '';
      if (url.charAt(url.length - 1) === ',') {
        url = url.replace(/,+$/, '');
      } else {
        var comma = srcset.indexOf(',', end);
        if (comma === -1) comma = length;
        descriptor = srcset.slice(end, comma).trim();
        end = comma + 1;
      }
      result.push(descriptor ? changeURL(url) + ' ' + descriptor : changeURL(url));
      index = end;
    }
    return result.join(', ');
  }

  function convertStyleAttribute(element) {
    if (!element.hasAttribute || !element.hasAttribute('style')) return;
    var raw = rawGetAttr.call(element, 'style');
    if (!raw || raw.indexOf('url(') === -1) return;
    var next = raw.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, function (match, quote, path) {
      return 'url(' + quote + changeURL(path) + quote + ')';
    });
    if (next !== raw) rawSetAttr.call(element, 'style', next);
  }

  function convertMetaRefresh(element) {
    var httpEquiv = rawGetAttr.call(element, 'http-equiv');
    if (!httpEquiv || httpEquiv.toLowerCase() !== 'refresh') return;
    var content = rawGetAttr.call(element, 'content');
    if (!content) return;
    var next = content.replace(/(url\s*=\s*)(['"]?)([^'"]+)\2/i, function (match, prefix, quote, url) {
      return prefix + quote + changeURL(url.trim()) + quote;
    });
    if (next !== content) rawSetAttr.call(element, 'content', next);
  }

  function covToAbs(element) {
    if (!element || typeof element.hasAttribute !== 'function') return;
    convertAttr(element, 'href', changeURL);
    convertAttr(element, 'src', changeURL);
    var tag = element.tagName;
    if (tag === 'FORM') convertAttr(element, 'action', changeURL);
    if (tag === 'BUTTON' || tag === 'INPUT') convertAttr(element, 'formaction', changeURL);
    if (tag === 'IMG' || tag === 'SOURCE') convertAttr(element, 'srcset', convertSrcset);
    if (tag === 'LINK') convertAttr(element, 'imagesrcset', convertSrcset);
    if (tag === 'VIDEO') convertAttr(element, 'poster', changeURL);
    if (tag === 'OBJECT') convertAttr(element, 'data', changeURL);
    convertStyleAttribute(element);
    if (tag === 'META') convertMetaRefresh(element);
  }

  function processElement(element) {
    removeIntegrity(element);
    covToAbs(element);
  }

  function traverseAndConvert(node, seen) {
    if (!node || node.nodeType !== 1) return;
    if (!seen.has(node)) {
      seen.add(node);
      processElement(node);
    }
    if (!node.querySelectorAll) return;
    var children = node.querySelectorAll('*');
    for (var i = 0; i < children.length; i++) {
      if (!seen.has(children[i])) {
        seen.add(children[i]);
        processElement(children[i]);
      }
    }
  }

  function observePage() {
    var observer = new MutationObserver(function (mutations) {
      var seen = new Set();
      for (var i = 0; i < mutations.length; i++) {
        var mutation = mutations[i];
        if (mutation.type === 'childList') {
          mutation.addedNodes.forEach(function (node) {
            traverseAndConvert(node, seen);
          });
        } else if (mutation.type === 'attributes' && !seen.has(mutation.target)) {
          seen.add(mutation.target);
          processElement(mutation.target);
        }
      }
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['src', 'href', 'action', 'formaction', 'srcset', 'imagesrcset', 'poster', 'data', 'integrity']
    });
  }

  function loopAndConvertToAbs() {
    var elements = document.querySelectorAll('*');
    for (var i = 0; i < elements.length; i++) {
      processElement(elements[i]);
    }
  }

  function covScript() {
    var scripts = document.getElementsByTagName('script');
    for (var i = 0; i < scripts.length; i++) {
      covToAbs(scripts[i]);
    }
    setTimeout(covScript, 3000);
  }

  // ── 文档写入 ─────────────────────────────────────────────
  function replaceContentPaths(content) {
    return content.replace(/https?:\/\/[^\s'"]+/g, function (match) {
      if (match.indexOf('http://www.w3.org/') === 0 || match.indexOf('https://www.w3.org/') === 0) return match;
      if (match.indexOf(proxy_host_with_schema) === 0) return match;
      return proxy_host_with_schema + match;
    });
  }

  function parseAndInsertDoc(htmlString) {
    var parser = new DOMParser();
    var tempDoc = parser.parseFromString(htmlString, 'text/html');
    var elements = tempDoc.querySelectorAll('*');
    for (var i = 0; i < elements.length; i++) {
      var element = elements[i];
      covToAbs(element);
      removeIntegrity(element);
      if (element.tagName === 'SCRIPT' && element.textContent && !element.src) {
        element.textContent = replaceContentPaths(element.textContent);
      }
      if (element.tagName === 'STYLE' && element.textContent) {
        element.textContent = replaceContentPaths(element.textContent);
      }
    }

    var modifiedHtml = tempDoc.documentElement.outerHTML;
    var charset = modifiedHtml.match(/content="text\/html;\s*charset=[^"]*"/);
    if (charset) modifiedHtml = modifiedHtml.replace(charset[0], "content='text/html;charset=utf-8'");

    document.open();
    document.write('<!DOCTYPE html>' + modifiedHtml);
    document.close();

    setTimeout(showProxyNotice, 0);
    setTimeout(function () {
      try { delete window.__atlasApplyProxyDocument__; } catch (e) {}
    }, 0);
  }

  function showProxyNotice() {
    try {
      if (sessionStorage.getItem('atlas_proxy_notice') === '1') return;
      sessionStorage.setItem('atlas_proxy_notice', '1');
      var box = document.createElement('div');
      box.id = '__atlas_proxy_notice__';
      box.setAttribute(
        'style',
        'position:fixed;left:0;top:0;right:0;z-index:2147483647;padding:6px 12px;' +
        'background:#f5c451;color:#3b2a05;font:12px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;' +
        'text-align:center;box-shadow:0 1px 4px rgba(0,0,0,.25);cursor:pointer;'
      );
      box.innerHTML =
        '您正在通过 Atlas 站内代理访问第三方站点，请勿在此输入账号密码。点击关闭本提示。' +
        '代理实现参考 <a href="https://github.com/1234567Yang/cf-proxy-ex" target="_blank" ' +
        'rel="noopener noreferrer" style="color:#6b3f00">cf-proxy-ex</a>。';
      box.addEventListener('click', function () { box.remove(); });
      if (document.body) document.body.appendChild(box);
    } catch (e) {}
  }

  // ── 初始化 ───────────────────────────────────────────────
  networkInject();
  windowOpenInject();
  elementPropertyInject();
  appendChildInject();
  locationInject();
  historyInject();

  window.addEventListener('load', function () {
    loopAndConvertToAbs();
    observePage();
    covScript();
  });

  window.addEventListener('error', function (event) {
    var element = event.target || event.srcElement;
    if (!element || element.tagName !== 'SCRIPT') return;
    if (element.alreadyChanged) return;
    removeIntegrity(element);
    covToAbs(element);
    var newScript = document.createElement('script');
    newScript.src = element.src;
    newScript.async = element.async;
    newScript.defer = element.defer;
    newScript.alreadyChanged = true;
    document.head.appendChild(newScript);
  }, true);

  window.__atlasApplyProxyDocument__ = function (base64) {
    var binary = atob(base64);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    parseAndInsertDoc(new TextDecoder('utf-8').decode(bytes));
  };
})();
`;
