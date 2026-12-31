/** 入口：令牌 → 消息通道 → 主世界钩子 → 增强模块 → UI。 */
import hookSource from './injected/hook.js';
import { setToken, startBus, pushConfig } from './core/bus.js';
import { injectHook, liveConfig } from './core/inject.js';
import { store, SYNC_KEYS, FEATURE_SYNC_KEYS } from './core/store.js';
import { initFeatures, syncFeatures } from './features/index.js';
import { resetCache } from './core/proxy.js';
import { setDebug, log, printBanner } from './core/log.js';
import { TEXT } from './core/text.js';
import { mountPanel, refreshPanel } from './ui/panel.js';
import { registerMenus } from './ui/menu.js';
import { cookieProblem, ensureMixinKey, hasCookie, isBorrowSameAsBrowser } from './core/session.js';
import { activeAccount, pool, resolveBorrow } from './core/accounts.js';
import {
  restorePlaybackProgress,
  invalidateBrowserWho,
  autoReprobe,
  syncActiveFromCookie,
  syncBrowserSessionToPool
} from './core/switcher.js';
function randomToken() {
  const buf = new Uint32Array(4);
  try {
    if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(buf);
  } catch (e) {}
  let hex = '';
  for (const v of buf) {
    hex += (v || Math.floor(Math.random() * 0xffffffff) + 1).toString(16).padStart(8, '0');
  }
  return hex;
}

function isBangumiPlayPage() {
  try {
    return (
      typeof location !== 'undefined' &&
      typeof location.pathname === 'string' &&
      location.pathname.startsWith('/bangumi/play/')
    );
  } catch (e) {
    return false;
  }
}

function pageMatchesBorrowScope(scope) {
  try {
    if (typeof location === 'undefined') return true;
    const host = location.hostname || '';
    const path = location.pathname || '';
    if ((!host || host === 'www.bilibili.com') && (path === '/' || path === '/index.html')) return false;
    if (!scope || scope === 'all') return true;
    if (host === 'live.bilibili.com') return false;
    const bangumi = path.startsWith('/bangumi/play/');
    if (scope === 'ogv') return bangumi;
    if (scope === 'video') return !bangumi;
    return true;
  } catch (e) {
    return true;
  }
}

function autoReloadOnce() {
  // 同一个页面路径只自动刷新一次，避免 GM 存储一直读不到时进入刷新循环。
  try {
    const key = 'bili-vip:auto-reload:' + location.pathname + location.search;
    if (sessionStorage.getItem(key)) return true;
    sessionStorage.setItem(key, '1');
    return false;
  } catch (e) {
    return true;
  }
}

function boot() {
  printBanner();
  setDebug(store.isDebug());
  const token = randomToken();
  setToken(token);

  // 读一次池子并按浏览器当前 DedeUserID 同步 activeId，确保钩子内联配置与首屏取流对齐
  pool();
  syncActiveFromCookie();

  startBus(() => liveConfig());
  injectHook(hookSource, token, (ok) => {
    if (!ok) log.warn(TEXT.startup.hookFailed);
    else pushConfig(liveConfig());
    refreshPanel();
  });
  try {
    initFeatures(() => refreshPanel());
  } catch (e) {}

  const initialConfigReady = store.isEnabled() && hasCookie();
  if (initialConfigReady) {
    try {
      sessionStorage.removeItem('bili-vip:auto-reload:' + location.pathname + location.search);
    } catch (e) {}
  }

  const warmMixin = () => {
    ensureMixinKey().then((k) => {
      if (!k) log.warn(TEXT.startup.noMixinKey);
      else refreshPanel();
    });
  };
  const healAccounts = () => {
    try {
      autoReprobe()
        .then(() => refreshPanel())
        .catch(() => {});
    } catch (e) {
      /* 自愈失败不影响播放 */
    }
  };
  if (initialConfigReady) {
    // 池子迁移或读取后同步补推一次，确保钩子与最新存储一致
    pushConfig(liveConfig());
    warmMixin();
    healAccounts();
    setTimeout(() => {
      syncBrowserSessionToPool()
        .then((r) => {
          if (r && r.synced) refreshPanel();
        })
        .catch(() => {});
    }, 2500);
  } else if (store.isEnabled()) {
    // 部分脚本管理器在 document-start 首次读取 GM 存储时缓存尚未就绪，
    // hasCookie() 可能短暂为 false。静默轮询最多 15 秒（60 × 250ms），
    // 仅在账号就绪时补推配置并预热密钥。
    let tries = 0;
    const configTimer = setInterval(() => {
      tries++;
      if (!store.isEnabled()) {
        clearInterval(configTimer);
        return;
      }
      if (hasCookie()) {
        clearInterval(configTimer);
        pushConfig(liveConfig());
        // 仅在番剧页且文档启动前 3 秒内因 GM 存储延迟就绪时兜底刷新一次，
        // 避免用户在首页/视频页或面板内手动添加首个账号时页面被意外刷新。
        if (!initialConfigReady && tries <= 12 && isBangumiPlayPage() && !autoReloadOnce()) {
          log.info(TEXT.startup.autoReload);
          setTimeout(() => {
            try {
              location.reload();
            } catch (e) {}
          }, 300);
        }
        warmMixin();
        healAccounts();
        refreshPanel();
      } else if (tries >= 60) {
        clearInterval(configTimer);
      }
    }, 250);
  }

  // document-start 时可能拿不到挂载点。绝不能让异常冒出来打断 boot() 后半段 ——
  // 菜单注册、跨标签页同步、进度恢复都要照常生效。
  if (!mountPanel()) {
    // 轮询必须封顶：body 万一永远不出现，无上限轮询会退化成永久忙等
    const mountStarted = Date.now();
    const mountTimer = setInterval(() => {
      if (mountPanel() || Date.now() - mountStarted > 10000) clearInterval(mountTimer);
    }, 50);
    // 兜底：DOMContentLoaded 时若还没挂上，再试一次
    document.addEventListener('DOMContentLoaded', () => {
      clearInterval(mountTimer);
      mountPanel();
    });
  }
  registerMenus();
  restorePlaybackProgress();
  store.onChange(SYNC_KEYS, (key, _oldVal, _newVal, remote) => {
    if (!remote) return;
    if (FEATURE_SYNC_KEYS.includes(key)) {
      if (key === 'b.feedMode') pushConfig(liveConfig());
      syncFeatures();
      refreshPanel();
      return;
    }
    resetCache();
    if (key === 'b.accounts') invalidateBrowserWho();
    pushConfig(liveConfig());
    refreshPanel();
  });
  // 没有可用账号时给一次性提示，避免用户对着「画质没变」发呆
  if (store.isEnabled() && !hasCookie()) {
    setTimeout(() => {
      if (store.isEnabled() && !hasCookie()) log.warn(TEXT.startup.poolEmpty);
    }, 1500);
  } else if (store.isEnabled()) {
    const problem = cookieProblem();
    if (problem) setTimeout(() => log.warn(TEXT.startup.cookieProblem + problem), 1500);
    else {
      // 借用源与当前身份不一致时主动说明，否则用户会以为会员失效了
      const b = resolveBorrow();
      const active = activeAccount();
      const borrowedFromOther =
        !!b.account && (!active || b.account.id !== active.id) && !isBorrowSameAsBrowser();
      if (b.mode === 'auto' && borrowedFromOther && pageMatchesBorrowScope(store.getBorrowScope())) {
        setTimeout(
          () =>
            log.info(TEXT.startup.autoBorrow, b.account.uname || b.account.mid, TEXT.startup.autoBorrowTail),
          1500
        );
      }
    }
  }
}

// @run-at document-start：立刻启动，抢在播放器发出首个播放请求之前
boot();
