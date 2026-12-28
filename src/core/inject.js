/**
 * 把钩子源码注入主世界。
 *
 * 用法上有一个关键点：**配置要内联进注入的源码**，而不是等注入完再 postMessage。
 * 内联之后，钩子一执行就知道该做什么，不存在「配置还没到，第一个请求已经发出去」的窗口。
 */
import { NS, CFG_PLACEHOLDER, HOSTS, DEFAULTS } from '../config.js';
import { ENDPOINTS, LOCAL_PATCH_PATHS } from './endpoints.js';
import { store } from './store.js';
import { hasCookie } from './session.js';

export function buildHookConfig(token) {
  const enabled = store.isEnabled();
  const hasB = hasCookie();
  const patchUi = store.isPatchUi();
  return {
    ns: NS,
    token,
    hosts: HOSTS,
    sandboxEntries: ENDPOINTS.map((ep) => ({ host: ep.host, path: ep.path, method: ep.method })),
    localEntries: LOCAL_PATCH_PATHS.map((p) => ({ host: p.host, path: p.path })),
    timeoutMs: DEFAULTS.timeoutMs,
    hidePlayinfo: enabled,
    canBorrow: enabled && hasB,
    patchVip: enabled && patchUi && hasB,
    borrowScope: store.getBorrowScope(),
    patchUi,
    prefetch: store.isPrefetch(),
    softLogout: store.isSoftLogout(),
    region: store.getRegion(),
    feedMode: store.getFeedMode()
  };
}

/** 当前配置（用于 postMessage 推送时的增量更新） */
export function liveConfig() {
  const enabled = store.isEnabled();
  const hasB = hasCookie();
  const patchUi = store.isPatchUi();
  return {
    hidePlayinfo: enabled,
    canBorrow: enabled && hasB,
    patchVip: enabled && patchUi && hasB,
    borrowScope: store.getBorrowScope(),
    patchUi,
    prefetch: store.isPrefetch(),
    softLogout: store.isSoftLogout(),
    region: store.getRegion(),
    feedMode: store.getFeedMode()
  };
}

function getTrustedScript(source) {
  if (
    typeof window !== 'undefined' &&
    window.trustedTypes &&
    typeof window.trustedTypes.createPolicy === 'function'
  ) {
    try {
      const policy = window.trustedTypes.createPolicy('bili-toolkit#hook', {
        createScript: (s) => s
      });
      return policy.createScript(source);
    } catch (e) {
      // policy 名称已被占用时尝试直接返回原字符串或使用 default policy
    }
  }
  return source;
}

function injectNow(source, done) {
  const el = document.createElement('script');
  const trusted = getTrustedScript(source);
  try {
    el.textContent = trusted;
  } catch (e) {
    el.text = trusted;
  }
  el.setAttribute('data-bili-vip', '1');
  const parent = document.head || document.documentElement || document.body;
  if (!parent) return false;
  parent.appendChild(el);
  // 异步移除脚本节点，确保内联脚本在所有浏览器执行环境中均能完整执行
  try {
    setTimeout(() => {
      try {
        el.remove();
      } catch (e) {}
    }, 0);
  } catch (e) {}
  if (done) done(true);
  return true;
}

/**
 * 等待 documentElement 出现后立刻注入。
 * document-start 阶段它通常已经存在；万一没有，用 0ms 轮询兜底（比原版的 10ms 更快）。
 */
export function injectHook(hookSource, token, done) {
  const cfgJson = JSON.stringify(buildHookConfig(token));
  const source = hookSource.replace(CFG_PLACEHOLDER, () => cfgJson);
  if (injectNow(source, done)) return;

  const started = Date.now();
  const timer = setInterval(() => {
    if (document.documentElement) {
      clearInterval(timer);
      injectNow(source, done);
    } else if (Date.now() - started > 3000) {
      clearInterval(timer);
      if (done) done(false);
    }
  }, 0);
}
