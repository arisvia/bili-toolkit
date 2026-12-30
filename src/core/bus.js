/** 沙箱 ↔ 主世界消息通道（独立复检白名单）。 */
import { NS } from '../config.js';
import { handleRequest, prefetch, summarize } from './proxy.js';
import { log, stats, setCurrentMedia, clearCurrentMediaIfMismatch, extractRouteIdentity } from './log.js';
import { softLogout } from './switcher.js';
import {
  recordMediaStreams,
  resetStreamExportIfMismatch,
  refreshCurrentMediaTitle,
  detectPlayingVideo,
  getKnownPages
} from './stream-export.js';

let channelToken = '';
let titleRefreshTimer = null;
const routeListeners = new Set();

/** 订阅 SPA 路由变化事件（主世界钩子 pushState / popstate 转发）。 */
export function onRouteChange(fn) {
  if (typeof fn === 'function') routeListeners.add(fn);
  return () => routeListeners.delete(fn);
}

export function setToken(t) {
  channelToken = String(t || '');
}

export function getToken() {
  return channelToken;
}

function post(msg) {
  msg.__ns = NS;
  window.postMessage(msg, '*');
}

/** 把当前配置推给钩子 */
export function pushConfig(cfg) {
  post({ type: 'cfg', token: channelToken, cfg });
}

/** 通知主世界钩子就地重载当前播放器（无播放器接口时自动降级刷新页面） */
export function reloadPlayer() {
  if (!hookAlive) {
    try {
      location.reload();
    } catch {}
    return false;
  }
  post({ type: 'reloadPlayer', token: channelToken });
  return true;
}

function respond(id, data) {
  post(Object.assign({ type: 'resp', id, token: channelToken }, data));
}

let hookAlive = false;
let hookSelfCheck = null;
export function isHookAlive() {
  return hookAlive;
}
export function getHookSelfCheck() {
  return hookSelfCheck;
}

export function pingHook() {
  if (!hookAlive) return false;
  post({ type: 'ping', token: channelToken });
  return true;
}

export function startBus(getConfig) {
  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (!d || d.__ns !== NS) return;
    // 只接受同源窗口发来的消息（在沙箱与主世界跨上下文通信中，ev.source 是跨界代理对象，不能用 ev.source !== window）
    if (ev.origin && ev.origin !== location.origin) return;
    if (d.token !== channelToken) return;

    switch (d.type) {
      case 'hello': {
        hookAlive = true;
        if (d.state) hookSelfCheck = d.state;
        post({ type: 'welcome', token: channelToken });
        // 握手时立刻补发一次配置，覆盖「注入早于配置生成」的情况
        pushConfig(getConfig());
        break;
      }
      case 'pong': {
        hookSelfCheck = d.state || hookSelfCheck;
        break;
      }
      case 'logout': {
        const id = d.id;
        if (id === undefined || id === null) return;
        softLogout()
          .then((res) => {
            if (!res.ok) {
              // 无法删除持久 Cookie 时绝不能伪造成功，放行让原生退出流程处理
              respond(id, { passthrough: true });
              return;
            }
            respond(id, {
              status: 200,
              statusText: 'OK',
              headersRaw: 'content-type: application/json; charset=utf-8\r\n',
              body: JSON.stringify({
                code: 0,
                status: true,
                data: { redirectUrl: 'https://www.bilibili.com' },
                message: ''
              })
            });
          })
          .catch((err) => {
            log.warn('软登出失败', err);
            respond(id, { passthrough: true });
          });
        break;
      }
      case 'req': {
        const id = d.id;
        if (id === undefined || id === null) return;
        if (typeof d.url !== 'string' || !d.url) {
          respond(id, { passthrough: true });
          return;
        }
        handleRequest({
          url: d.url,
          method: d.method || 'GET',
          headers: d.headers || {},
          body: d.body || ''
        })
          .then((r) => respond(id, r))
          .catch(() => respond(id, { passthrough: true }));
        break;
      }
      case 'prefetch': {
        if (typeof d.url !== 'string') return;
        prefetch(d.url, d.method || 'GET', d.body || '', d.headers || {});
        break;
      }
      case 'passiveMedia': {
        // 直通态（关闭借用/范围跳过/本号已会员）只读采集流信息，供当前播放展示与流导出使用
        if (!d.body) return;
        const epId = String(d.epId || 'passive');
        recordMediaStreams(epId, d.body, d.url || '');
        const text = typeof d.body === 'string' ? d.body : JSON.stringify(d.body);
        const sum = summarize(text);
        if (sum && (sum.quality || (sum.videoStreams && sum.videoStreams.length) || sum.durl)) {
          setCurrentMedia(epId, sum, false, d.url || '');
        }
        break;
      }
      case 'routeChange': {
        if (titleRefreshTimer) {
          clearTimeout(titleRefreshTimer);
          titleRefreshTimer = null;
        }
        const route = { path: d.path || '', search: d.search || '', cid: '' };
        const { bvid, pageIndex } = extractRouteIdentity(route.path, route.search);
        if (bvid) {
          if (pageIndex > 0) {
            const pages = getKnownPages(bvid);
            const matched = pages.find((p) => Number(p.page) === pageIndex);
            if (matched && matched.cid) route.cid = String(matched.cid);
          } else {
            const playing = detectPlayingVideo();
            if (playing.bvid && playing.bvid.toLowerCase() === bvid.toLowerCase() && playing.cid) {
              route.cid = String(playing.cid);
            }
          }
        }
        clearCurrentMediaIfMismatch(route);
        const resetExport = resetStreamExportIfMismatch(route);
        if (!resetExport && typeof setTimeout === 'function') {
          titleRefreshTimer = setTimeout(() => {
            titleRefreshTimer = null;
            refreshCurrentMediaTitle();
          }, 500);
        }
        for (const fn of routeListeners) {
          try {
            fn(d.path || '', d.search || '');
          } catch {}
        }
        break;
      }
      case 'stats': {
        post({ type: 'stats', token: channelToken, stats });
        break;
      }
      default:
        break;
    }
  });

  log.debug('消息通道已启动');
}
