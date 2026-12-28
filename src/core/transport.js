/** GM_xmlhttpRequest 的 Promise 封装与多策略 Cookie 发送。 */
import { STRATEGIES } from '../config.js';

export function httpRequest(req) {
  const useBrowserCookies = req.cookie === undefined || req.cookie === null || req.cookie === '';
  const s = STRATEGIES[Math.max(0, Number(req.strategyIdx) | 0)] || STRATEGIES[0];

  const opts = {
    method: (req.method || 'GET').toUpperCase(),
    url: req.url,
    timeout: req.timeout || 15000,
    headers: Object.assign({}, req.headers || {})
  };

  if (req.anonymous !== undefined) {
    opts.anonymous = !!req.anonymous;
  }

  if (!useBrowserCookies) {
    if (req.anonymous === undefined) opts.anonymous = s.anonymous;
    if (s.useOption) opts.cookie = req.cookie;
    if (s.useHeader) opts.headers.Cookie = req.cookie;
  }

  if ((req.method || 'GET').toUpperCase() !== 'GET' && req.body) opts.data = req.body;

  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => {
      if (settled) return;
      settled = true;
      resolve(v);
    };

    opts.onload = (res) => {
      done({
        ok: res.status >= 200 && res.status < 300,
        status: res.status,
        statusText: res.statusText || '',
        text: res.responseText || '',
        headersRaw: res.responseHeaders || ''
      });
    };
    opts.onerror = (res) =>
      done({
        ok: false,
        status: (res && res.status) || 0,
        statusText: '',
        text: '',
        headersRaw: '',
        error: 'network'
      });
    opts.ontimeout = () =>
      done({ ok: false, status: 0, statusText: '', text: '', headersRaw: '', error: 'timeout' });
    opts.onabort = () =>
      done({ ok: false, status: 0, statusText: '', text: '', headersRaw: '', error: 'aborted' });

    try {
      GM_xmlhttpRequest(opts);
    } catch (e) {
      done({
        ok: false,
        status: 0,
        statusText: '',
        text: '',
        headersRaw: '',
        error: 'throw:' + (e && e.message)
      });
    }
  });
}

/** 解析 B 站 JSON 接口响应；非 JSON 或结构异常时返回 null */
export function parseJsonSafe(text) {
  try {
    const o = JSON.parse(text);
    return o && typeof o === 'object' ? o : null;
  } catch {
    return null;
  }
}
