/**
 * Enhancement module coordinator — zero overhead when features are off.
 */
import { store } from '../core/store.js';
import { onRouteChange } from '../core/bus.js';
import { syncUrlClean, applyCurrentUrlClean } from './url-clean.js';
import { syncCleanCss } from './clean-css.js';
import { syncCommentIp } from './comment-ip.js';
import { syncPlayerUx, onPlayerRouteChange } from './player-ux.js';

let initialized = false;
let bootFeedRefreshed = false;
let feedTimer = null;
let onExternalSync = null;

function isHomePage(loc) {
  const l = loc || (typeof location !== 'undefined' ? location : null);
  return (
    !!l &&
    (l.hostname === 'www.bilibili.com' || !l.hostname) &&
    (l.pathname === '/' || l.pathname === '/index.html')
  );
}

/** Trigger homepage recommendation refresh button once to flip SSR cards to anonymous feed. */
export function refreshHomeFeed(env) {
  const doc = (env && env.doc) || (typeof document !== 'undefined' ? document : null);
  const loc = (env && env.loc) || (typeof location !== 'undefined' ? location : null);
  if (!doc || !isHomePage(loc)) return false;
  const btn = doc.querySelector && doc.querySelector('.roll-btn, .feed-roll-btn button');
  if (!btn || typeof btn.click !== 'function') return false;
  btn.click();
  return true;
}

function scheduleBootFeedRefresh() {
  if (bootFeedRefreshed || feedTimer || !isHomePage() || store.getFeedMode() !== 'anon') return;
  if (refreshHomeFeed()) {
    bootFeedRefreshed = true;
    return;
  }
  let tries = 0;
  feedTimer = setInterval(() => {
    tries++;
    const ok = store.getFeedMode() === 'anon' && isHomePage() && refreshHomeFeed();
    if (ok) bootFeedRefreshed = true;
    if (ok || store.getFeedMode() !== 'anon' || !isHomePage() || tries >= 20) {
      clearInterval(feedTimer);
      feedTimer = null;
    }
  }, 250);
}

/** Push current stored enhancement flags to every feature module. */
export function syncFeatures() {
  syncUrlClean(store.isCleanUrl());
  syncCleanCss({
    cleanVideo: store.isCleanVideo(),
    cleanLive: store.isCleanLive(),
    noMiniPlayer: store.isNoMiniPlayer()
  });
  syncCommentIp(store.isShowIpLocation());
  syncPlayerUx(
    {
      playerLayout: store.getPlayerLayout(),
      autoNext: store.getAutoNext(),
      volumeBalance: store.getVolumeBalance(),
      rememberSpeed: store.isRememberSpeed(),
      playerHotkeys: store.isPlayerHotkeys(),
      skipCharge: store.isSkipCharge()
    },
    onExternalSync ? { onSync: onExternalSync } : undefined
  );
}

/** Handle SPA route transitions reported by the main-world hook. */
export function onFeatureRouteChange() {
  if (store.isCleanUrl()) applyCurrentUrlClean();
  syncCommentIp(store.isShowIpLocation());
  onPlayerRouteChange();
}

/** Initialize enhancement modules once during boot. */
export function initFeatures(onSync) {
  if (typeof onSync === 'function') onExternalSync = onSync;
  if (initialized) return;
  initialized = true;
  syncFeatures();
  scheduleBootFeedRefresh();
  onRouteChange(() => onFeatureRouteChange());
  if (typeof document !== 'undefined' && document.readyState === 'loading') {
    document.addEventListener(
      'DOMContentLoaded',
      () => {
        syncFeatures();
        scheduleBootFeedRefresh();
      },
      { once: true }
    );
  }
}
