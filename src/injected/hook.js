/**
 * 主世界钩子入口 —— 经 esbuild 独立打包压缩后以字符串形式内联注入页面（document-start）。
 *
 * 与沙箱共享 src/shared/vip.js 与 src/shared/region.js，不再手写双份副本；
 * 网络响应模拟、nanoPlayer 接管与首屏预热分别拆至 emulate.js / nano.js / prefetch.js。
 */
import { patchVipFlags } from '../shared/vip.js';
import { patchRegion, patchSsRegionState } from '../shared/region.js';
import { makeResponse, emulateXhr, serializeHeaders, serializeBody } from './emulate.js';
import { createNanoController } from './nano.js';
import { createPrefetcher } from './prefetch.js';

(function () {
  'use strict';

  const CFG = __BILI_VIP_CFG__;

  if (window.__BILI_VIP_HOOKED__) return;
  window.__BILI_VIP_HOOKED__ = true;

  const NS = CFG.ns;
  const HOSTS = CFG.hosts;
  const SANDBOX_ENTRIES = CFG.sandboxEntries; // [{host, path, method}]
  const LOCAL_ENTRIES = CFG.localEntries; // [{host, path}]
  const TIMEOUT = CFG.timeoutMs || 15000;

  let token = CFG.token || '';
  let hidePlayinfo = !!CFG.hidePlayinfo;
  let canBorrow = CFG.canBorrow === undefined ? hidePlayinfo : !!CFG.canBorrow;
  let patchVip =
    CFG.patchVip === undefined
      ? canBorrow && (CFG.patchUi === undefined ? true : !!CFG.patchUi)
      : !!CFG.patchVip;
  let borrowScope = CFG.borrowScope || 'all';
  let patchUi = !!CFG.patchUi;
  let doPrefetch = !!CFG.prefetch;
  let softLogout = CFG.softLogout !== false;
  let region = CFG.region || 'off';
  let feedMode = CFG.feedMode || 'off';

  let sandboxAlive = true;
  const pending = Object.create(null);
  let seq = 1;

  let intercepted = 0;
  let playinfoHooked = false;
  let prefetcher = null;
  let passthroughBeforeBorrow = false;
  let videoDelayedReloaded = false;

  function isBangumiPath() {
    try {
      return (
        typeof location !== 'undefined' &&
        typeof location.pathname === 'string' &&
        location.pathname.indexOf('/bangumi/play/') === 0
      );
    } catch (e) {
      return false;
    }
  }

  function isLiveHost() {
    try {
      return typeof location !== 'undefined' && location.hostname === 'live.bilibili.com';
    } catch (e) {
      return false;
    }
  }

  function isHomePath() {
    try {
      if (typeof location === 'undefined') return false;
      const host = location.hostname || '';
      const path = location.pathname || '';
      if (host && host !== 'www.bilibili.com') return false;
      return path === '/' || path === '/index.html';
    } catch (e) {
      return false;
    }
  }

  function matchesPageScope() {
    if (isHomePath()) return false;
    if (!borrowScope || borrowScope === 'all') return true;
    if (isLiveHost()) return false;
    const bangumi = isBangumiPath();
    if (borrowScope === 'ogv') return bangumi;
    if (borrowScope === 'video') return !bangumi;
    return true;
  }

  function effHidePlayinfo() {
    return hidePlayinfo && matchesPageScope();
  }

  function effCanBorrow() {
    return canBorrow && matchesPageScope();
  }

  function effPatchVip() {
    return patchVip && matchesPageScope();
  }

  function getState() {
    return {
      token,
      hidePlayinfo: effHidePlayinfo(),
      canBorrow: effCanBorrow(),
      patchVip: effPatchVip(),
      borrowScope,
      patchUi,
      doPrefetch,
      softLogout,
      region
    };
  }

  /* ---------------- URL 匹配 ---------------- */

  function toAbsolute(u, baseHref) {
    if (!u) return '';
    try {
      return new URL(String(u), baseHref || location.href).href;
    } catch (e) {
      return '';
    }
  }

  function hit(u, entries, method) {
    let parsed;
    try {
      parsed = new URL(u);
    } catch (e) {
      return false;
    }
    if (parsed.protocol !== 'https:') return false;
    if (HOSTS.indexOf(parsed.hostname) === -1) return false;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (parsed.hostname === e.host && parsed.pathname === e.path) {
        if (!method || !e.method || e.method === method) return true;
      }
    }
    return false;
  }

  function isSandboxTarget(u, method) {
    return hit(u, SANDBOX_ENTRIES, method);
  }

  function isLocalTarget(u) {
    return hit(u, LOCAL_ENTRIES, null);
  }

  function isFeedRcmdTarget(u) {
    try {
      const p = new URL(u);
      return (
        p.protocol === 'https:' &&
        p.hostname === 'api.bilibili.com' &&
        (p.pathname === '/x/web-interface/wbi/index/top/feed/rcmd' ||
          p.pathname === '/x/web-interface/index/top/feed/rcmd')
      );
    } catch (e) {
      return false;
    }
  }

  function isLogoutTarget(u, method) {
    let parsed;
    try {
      parsed = new URL(u);
    } catch (e) {
      return false;
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    if (parsed.hostname !== 'passport.bilibili.com') return false;
    if (parsed.pathname !== '/login/exit/v2') return false;
    if (method && String(method).toUpperCase() !== 'POST') return false;
    return true;
  }

  /* ---------------- 与沙箱通信 ---------------- */

  function post(msg) {
    msg.__ns = NS;
    window.postMessage(msg, '*');
  }

  function callSandbox(payload, timeoutMs) {
    return new Promise((resolve) => {
      if (!sandboxAlive) {
        resolve({ passthrough: true, error: 'sandbox-dead' });
        return;
      }
      const id = seq++;
      const timer = setTimeout(() => {
        if (pending[id]) {
          delete pending[id];
          resolve({ passthrough: true, error: 'timeout' });
        }
      }, timeoutMs || TIMEOUT);
      pending[id] = (res) => {
        clearTimeout(timer);
        resolve(res);
      };
      payload.type = payload.type || 'req';
      payload.id = id;
      payload.token = token;
      intercepted++;
      post(payload);
    });
  }

  const nanoCtrl = createNanoController(getState);

  function selfState() {
    let hidden = false;
    const curHide = effHidePlayinfo();
    try {
      hidden = curHide && typeof window.__playinfo__ === 'undefined';
    } catch (e) {}
    return {
      intercepted: intercepted,
      playinfoHooked: playinfoHooked,
      playinfoHidden: playinfoHooked && hidden,
      hidePlayinfo: curHide,
      canBorrow: effCanBorrow(),
      softLogout: softLogout,
      sandboxAlive: sandboxAlive
    };
  }

  function tryReloadVideoPlayer() {
    let tries = 0;
    const run = () => {
      try {
        const p = window.player;
        if (p && typeof p.reload === 'function') {
          p.reload();
          return true;
        }
        if (p && typeof p.reloadMedia === 'function') {
          p.reloadMedia();
          return true;
        }
      } catch (e) {
        return true;
      }
      return false;
    };
    if (run()) return;
    const timer = setInterval(() => {
      tries++;
      if (!effCanBorrow() || run() || tries >= 10) clearInterval(timer);
    }, 200);
  }

  function applyCfg(cfg) {
    if (!cfg) return;
    const prevCanBorrow = effCanBorrow();
    if (typeof cfg.hidePlayinfo === 'boolean') hidePlayinfo = cfg.hidePlayinfo;
    if (typeof cfg.canBorrow === 'boolean') canBorrow = cfg.canBorrow;
    if (typeof cfg.patchVip === 'boolean') patchVip = cfg.patchVip;
    if (typeof cfg.borrowScope === 'string') borrowScope = cfg.borrowScope;
    if (typeof cfg.patchUi === 'boolean') patchUi = cfg.patchUi;
    if (typeof cfg.prefetch === 'boolean') doPrefetch = cfg.prefetch;
    if (typeof cfg.softLogout === 'boolean') softLogout = cfg.softLogout;
    if (typeof cfg.region === 'string') region = cfg.region;
    if (typeof cfg.feedMode === 'string') feedMode = cfg.feedMode;
    const nextCanBorrow = effCanBorrow();
    updateSsHooks();
    patchSsUser();
    nanoCtrl.onConfigChange();
    if (!prevCanBorrow && nextCanBorrow) {
      if (prefetcher) prefetcher.tryPrefetch();
      if (passthroughBeforeBorrow && !videoDelayedReloaded && !isBangumiPath()) {
        videoDelayedReloaded = true;
        passthroughBeforeBorrow = false;
        tryReloadVideoPlayer();
      }
    }
  }

  window.addEventListener('message', (ev) => {
    if (ev.origin && ev.origin !== location.origin) return;
    const d = ev.data;
    if (!d || d.__ns !== NS) return;
    sandboxAlive = true;
    if (d.token !== token) return;
    if (d.type === 'resp' && d.id !== undefined) {
      const fn = pending[d.id];
      if (fn) {
        delete pending[d.id];
        fn(d);
      }
    } else if (d.type === 'welcome' || d.type === 'cfg') {
      applyCfg(d.cfg);
    } else if (d.type === 'ping') {
      post({ type: 'pong', token: token, state: selfState() });
    } else if (d.type === 'reloadPlayer') {
      try {
        const p = window.player;
        if (p && typeof p.reload === 'function') {
          p.reload();
        } else if (p && typeof p.reloadMedia === 'function') {
          p.reloadMedia();
        } else {
          location.reload();
        }
      } catch (e) {
        try {
          location.reload();
        } catch (e2) {}
      }
    }
  });

  function reportPassiveMedia(url, body, epId) {
    try {
      if (!body) return;
      post({ type: 'passiveMedia', token: token, url: url || '', body: body, epId: epId || 'passive' });
    } catch (e) {}
  }

  /* ---------------- SSR 处理 ---------------- */

  let playinfoValue;
  try {
    playinfoValue = window.__playinfo__;
  } catch (e) {}
  try {
    Object.defineProperty(window, '__playinfo__', {
      configurable: true,
      enumerable: true,
      get() {
        return effHidePlayinfo() ? undefined : playinfoValue;
      },
      set(v) {
        playinfoValue = v;
        if (!effHidePlayinfo() && v && typeof v === 'object') {
          reportPassiveMedia(location.href, v, 'ssr-playinfo');
        }
      }
    });
    playinfoHooked = true;
    if (!effHidePlayinfo() && playinfoValue && typeof playinfoValue === 'object') {
      reportPassiveMedia(location.href, playinfoValue, 'ssr-playinfo');
    }
  } catch (e) {}

  let hydrateValue;
  try {
    hydrateValue = window.__PLAYURL_HYDRATE_DATA__;
  } catch (e) {}
  try {
    Object.defineProperty(window, '__PLAYURL_HYDRATE_DATA__', {
      configurable: true,
      enumerable: true,
      get() {
        return effPatchVip() && hydrateValue ? patchVipFlags(hydrateValue) : hydrateValue;
      },
      set(v) {
        hydrateValue = effPatchVip() && v ? patchVipFlags(v) : v;
        if (!effHidePlayinfo() && v && typeof v === 'object') {
          reportPassiveMedia(location.href, v, 'ssr-hydrate');
        }
      }
    });
    if (!effHidePlayinfo() && hydrateValue && typeof hydrateValue === 'object') {
      reportPassiveMedia(location.href, hydrateValue, 'ssr-hydrate');
    }
  } catch (e) {}

  function patchInitialStateObj(s) {
    if (!s || typeof s !== 'object') return s;
    try {
      if (effPatchVip() && s.user && typeof s.user === 'object') {
        if (typeof s.user.vipStatus === 'number' && s.user.vipStatus !== 1) s.user.vipStatus = 1;
        if (typeof s.user.vipType === 'number' && s.user.vipType !== 2) s.user.vipType = 2;
        const v = s.user.vip;
        if (v && typeof v === 'object') {
          if (typeof v.status === 'number' && v.status !== 1) v.status = 1;
          if (typeof v.type === 'number' && v.type !== 2) v.type = 2;
        }
      }
      if (region !== 'off') patchSsRegionState(s, region);
    } catch (e) {}
    return s;
  }

  let initialStateValue;
  try {
    initialStateValue = window.__INITIAL_STATE__;
  } catch (e) {}
  if (initialStateValue && typeof initialStateValue === 'object') {
    patchInitialStateObj(initialStateValue);
  }
  try {
    Object.defineProperty(window, '__INITIAL_STATE__', {
      configurable: true,
      enumerable: true,
      get() {
        return patchInitialStateObj(initialStateValue);
      },
      set(v) {
        initialStateValue = patchInitialStateObj(v);
        if (prefetcher && v && typeof v === 'object') prefetcher.tryPrefetch();
      }
    });
  } catch (e) {}

  nanoCtrl.install();

  function patchSsUser() {
    try {
      const s = window.__INITIAL_STATE__;
      if (s) patchInitialStateObj(s);
    } catch (e) {}
  }

  let ssTimer = null;
  let ssStopTimer = null;
  function updateSsHooks() {
    if (effPatchVip() || region !== 'off') {
      if (!ssTimer) ssTimer = setInterval(patchSsUser, 200);
      if (ssStopTimer) clearTimeout(ssStopTimer);
      ssStopTimer = setTimeout(() => {
        ssStopTimer = null;
        if (ssTimer) {
          clearInterval(ssTimer);
          ssTimer = null;
        }
      }, 30000);
    } else {
      if (ssStopTimer) {
        clearTimeout(ssStopTimer);
        ssStopTimer = null;
      }
      if (ssTimer) {
        clearInterval(ssTimer);
        ssTimer = null;
      }
    }
  }
  updateSsHooks();

  /* ---------------- 本地响应伪装 ---------------- */

  function serializeRespHeaders(headers) {
    if (!headers || typeof headers.forEach !== 'function') return '';
    const lines = [];
    headers.forEach((v, k) => {
      const lk = String(k).toLowerCase();
      if (lk === 'content-encoding' || lk === 'content-length' || lk === 'transfer-encoding') return;
      lines.push(k + ': ' + v);
    });
    return lines.join('\r\n');
  }

  function patchLocal(text) {
    const doVip = effPatchVip();
    if (!doVip && region === 'off') return text;
    try {
      const o = JSON.parse(text);
      if (o && typeof o === 'object') {
        if (doVip) patchVipFlags(o);
        if (region !== 'off') patchRegion(o, region);
        return JSON.stringify(o);
      }
    } catch (e) {}
    return text;
  }

  /* ---------------- 网络拦截（XHR 与 fetch） ---------------- */

  function createNetWrappers(targetWin, isTop) {
    const XhrCtor = targetWin.XMLHttpRequest;
    const origFetch = targetWin.fetch;
    const origOpen = XhrCtor.prototype.open;
    const origSend = XhrCtor.prototype.send;
    const origSetHeader = XhrCtor.prototype.setRequestHeader;
    const respWin = isTop ? null : targetWin;
    const baseHref = () => {
      if (isTop) return location.href;
      try {
        return targetWin.location.href || location.href;
      } catch (e) {
        return location.href;
      }
    };
    const skipPage = () => isTop && isHomePath();

    function open(method, url) {
      this.__biliVip = {
        method: String(method || 'GET').toUpperCase(),
        url: toAbsolute(typeof url === 'string' ? url : (url && url.href) || '', baseHref()),
        headers: {},
        handled: false
      };
      return origOpen.apply(this, arguments);
    }

    function setRequestHeader(k, v) {
      if (this.__biliVip) this.__biliVip.headers[String(k)] = String(v);
      return origSetHeader.call(this, k, v);
    }

    function send(body) {
      const st = this.__biliVip;
      if (!st || st.handled) return origSend.apply(this, arguments);

      if (softLogout && isLogoutTarget(st.url, st.method)) {
        st.handled = true;
        const self0 = this;
        callSandbox({ type: 'logout', method: st.method, url: st.url }).then((res) => {
          if (res && !res.passthrough && res.body !== undefined) emulateXhr(self0, res, st.url, respWin);
          else origSend.call(self0, body);
        });
        return;
      }

      if (isTop && isHomePath() && feedMode === 'anon' && isFeedRcmdTarget(st.url)) {
        try {
          this.withCredentials = false;
        } catch (e) {}
        return origSend.apply(this, arguments);
      }

      if (!skipPage() && isSandboxTarget(st.url, st.method)) {
        st.handled = true;
        const self = this;
        callSandbox({
          method: st.method,
          url: st.url,
          headers: st.headers,
          body: body ? serializeBody({ body }, null) : ''
        }).then((res) => {
          if (res && !res.passthrough && res.body !== undefined) {
            emulateXhr(self, res, st.url, respWin);
            return;
          }
          if (isTop && !effCanBorrow()) passthroughBeforeBorrow = true;
          if (typeof self.addEventListener === 'function') {
            self.addEventListener('load', () => {
              try {
                if (self.status >= 200 && self.status < 300) {
                  const text =
                    !self.responseType || self.responseType === 'text'
                      ? self.responseText
                      : self.responseType === 'json' && self.response
                        ? self.response
                        : '';
                  if (text) reportPassiveMedia(st.url, text, 'passthrough');
                }
              } catch (e) {}
            });
          }
          origSend.call(self, body);
        });
        return;
      }

      if (!skipPage() && (effPatchVip() || region !== 'off') && isLocalTarget(st.url)) {
        st.handled = true;
        const self2 = this;
        const reqInit = { method: st.method, headers: st.headers, credentials: 'include' };
        if (body && st.method !== 'GET' && st.method !== 'HEAD') reqInit.body = body;
        origFetch
          .call(targetWin, st.url, reqInit)
          .then((resp) => {
            if (!resp || !resp.ok) throw new Error('bad response');
            const headersRaw = serializeRespHeaders(resp.headers);
            return resp
              .clone()
              .text()
              .then((text) => ({
                status: resp.status || 200,
                statusText: resp.statusText || 'OK',
                headersRaw,
                text
              }));
          })
          .then(({ status, statusText, headersRaw, text }) => {
            emulateXhr(self2, { status, statusText, body: patchLocal(text), headersRaw }, st.url, respWin);
          })
          .catch(() => origSend.call(self2, body));
        return;
      }

      return origSend.apply(this, arguments);
    }

    function fetchWrap(input, init) {
      const self = this;
      const args = arguments;
      const method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
      const url = toAbsolute(
        typeof input === 'string' ? input : (input && (input.url || input.href)) || '',
        baseHref()
      );

      if (softLogout && isLogoutTarget(url, method)) {
        return callSandbox({ type: 'logout', method, url }).then((res) =>
          res && !res.passthrough && res.body !== undefined
            ? makeResponse(res, url, respWin)
            : origFetch.apply(self, args)
        );
      }

      if (isTop && isHomePath() && feedMode === 'anon' && isFeedRcmdTarget(url)) {
        const omitInit = Object.assign({}, init || {}, { credentials: 'omit' });
        if (
          typeof input !== 'string' &&
          typeof targetWin.Request === 'function' &&
          input instanceof targetWin.Request
        ) {
          return origFetch.call(self, new targetWin.Request(input, omitInit));
        }
        return origFetch.call(self, input, omitInit);
      }

      if (!skipPage() && isSandboxTarget(url, method)) {
        return callSandbox({
          method,
          url,
          headers: serializeHeaders((init && init.headers) || (input && input.headers)),
          body: serializeBody(init, input)
        }).then((res) => {
          if (res && !res.passthrough && res.body !== undefined) return makeResponse(res, url, respWin);
          if (isTop && !effCanBorrow()) passthroughBeforeBorrow = true;
          return origFetch.apply(self, args).then((resp) => {
            try {
              if (resp && resp.ok && typeof resp.clone === 'function') {
                resp
                  .clone()
                  .text()
                  .then((t) => reportPassiveMedia(url, t, 'passthrough'))
                  .catch(() => {});
              }
            } catch (e) {}
            return resp;
          });
        });
      }

      if (!skipPage() && (effPatchVip() || region !== 'off') && isLocalTarget(url)) {
        return origFetch.apply(self, args).then((resp) => {
          if (!resp || !resp.ok) return resp;
          const headersRaw = serializeRespHeaders(resp.headers);
          return resp
            .clone()
            .text()
            .then((t) =>
              makeResponse(
                { body: patchLocal(t), status: resp.status, statusText: resp.statusText, headersRaw },
                url,
                respWin
              )
            )
            .catch(() => resp);
        });
      }

      return origFetch.apply(self, args);
    }

    return { open, setRequestHeader, send, fetch: fetchWrap };
  }

  const mainNet = createNetWrappers(window, true);
  XMLHttpRequest.prototype.open = mainNet.open;
  XMLHttpRequest.prototype.setRequestHeader = mainNet.setRequestHeader;
  XMLHttpRequest.prototype.send = mainNet.send;
  window.fetch = mainNet.fetch;

  /* ---------------- 直播 /blanc/ 同源 iframe 接管 ---------------- */

  function hookLiveFrameWindow(cw) {
    try {
      if (!cw || cw === window || cw.__biliVipLiveHooked) return false;
      const loc = cw.location;
      if (!loc || loc.hostname !== 'live.bilibili.com' || String(loc.pathname || '').indexOf('/blanc/') !== 0)
        return false;
      if (!cw.XMLHttpRequest || !cw.XMLHttpRequest.prototype || typeof cw.fetch !== 'function') return false;
      cw.__biliVipLiveHooked = true;
      const fNet = createNetWrappers(cw, false);
      cw.XMLHttpRequest.prototype.open = fNet.open;
      cw.XMLHttpRequest.prototype.setRequestHeader = fNet.setRequestHeader;
      cw.XMLHttpRequest.prototype.send = fNet.send;
      cw.fetch = fNet.fetch;
      return true;
    } catch (e) {
      return false;
    }
  }

  function startLiveFrameBridge() {
    let frameTimer = null;
    const scanFrames = () => {
      let hookedAny = false;
      try {
        const frames = document.getElementsByTagName('iframe');
        for (let i = 0; i < frames.length; i++) {
          const f = frames[i];
          if (!f) continue;
          if (!f.__biliVipLoadBound && typeof f.addEventListener === 'function') {
            f.__biliVipLoadBound = true;
            f.addEventListener('load', () => {
              try {
                hookLiveFrameWindow(f.contentWindow);
              } catch (e) {}
            });
          }
          if (hookLiveFrameWindow(f.contentWindow)) hookedAny = true;
        }
      } catch (e) {}
      if (hookedAny && frameTimer) {
        clearInterval(frameTimer);
        frameTimer = null;
      }
      return hookedAny;
    };

    const attachObserver = () => {
      try {
        if (typeof MutationObserver !== 'undefined' && document.documentElement) {
          const mo = new MutationObserver(scanFrames);
          mo.observe(document.documentElement, { childList: true, subtree: true });
        }
      } catch (e) {}
    };

    if (!scanFrames()) {
      let tries = 0;
      frameTimer = setInterval(() => {
        tries++;
        if (scanFrames() || tries >= 600) {
          if (frameTimer) {
            clearInterval(frameTimer);
            frameTimer = null;
          }
        }
      }, 25);
    }
    if (typeof document !== 'undefined' && document.documentElement) {
      attachObserver();
    } else if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('DOMContentLoaded', () => {
        scanFrames();
        attachObserver();
      });
    }
  }

  if (isLiveHost()) startLiveFrameBridge();

  /* ---------------- 预热与握手 ---------------- */

  prefetcher = createPrefetcher(getState, post, () => {
    passthroughBeforeBorrow = false;
    videoDelayedReloaded = false;
    updateSsHooks();
    patchSsUser();
    nanoCtrl.onConfigChange();
  });
  post({ type: 'hello', token: token, state: selfState() });
  prefetcher.start();
})();
