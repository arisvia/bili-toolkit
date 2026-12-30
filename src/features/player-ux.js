/**
 * Lightweight player enhancements: layout, auto-next, speed memory/presets, hotkeys, screenshot, skip charge outro.
 */
import { NS } from '../config.js';
import { store } from '../core/store.js';
import { TEXT } from '../core/text.js';
import { getPageVideoTitle, sanitizeFilename } from '../core/stream-export.js';
import { downloadBlob } from './media-assets.js';

const HUD_ID = NS + '-hud';
const EXT_RATES = [4, 3, 2.5];
const FRAME_STEP = 1 / 30;
const AUTO_NEXT_SWITCH_SEL =
  '.next-play .switch-button.on, .next-play .switch-btn.on, .auto-play .switch-btn.on, .continuous-btn .switch-btn.on';
const isVodPath = (p) => p.startsWith('/video/') || p.startsWith('/bangumi/play/') || p.startsWith('/list/');
const isEditable = (n) =>
  !!n && (/^(INPUT|TEXTAREA|SELECT)$/.test(String(n.tagName || '').toUpperCase()) || !!n.isContentEditable);
const routeKey = (loc) => (loc.pathname || '') + (loc.search || '');

export function clampSpeed(rate) {
  const n = Number(rate);
  return Number.isFinite(n) ? Math.min(4, Math.max(0.25, Math.round(n * 100) / 100)) : 1;
}

export const stepSpeed = (cur, delta) => clampSpeed((Number(cur) || 1) + (Number(delta) || 0));

export function stepFrame(video, dir) {
  if (!video) return false;
  if (video.pause && !video.paused) video.pause();
  const dur = Number.isFinite(video.duration) ? video.duration : Infinity;
  video.currentTime = Math.max(
    0,
    Math.min(dur, (Number(video.currentTime) || 0) + (dir < 0 ? -FRAME_STEP : FRAME_STEP))
  );
  return true;
}

export function findActiveVideo(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc) return null;
  const pick = (d) => {
    const list = (d && d.querySelectorAll && d.querySelectorAll('video')) || [];
    let fb = null;
    for (const v of list) {
      if (v && v.videoWidth > 0 && v.videoHeight > 0) return v;
      if (!fb && v) fb = v;
    }
    return fb;
  };
  const top = pick(doc);
  if (top || !doc.getElementsByTagName) return top;
  for (const f of doc.getElementsByTagName('iframe') || []) {
    try {
      const cd = f && f.contentDocument;
      if (cd && (!cd.location || cd.location.hostname === 'live.bilibili.com')) {
        const inner = pick(cd);
        if (inner) return inner;
      }
    } catch {}
  }
  return null;
}

export function captureVideoFrame(video, title) {
  return new Promise((resolve) => {
    if (!video || !video.videoWidth || !video.videoHeight)
      return resolve({ ok: false, reason: 'unavailable' });
    try {
      const c = document.createElement('canvas');
      c.width = video.videoWidth;
      c.height = video.videoHeight;
      const ctx = c.getContext('2d');
      if (!ctx) return resolve({ ok: false, reason: 'failed' });
      ctx.drawImage(video, 0, 0, c.width, c.height);
      c.toBlob((blob) => {
        if (!blob) return resolve({ ok: false, reason: 'failed' });
        downloadBlob(
          blob,
          `${sanitizeFilename(title || 'bilibili')}_${Math.floor(Number(video.currentTime) || 0)}s.png`
        );
        try {
          if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
            navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]).catch(() => {});
          }
        } catch {}
        resolve({ ok: true, width: c.width, height: c.height });
      }, 'image/png');
    } catch {
      resolve({ ok: false, reason: 'failed' });
    }
  });
}

let hudTimer = null;
function showHud(video, text) {
  try {
    const doc = (video && video.ownerDocument) || document;
    const parent =
      (video && video.closest && video.closest('.bpx-player-video-wrap')) ||
      (video && video.parentElement) ||
      doc.body;
    if (!parent) return;
    let node = doc.getElementById(HUD_ID);
    if (!node) {
      node = doc.createElement('div');
      node.id = HUD_ID;
      node.style.cssText =
        'position:absolute;top:16px;left:50%;transform:translateX(-50%);z-index:2147483640;padding:5px 12px;' +
        'border-radius:99px;background:rgba(20,22,26,.78);color:#fff;font:600 12px/1.2 system-ui,sans-serif;' +
        'pointer-events:none;transition:opacity .18s;backdrop-filter:blur(8px)';
    }
    if (node.parentElement !== parent) parent.appendChild(node);
    node.textContent = text;
    node.style.opacity = '1';
    if (hudTimer) clearTimeout(hudTimer);
    hudTimer = setTimeout(() => (node.style.opacity = '0'), 1200);
  } catch {}
}

const speedMeta = new WeakMap();
const chargeMeta = new WeakMap();
const autoNextMeta = new WeakMap();
let state = {
  playerLayout: 'off',
  autoNext: 'default',
  rememberSpeed: false,
  playerHotkeys: false,
  skipCharge: false
};
let appliedLayoutRoute = '';
let lastRoute = '';
let layoutTimer = null;
let attachTimer = null;
let hotkeyDoc = null;
let hotkeyHandler = null;

function syncSpeedUi(doc, rate) {
  try {
    const lbl = doc.querySelector && doc.querySelector('.bpx-player-ctrl-playbackrate-result');
    if (lbl) lbl.textContent = rate === 1 ? '倍速' : `${rate}x`;
    const menu = doc.querySelector && doc.querySelector('.bpx-player-ctrl-playbackrate-menu');
    if (menu) {
      for (const it of menu.querySelectorAll('.bpx-player-ctrl-playbackrate-menu-item') || []) {
        it.classList &&
          it.classList.toggle('bpx-state-active', Number(it.getAttribute('data-value')) === rate);
      }
    }
  } catch {}
}

function setSpeed(video, rate, doc) {
  const next = clampSpeed(rate);
  video.playbackRate = next;
  if (state.rememberSpeed) store.setSavedSpeed(next);
  const meta = speedMeta.get(video);
  if (meta) meta.initUntil = 0;
  syncSpeedUi(doc || video.ownerDocument || document, next);
  return next;
}

function ensureExtRates(doc) {
  const menu = doc.querySelector && doc.querySelector('.bpx-player-ctrl-playbackrate-menu');
  if (!menu || menu.querySelector('[data-bili-ext-rate]')) return;
  for (let i = EXT_RATES.length - 1; i >= 0; i--) {
    const val = EXT_RATES[i];
    const li = doc.createElement('li');
    li.className = 'bpx-player-ctrl-playbackrate-menu-item';
    li.setAttribute('data-value', String(val));
    li.setAttribute('data-bili-ext-rate', '1');
    li.textContent = val.toFixed(1) + 'x';
    li.addEventListener('click', (e) => {
      e.stopPropagation();
      const v = findActiveVideo(doc);
      if (v) showHud(v, TEXT.enhance.hud.speed(setSpeed(v, val, doc)));
    });
    menu.prepend ? menu.prepend(li) : menu.insertBefore(li, menu.firstChild || null);
  }
}

/** Persist auto-next preference into Bilibili's localStorage keys (no-op for 'default'). */
export function applyAutoNextStorage(mode, storage) {
  if (mode !== 'list' && mode !== 'off') return false;
  let st = storage;
  if (st === undefined) {
    try {
      st = typeof localStorage !== 'undefined' ? localStorage : null;
    } catch {
      st = null;
    }
  }
  if (!st || typeof st.getItem !== 'function' || typeof st.setItem !== 'function') return false;
  let applied = false;
  try {
    if (st.getItem('recommend_auto_play') !== 'close') st.setItem('recommend_auto_play', 'close');
    applied = true;
  } catch {}
  try {
    const raw = st.getItem('bpx_player_profile');
    let profile = {};
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) profile = parsed;
    }
    const media =
      profile.media && typeof profile.media === 'object' && !Array.isArray(profile.media)
        ? profile.media
        : {};
    const targetHandoff = mode === 'off' ? 2 : 0;
    if (media.handoff !== targetHandoff) {
      media.handoff = targetHandoff;
      profile.media = media;
      st.setItem('bpx_player_profile', JSON.stringify(profile));
    }
    applied = true;
  } catch {}
  return applied;
}

/** Sync sidebar switch and player handoff radio DOM (no-op for 'default'). */
export function applyAutoNextDom(mode, doc = typeof document !== 'undefined' ? document : null) {
  if (mode !== 'list' && mode !== 'off') return false;
  if (!doc || typeof doc.querySelector !== 'function') return false;
  const sw = doc.querySelector(AUTO_NEXT_SWITCH_SEL);
  if (sw && typeof sw.click === 'function') sw.click();
  const targetVal = mode === 'off' ? '2' : '0';
  const input = doc.querySelector(
    `.bpx-player-ctrl-setting-handoff-content input.bui-radio-input[value="${targetVal}"]`
  );
  if (!input) return false;
  if (!input.checked) {
    const label = input.closest && input.closest('.bui-radio-item');
    if (typeof input.click === 'function') input.click();
    else if (label && typeof label.click === 'function') label.click();
  }
  return true;
}

function bindVideo(video, doc, loc) {
  const path = loc.pathname || '';
  if (state.rememberSpeed && isVodPath(path)) {
    let m = speedMeta.get(video);
    if (!m) speedMeta.set(video, (m = { restored: false, initUntil: 0, bound: false }));
    const restore = () => {
      if (!state.rememberSpeed) return;
      const saved = clampSpeed(store.getSavedSpeed());
      m.restored = true;
      m.initUntil = Date.now() + 1500;
      if (video.playbackRate !== saved) video.playbackRate = saved;
      if (saved !== 1) syncSpeedUi(doc, saved);
    };
    if (!m.restored) restore();
    if (!m.bound) {
      m.bound = true;
      video.addEventListener('loadedmetadata', restore);
      video.addEventListener('playing', () => {
        if (state.rememberSpeed && Date.now() < m.initUntil && video.playbackRate === 1) {
          const saved = clampSpeed(store.getSavedSpeed());
          if (saved !== 1) {
            video.playbackRate = saved;
            syncSpeedUi(doc, saved);
          }
        }
      });
      video.addEventListener('ratechange', () => {
        if (state.rememberSpeed && Date.now() >= m.initUntil)
          store.setSavedSpeed(clampSpeed(video.playbackRate));
      });
    }
  }
  if (state.skipCharge && path.startsWith('/video/')) {
    let c = chargeMeta.get(video);
    if (!c) {
      chargeMeta.set(video, (c = { src: '' }));
      const check = () => {
        if (!state.skipCharge) return;
        const dur = Number(video.duration);
        if (!(dur > 0 && dur - Number(video.currentTime) <= 15) && !video.ended) return;
        const key = String(video.currentSrc || lastRoute || 'cur');
        if (c.src === key) return;
        const btn = doc.querySelector(
          '.bpx-player-electric-panel .bpx-player-electric-jump, .bpx-player-electric-jump'
        );
        if (btn && btn.click) {
          c.src = key;
          btn.click();
        }
      };
      video.addEventListener('timeupdate', check);
      video.addEventListener('ended', check);
    }
  }
  if (state.autoNext !== 'default' && isVodPath(path)) {
    if (!autoNextMeta.get(video)) {
      autoNextMeta.set(video, { bound: true });
      video.addEventListener('ended', () => {
        if (state.autoNext === 'default') return;
        const pods = doc.querySelectorAll ? doc.querySelectorAll('.video-pod__item') : [];
        const shouldCancel = state.autoNext === 'off' || (state.autoNext === 'list' && pods.length <= 1);
        if (!shouldCancel) return;
        const cancelBtn = doc.querySelector && doc.querySelector('.bpx-player-ending-related-item-cancel');
        if (cancelBtn && typeof cancelBtn.click === 'function') cancelBtn.click();
      });
    }
  }
}

const stopTimer = (ref) => {
  if (ref) clearInterval(ref);
  return null;
};

function tryLayout(doc, loc) {
  if (state.playerLayout === 'off' || !isVodPath(loc.pathname || '')) return true;
  const rk = routeKey(loc);
  if (appliedLayoutRoute === rk) return true;
  const c = doc.querySelector && doc.querySelector('.bpx-player-container');
  if (!c) return false;
  const sc = c.getAttribute && c.getAttribute('data-screen');
  if (sc && sc !== 'normal') {
    appliedLayoutRoute = rk;
    return true;
  }
  const btn = doc.querySelector(
    state.playerLayout === 'web' ? '.bpx-player-ctrl-web' : '.bpx-player-ctrl-wide'
  );
  if (!btn || !btn.click) return false;
  appliedLayoutRoute = rk;
  btn.click();
  return true;
}

function startTimers(doc, loc, storage) {
  layoutTimer = stopTimer(layoutTimer);
  attachTimer = stopTimer(attachTimer);
  const path = loc.pathname || '';
  if (state.autoNext !== 'default' && (isVodPath(path) || loc.hostname === 'www.bilibili.com' || storage)) {
    applyAutoNextStorage(state.autoNext, storage);
  }
  if (state.playerLayout !== 'off' && isVodPath(path) && !tryLayout(doc, loc)) {
    let n = 0;
    layoutTimer = setInterval(() => {
      if (++n >= 25 || tryLayout(doc, loc)) layoutTimer = stopTimer(layoutTimer);
    }, 200);
  }
  const needSpeed = state.rememberSpeed && isVodPath(path);
  const needCharge = state.skipCharge && path.startsWith('/video/');
  const needAutoNext = state.autoNext !== 'default' && isVodPath(path);
  if (!needSpeed && !needCharge && !needAutoNext) return;
  const attach = () => {
    if (needSpeed) ensureExtRates(doc);
    const autoOk = !needAutoNext || applyAutoNextDom(state.autoNext, doc);
    const v = findActiveVideo(doc);
    if (v) bindVideo(v, doc, loc);
    return (
      autoOk && !!v && (!needSpeed || !!(doc.querySelector && doc.querySelector('[data-bili-ext-rate]')))
    );
  };
  if (attach()) return;
  let n = 0;
  attachTimer = setInterval(() => {
    if (++n >= 25 || attach()) attachTimer = stopTimer(attachTimer);
  }, 300);
}

function detachHotkeys() {
  if (hotkeyDoc && hotkeyHandler && hotkeyDoc.removeEventListener) {
    hotkeyDoc.removeEventListener('keydown', hotkeyHandler);
  }
  hotkeyDoc = hotkeyHandler = null;
}

function makeHotkeyHandler(doc, loc) {
  const vodOps = {
    ',': (v) => {
      stepFrame(v, -1);
      return TEXT.enhance.hud.frameBack;
    },
    '.': (v) => {
      stepFrame(v, 1);
      return TEXT.enhance.hud.frameNext;
    },
    '[': (v) => TEXT.enhance.hud.speed(setSpeed(v, stepSpeed(v.playbackRate, -0.25), doc)),
    ']': (v) => TEXT.enhance.hud.speed(setSpeed(v, stepSpeed(v.playbackRate, 0.25), doc)),
    '\\': (v) => TEXT.enhance.hud.speed(setSpeed(v, 1, doc))
  };
  return (e) => {
    if (!state.playerHotkeys || e.ctrlKey || e.metaKey || e.altKey || isEditable(e.target)) return;
    const video = findActiveVideo(doc);
    if (!video) return;
    const key = String(e.key || '');
    if (e.shiftKey && key.toLowerCase() === 's') {
      e.preventDefault();
      captureVideoFrame(video, getPageVideoTitle()).then(
        (r) => r.ok && showHud(video, TEXT.enhance.hud.shot(r.width, r.height))
      );
      return;
    }
    if (e.shiftKey || (loc.hostname || '') === 'live.bilibili.com' || !Number.isFinite(video.duration))
      return;
    const fn = vodOps[key];
    if (fn) {
      e.preventDefault();
      showHud(video, fn(video));
    }
  };
}

/** Sync all player UX enhancements; tears down listeners/timers/menu items when off. */
export function syncPlayerUx(opts = {}, env) {
  const doc = (env && env.doc) || (typeof document !== 'undefined' ? document : null);
  const loc =
    (env && env.loc) ||
    (typeof location !== 'undefined' ? location : { hostname: '', pathname: '', search: '' });
  state = {
    playerLayout: opts.playerLayout || 'off',
    autoNext: opts.autoNext === 'list' || opts.autoNext === 'off' ? opts.autoNext : 'default',
    rememberSpeed: !!opts.rememberSpeed,
    playerHotkeys: !!opts.playerHotkeys,
    skipCharge: !!opts.skipCharge
  };
  if (!doc) return;
  lastRoute = routeKey(loc);
  if (state.playerHotkeys) {
    if (hotkeyDoc !== doc || !hotkeyHandler) {
      detachHotkeys();
      hotkeyDoc = doc;
      hotkeyHandler = makeHotkeyHandler(doc, loc);
      doc.addEventListener && doc.addEventListener('keydown', hotkeyHandler);
    }
  } else {
    detachHotkeys();
  }
  if (!state.rememberSpeed && doc.querySelectorAll) {
    for (const el of doc.querySelectorAll('[data-bili-ext-rate]')) el && el.remove && el.remove();
  }
  startTimers(doc, loc, env && env.storage);
}

/** Re-run once-per-route player hooks on SPA navigation. */
export function onPlayerRouteChange(env) {
  const doc = (env && env.doc) || (typeof document !== 'undefined' ? document : null);
  const loc =
    (env && env.loc) ||
    (typeof location !== 'undefined' ? location : { hostname: '', pathname: '', search: '' });
  if (!doc) return;
  appliedLayoutRoute = '';
  lastRoute = routeKey(loc);
  startTimers(doc, loc, env && env.storage);
}

/** Reset internal state for unit tests. */
export function resetPlayerUxForTest() {
  layoutTimer = stopTimer(layoutTimer);
  attachTimer = stopTimer(attachTimer);
  detachHotkeys();
  appliedLayoutRoute = lastRoute = '';
  state = {
    playerLayout: 'off',
    autoNext: 'default',
    rememberSpeed: false,
    playerHotkeys: false,
    skipCharge: false
  };
}
