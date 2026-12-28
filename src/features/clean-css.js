/**
 * Pure CSS cleanup for video pages, mini-player suppression, and live rooms (incl. /blanc/ iframes).
 */
import { NS } from '../config.js';

const STYLE_VIDEO = NS + '-clean-video';
const STYLE_LIVE = NS + '-clean-live';
const STYLE_MINI = NS + '-no-mini';
const SITE_CLEAN_HOSTS = new Set([
  'www.bilibili.com',
  't.bilibili.com',
  'search.bilibili.com',
  'space.bilibili.com'
]);

const VIDEO_CSS = [
  '.adblock-tips,.bili-adblock-tips,.game-download-notify-entry-wrap,.download-client-trigger,.bili-header .download-entry,',
  ':is(.feed-card,.bili-feed-card,.bili-video-card,.video-list-item):has(.bili-video-card__info--ad,.bili-video-card__info--creative-ad,.bili-video-card__info--ad-img),',
  '.floor-single-card,.eva-banner,',
  '.bpx-player-cmd-dm-wrap,.bpx-player-popup-area,.bpx-player-link,.bpx-player-score,.bpx-player-vote,.bpx-player-reserve,.bpx-player-qoeFeedback,',
  '#slide_ad,.slide-ad-exp,.ad-report,.video-card-ad-small,.ad-floor-exp,.strip-ad,',
  '.video-page-special-card-small,.video-page-game-card-small,.video-resource-card.activity-m-v1,.pop-live-small-mode,.live-pop-box,.bili-mini-mask,',
  '.bili-dyn-ads,.bili-dyn-banner,.bili-dyn-content__orig__additional:has(.bili-dyn-card-goods),.bili-dyn-card-goods,',
  '.search-all-list .activity-banner,.banner-card',
  '{display:none!important}'
].join('');

const MINI_CSS = [
  '.bpx-player-container[data-screen="mini"]{position:relative!important;width:100%!important;height:100%!important;inset:auto!important;transform:none!important;box-shadow:none!important;z-index:auto!important}',
  '.bpx-player-container[data-screen="mini"] .bpx-player-mini-warp,.bpx-player-mini-warp{display:none!important}'
].join('');

const LIVE_CSS = [
  '.adblock-tips,.bili-adblock-tips,',
  '#gift-control-vm,.gift-control-section,#gift-screen-animation-vm,#player-effect-vm,#player-animation-vm,',
  '#player-like-so-hot-vm,#chat-gift-bubble-vm,#pay-note-panel-vm,#penury-gift-msg,#lottery-gift-toast,',
  '#welcome-area-bottom-vm,#activity-welcome-area-vm,#guard-popup,#super-chat-guide,.brush-prompt,',
  '.gift-effects,.entry-effect,.web-player-module-area-mask,#pk-vm,#awesome-pk-vm,#universal-pk-vm,',
  '#anchor-team-pk-vm,#pk-guard-vm,#shop-popover-vm,#__MF__liveroom-activity-pendant,',
  '#__MF__live-app-play-together,#LiveRoomHotrankEntries,.activity-gather-entry,.activity-banner,',
  '#rank-list-vm,#sections-vm,#sidebar-vm,#link-footer-vm,#live-charge-vm,#biliMainFooter,',
  '.web-player-icon-roomStatus,.web-player-icon-feedback,.live-haruna-ctnr,#player-together-wrap-vm',
  '{display:none!important}',
  '#aside-area-vm .chat-history-panel{top:0!important}'
].join('');

let liveObserver = null;
let liveObservedDoc = null;

function setStyle(doc, id, cssText, on) {
  if (!doc) return;
  const cur = typeof doc.getElementById === 'function' ? doc.getElementById(id) : null;
  if (!on) {
    if (cur && typeof cur.remove === 'function') cur.remove();
    return;
  }
  if (cur) return;
  const host = doc.head || doc.documentElement;
  if (!host || typeof doc.createElement !== 'function') return;
  const st = doc.createElement('style');
  st.id = id;
  st.textContent = cssText;
  host.appendChild(st);
}

function getLiveIframeDocs(doc) {
  const out = [];
  if (!doc || typeof doc.getElementsByTagName !== 'function') return out;
  const frames = doc.getElementsByTagName('iframe') || [];
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (!f) continue;
    try {
      const cd = f.contentDocument;
      if (!cd) continue;
      const host = (cd.location && cd.location.hostname) || '';
      if (host && host !== 'live.bilibili.com') continue;
      out.push({ frame: f, doc: cd });
    } catch {}
  }
  return out;
}

function applyLiveFrames(doc, on) {
  const items = getLiveIframeDocs(doc);
  for (let i = 0; i < items.length; i++) {
    const { frame, doc: cd } = items[i];
    setStyle(cd, STYLE_LIVE, LIVE_CSS, on);
    if (on && !frame.__biliVipCleanBound && typeof frame.addEventListener === 'function') {
      frame.__biliVipCleanBound = true;
      frame.addEventListener('load', () => {
        if (!liveObserver) return;
        try {
          if (frame.contentDocument) setStyle(frame.contentDocument, STYLE_LIVE, LIVE_CSS, true);
        } catch {}
      });
    }
  }
}

function stopLiveObserver() {
  if (liveObserver) {
    try {
      liveObserver.disconnect();
    } catch {}
    liveObserver = null;
  }
  liveObservedDoc = null;
}

function startLiveObserver(doc) {
  if (liveObserver && liveObservedDoc === doc) return;
  stopLiveObserver();
  if (!doc || !doc.documentElement || typeof MutationObserver === 'undefined') return;
  liveObservedDoc = doc;
  liveObserver = new MutationObserver(() => applyLiveFrames(doc, true));
  try {
    liveObserver.observe(doc.documentElement, { childList: true, subtree: true });
  } catch {
    stopLiveObserver();
  }
}

/** Sync pure-CSS cleanup rules for the current route; removing styles and observers when off. */
export function syncCleanCss({ cleanVideo = false, cleanLive = false, noMiniPlayer = false } = {}, env) {
  const doc = (env && env.doc) || (typeof document !== 'undefined' ? document : null);
  const host =
    (env && env.host !== undefined ? env.host : typeof location !== 'undefined' ? location.hostname : '') ||
    '';
  if (!doc) return;

  const isWww = host === 'www.bilibili.com';
  const isSiteClean = SITE_CLEAN_HOSTS.has(host);
  const isLive = host === 'live.bilibili.com';

  setStyle(doc, STYLE_VIDEO, VIDEO_CSS, !!(cleanVideo && isSiteClean));
  setStyle(doc, STYLE_MINI, MINI_CSS, !!(noMiniPlayer && isWww));

  if (cleanLive && isLive) {
    setStyle(doc, STYLE_LIVE, LIVE_CSS, true);
    applyLiveFrames(doc, true);
    startLiveObserver(doc);
  } else {
    stopLiveObserver();
    setStyle(doc, STYLE_LIVE, LIVE_CSS, false);
    if (isLive) applyLiveFrames(doc, false);
  }
}
