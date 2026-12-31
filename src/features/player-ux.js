/**
 * Lightweight player enhancements: layout, auto-next, volume balance, speed memory/presets, hotkeys, screenshot, skip charge outro.
 */
import { NS } from '../config.js';
import { store } from '../core/store.js';
import { TEXT } from '../core/text.js';
import { getPageVideoTitle, sanitizeFilename } from '../core/stream-export.js';
import { downloadBlob } from './media-assets.js';

const HUD_ID = NS + '-hud';
const EXT_RATES = [4, 3, 2.5];
const FRAME_STEP = 1 / 30;
const REC_AUTO_PLAY_ON_SEL =
  '.next-play .switch-button.on, .next-play .switch-btn.on, .auto-play .switch-btn.on';
const REC_AUTO_PLAY_ANY_SEL = '.next-play .switch-button, .next-play .switch-btn, .auto-play .switch-btn';
const POD_CONTINUOUS_ANY_SEL = '.continuous-btn .switch-btn';
const HANDOFF_RADIO_ALL_SEL = '.bpx-player-ctrl-setting-handoff-content input.bui-radio-input';
const VOLUME_BALANCE_DIRECT_SEL =
  '.bpx-player-ctrl-setting-volumebalance input, .bpx-player-ctrl-setting-volume-balance input, .bpx-player-ctrl-setting-loudness input';
const VOLUME_BALANCE_SCAN_SEL =
  '.bpx-player-ctrl-setting-more-content label, .bpx-player-ctrl-setting-others-content label, .bpx-player-ctrl-setting-box .bui-switch, .bpx-player-ctrl-setting-box .bui-checkbox, .bpx-player-ctrl-setting-more-content [class*="setting-"], .bpx-player-ctrl-setting-others-content [class*="setting-"]';
const CLASSIC_MULTI_PAGE_SEL =
  '#multi_page .list-box li, .multi-page-v1 .list-box li, .cur-list .list-box li';
const BANGUMI_EP_SEL = '.ep-item, [class*="numberListItem"], [class*="episode-item"]';
const LIST_PLAY_ITEM_SEL = '.action-list-item, .video-pod__item, .list-item';
const isVodPath = (p) => p.startsWith('/video/') || p.startsWith('/bangumi/play/') || p.startsWith('/list/');
const isEditableNode = (n) =>
  !!n &&
  (/^(INPUT|TEXTAREA|SELECT)$/.test(String(n.tagName || '').toUpperCase()) ||
    !!n.isContentEditable ||
    (typeof n.getAttribute === 'function' && n.getAttribute('role') === 'textbox'));
const isEditableEvent = (e) => {
  if (!e) return false;
  if (typeof e.composedPath === 'function') {
    const path = e.composedPath();
    if (Array.isArray(path)) {
      for (const n of path) {
        if (isEditableNode(n)) return true;
      }
    }
  }
  return isEditableNode(e.target);
};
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
let boundAutoNextControls = new WeakSet();
let boundVolumeInputs = new WeakSet();
let handledSyncEvents = new WeakSet();
let state = {
  playerLayout: 'off',
  autoNext: 'default',
  volumeBalance: 'default',
  rememberSpeed: false,
  playerHotkeys: false,
  skipCharge: false
};
let appliedLayoutRoute = '';
let layoutInitialized = false;
let forceLayoutSwitch = false;
let lastRoute = '';
let layoutTimer = null;
let attachTimer = null;
let endCancelTimer = null;
let routeSettleTimer = null;
let lazySettingTimer = null;
let hotkeyDoc = null;
let hotkeyHandler = null;
let syncDoc = null;
let syncLoc = null;
let syncChangeHandler = null;
let syncClickHandler = null;
let speedGuardDoc = null;
let speedGuardDown = null;
let speedGuardUp = null;
let tempBoostActive = false;
let tempBoostUntil = 0;
let programmaticClicks = 0;
let externalSyncHandler = null;

function getPageWindow(win) {
  if (win !== undefined) return win;
  try {
    if (typeof unsafeWindow !== 'undefined' && unsafeWindow) return unsafeWindow;
  } catch {}
  try {
    if (typeof window !== 'undefined' && window) return window;
  } catch {}
  return null;
}

function clickProgrammatically(el) {
  if (!el || typeof el.click !== 'function') return false;
  programmaticClicks++;
  try {
    el.click();
    return true;
  } finally {
    programmaticClicks--;
  }
}

function notifyExternalSync(key, value) {
  if (typeof externalSyncHandler === 'function') {
    try {
      externalSyncHandler(key, value);
    } catch {}
  }
}

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function updatePlayerProfileMedia(storage, mutator) {
  const st = resolveStorage(storage);
  if (!st || typeof st.getItem !== 'function' || typeof st.setItem !== 'function') return false;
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
    if (mutator(media) === true) {
      profile.media = media;
      st.setItem('bpx_player_profile', JSON.stringify(profile));
    }
    return true;
  } catch {
    return false;
  }
}

function isActivePartItem(el) {
  if (!el || typeof el !== 'object') return false;
  if (el.classList && typeof el.classList.contains === 'function') {
    if (
      el.classList.contains('active') ||
      el.classList.contains('is-active') ||
      el.classList.contains('on') ||
      el.classList.contains('cur') ||
      el.classList.contains('playing') ||
      el.classList.contains('router-link-active')
    ) {
      return true;
    }
  }
  if (
    typeof el.className === 'string' &&
    /(?:^|\s)(?:active|is-active|on|cur|playing|router-link-active)(?:\s|$)/.test(el.className)
  ) {
    return true;
  }
  if (typeof el.getAttribute === 'function') {
    const ariaCurrent = el.getAttribute('aria-current');
    if (
      el.getAttribute('data-active') === 'true' ||
      el.getAttribute('data-state') === 'active' ||
      el.getAttribute('data-playing') === 'true' ||
      el.getAttribute('aria-selected') === 'true' ||
      ariaCurrent === 'true' ||
      ariaCurrent === 'page'
    ) {
      return true;
    }
  }
  if (typeof el.querySelector === 'function' && el.querySelector('.active, .is-active, .on, .playing')) {
    return true;
  }
  return false;
}

function findActiveIdx(items) {
  for (let i = 0; i < items.length; i++) {
    if (isActivePartItem(items[i])) return i;
  }
  return -1;
}

/** Determine whether the current video is a single part or the final part of a multi-part/collection list. */
export function isLastPart(
  doc = typeof document !== 'undefined' ? document : null,
  loc = typeof location !== 'undefined' ? location : null,
  win = undefined
) {
  const pageWin = getPageWindow(win);
  const path = String((loc && loc.pathname) || '');
  let pNum = 0;
  try {
    const pRaw = new URLSearchParams((loc && loc.search) || '').get('p');
    if (pRaw && /^\d+$/.test(pRaw)) pNum = parseInt(pRaw, 10);
  } catch {}
  const pathBvMatch = path.match(/\/video\/(BV[0-9a-zA-Z]+)/i);
  const pathBv = pathBvMatch ? pathBvMatch[1].toLowerCase() : '';
  const pathEpMatch = path.match(/\/bangumi\/play\/ep(\d+)/i);
  const pathEp = pathEpMatch ? pathEpMatch[1] : '';

  let st = null;
  try {
    st = pageWin && pageWin.__INITIAL_STATE__;
  } catch {}

  if (path.startsWith('/bangumi/play/')) {
    let epItems = [];
    if (doc && typeof doc.querySelectorAll === 'function') {
      epItems = Array.from(doc.querySelectorAll(BANGUMI_EP_SEL) || []);
    }
    if (epItems.length >= 1) {
      const activeIdx = findActiveIdx(epItems);
      if (activeIdx >= 0) return activeIdx >= epItems.length - 1;
      if (epItems.length === 1) return true;
      return false;
    }
    try {
      const epList = Array.isArray(st?.epList)
        ? st.epList
        : Array.isArray(st?.mediaInfo?.episodes)
          ? st.mediaInfo.episodes
          : [];
      if (epList.length > 0) {
        const epId = pathEp || String(st?.epInfo?.id || st?.videoInfo?.ep_id || '');
        if (epId) {
          const idx = epList.findIndex((ep) => ep && String(ep.id || ep.ep_id || '') === epId);
          if (idx >= 0) return idx >= epList.length - 1;
        }
      }
    } catch {}
    return false;
  }

  if (path.startsWith('/list/')) {
    let listItems = [];
    if (doc && typeof doc.querySelectorAll === 'function') {
      listItems = Array.from(doc.querySelectorAll(LIST_PLAY_ITEM_SEL) || []);
    }
    if (listItems.length === 0) return false;
    if (listItems.length === 1) return true;
    const activeIdx = findActiveIdx(listItems);
    if (activeIdx >= 0) return activeIdx >= listItems.length - 1;
    return false;
  }

  let statePagesLen = 0;
  try {
    const vd = st && st.videoData;
    const vdMatches = !!vd && (!pathBv || !vd.bvid || String(vd.bvid).toLowerCase() === pathBv);
    if (vdMatches && Array.isArray(vd.pages)) statePagesLen = vd.pages.length;
  } catch {}

  let seasonIdx = -1;
  let seasonLen = 0;
  try {
    const sections = st && st.ugc_season && st.ugc_season.sections;
    if (pathBv && Array.isArray(sections)) {
      for (const sec of sections) {
        const eps = sec && Array.isArray(sec.episodes) ? sec.episodes : [];
        if (eps.length > 1) {
          const idx = eps.findIndex((ep) => ep && String(ep.bvid || '').toLowerCase() === pathBv);
          if (idx >= 0) {
            seasonIdx = idx;
            seasonLen = eps.length;
            break;
          }
        }
      }
    }
  } catch {}

  let items = [];
  if (doc && typeof doc.querySelectorAll === 'function') {
    const pods = Array.from(doc.querySelectorAll('.video-pod__item') || []);
    items = pods.length ? pods : Array.from(doc.querySelectorAll(CLASSIC_MULTI_PAGE_SEL) || []);
  }
  const activeIdx = findActiveIdx(items);

  // Prefer URL ?p=N over stale Vue DOM active state during SPA part transitions.
  if (pNum > 0 && statePagesLen > 1) return pNum >= statePagesLen;
  if (pNum > 0 && items.length > 1 && activeIdx >= 0 && activeIdx + 1 !== pNum) {
    return pNum >= items.length;
  }
  if (items.length > 1) {
    if (activeIdx >= 0) return activeIdx >= items.length - 1;
    if (pNum > 0) return pNum >= items.length;
    return false;
  }
  if (items.length === 1) return true;
  if (statePagesLen > 1) return (pNum || 1) >= statePagesLen;
  if (seasonLen > 1 && seasonIdx >= 0) return seasonIdx >= seasonLen - 1;
  return true;
}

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
  const st = resolveStorage(storage);
  if (!st || typeof st.getItem !== 'function' || typeof st.setItem !== 'function') return false;
  let applied = false;
  try {
    if (st.getItem('recommend_auto_play') !== 'close') st.setItem('recommend_auto_play', 'close');
    applied = true;
  } catch {}
  const targetHandoff = mode === 'off' ? 2 : 0;
  if (
    updatePlayerProfileMedia(st, (media) => {
      if (media.handoff !== targetHandoff) {
        media.handoff = targetHandoff;
        return true;
      }
      return false;
    })
  ) {
    applied = true;
  }
  return applied;
}

/** Sync sidebar switch and player handoff radio DOM (no-op for 'default'). */
export function applyAutoNextDom(
  mode,
  doc = typeof document !== 'undefined' ? document : null,
  loc = typeof location !== 'undefined' ? location : null,
  win = undefined
) {
  if (mode !== 'list' && mode !== 'off') return false;
  if (!doc || typeof doc.querySelector !== 'function') return false;
  const switches =
    typeof doc.querySelectorAll === 'function'
      ? doc.querySelectorAll(REC_AUTO_PLAY_ON_SEL) || []
      : (() => {
          const single = doc.querySelector(REC_AUTO_PLAY_ON_SEL);
          return single ? [single] : [];
        })();
  for (const sw of switches) {
    if (sw) clickProgrammatically(sw);
  }
  const targetVal = mode === 'off' || (mode === 'list' && isLastPart(doc, loc, win)) ? '2' : '0';
  const input = doc.querySelector(
    `.bpx-player-ctrl-setting-handoff-content input.bui-radio-input[value="${targetVal}"]`
  );
  if (!input) return false;
  if (!input.checked) {
    const label = input.closest && input.closest('.bui-radio-item');
    if (!clickProgrammatically(input) && label) clickProgrammatically(label);
  }
  return true;
}

function isNonToggleInput(el) {
  const t = String((el && el.type) || '').toLowerCase();
  return t === 'range' || t === 'text';
}

function pickToggleInput(container) {
  if (!container || typeof container.querySelector !== 'function') return null;
  const cb = container.querySelector('input[type="checkbox"]');
  if (cb && !isNonToggleInput(cb)) return cb;
  const any = container.querySelector('input');
  if (any && !isNonToggleInput(any)) return any;
  return null;
}

/** Locate the volume balance checkbox/switch input inside Bilibili's player settings DOM. */
export function findVolumeBalanceInput(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc) return null;
  if (typeof doc.querySelectorAll === 'function') {
    const directs = doc.querySelectorAll(VOLUME_BALANCE_DIRECT_SEL) || [];
    for (const direct of directs) {
      if (direct && !isNonToggleInput(direct)) return direct;
    }
  } else if (typeof doc.querySelector === 'function') {
    const direct = doc.querySelector(VOLUME_BALANCE_DIRECT_SEL);
    if (direct && !isNonToggleInput(direct)) return direct;
  }
  if (typeof doc.querySelectorAll === 'function') {
    const candidates = doc.querySelectorAll(VOLUME_BALANCE_SCAN_SEL) || [];
    for (const el of candidates) {
      if (!el || !String(el.textContent || '').includes('音量均衡')) continue;
      if (typeof el.querySelectorAll === 'function' && (el.querySelectorAll('input') || []).length > 1) {
        continue;
      }
      if (String(el.tagName || '').toUpperCase() === 'INPUT') {
        if (!isNonToggleInput(el)) return el;
        continue;
      }
      const inner = pickToggleInput(el);
      if (inner) return inner;
      const parent = el.parentElement;
      if (parent) {
        const pInputs =
          typeof parent.querySelectorAll === 'function' ? parent.querySelectorAll('input') || [] : [];
        if (pInputs.length <= 1) {
          const sib = pickToggleInput(parent);
          if (sib) return sib;
        }
      }
    }
  }
  return null;
}

/** Persist volume balance preference into bpx_player_profile (no-op for 'default'). */
export function applyVolumeBalanceStorage(mode, storage) {
  if (mode !== 'off' && mode !== 'on') return false;
  const target = mode === 'on';
  return updatePlayerProfileMedia(storage, (media) => {
    if (media.volumeBalance !== target) {
      media.volumeBalance = target;
      return true;
    }
    return false;
  });
}

/** Sync volume balance switch DOM inside Bilibili's player settings (no-op for 'default'). */
export function applyVolumeBalanceDom(mode, doc = typeof document !== 'undefined' ? document : null) {
  if (mode !== 'off' && mode !== 'on') return false;
  const input = findVolumeBalanceInput(doc);
  if (!input) return false;
  const target = mode === 'on';
  if (!!input.checked !== target) {
    const host = input.closest && input.closest('.bui-switch, .bui-checkbox, label');
    if (!clickProgrammatically(input) && host) clickProgrammatically(host);
  }
  return true;
}

function isUserSyncEvent(e) {
  if (programmaticClicks > 0 || (e && e.isTrusted === false)) return false;
  if (e && typeof e === 'object') {
    if (handledSyncEvents.has(e)) return false;
    handledSyncEvents.add(e);
  }
  return true;
}

function isSwitchOn(sw) {
  return (
    (sw.classList && typeof sw.classList.contains === 'function' && sw.classList.contains('on')) ||
    (typeof sw.className === 'string' && /(?:^|\s)on(?:\s|$)/.test(sw.className))
  );
}

function applyExternalAutoNext(nextMode, doc, loc) {
  if (nextMode === state.autoNext) return;
  state.autoNext = nextMode;
  store.setAutoNext(nextMode);
  notifyExternalSync('autoNext', nextMode);
  if (nextMode !== 'default') {
    const v = findActiveVideo(doc);
    if (v && loc) bindVideo(v, doc, loc);
  } else if (state.volumeBalance === 'default') {
    detachSyncDelegation();
  }
}

function handleHandoffRadioChange(radio, doc, loc, e) {
  if (state.autoNext === 'default' || !radio || !radio.checked || !isUserSyncEvent(e)) return;
  const val = String(radio.value || '');
  let nextMode = 'default';
  if (val === '2') {
    nextMode = 'off';
  } else if (val === '0') {
    const recOn = !!(doc && doc.querySelector && doc.querySelector(REC_AUTO_PLAY_ON_SEL));
    nextMode = recOn ? 'default' : 'list';
  }
  applyExternalAutoNext(nextMode, doc, loc);
}

function handleRecSwitchClick(sw, doc, loc, e) {
  if (state.autoNext === 'default' || !sw || !isUserSyncEvent(e)) return;
  setTimeout(() => {
    if (state.autoNext === 'default') return;
    let nextMode = state.autoNext;
    if (isSwitchOn(sw)) {
      nextMode = 'default';
    } else {
      const checked = Array.from((doc && doc.querySelectorAll?.(HANDOFF_RADIO_ALL_SEL)) || []).find(
        (r) => r && r.checked
      );
      const val = checked ? String(checked.value || '') : '';
      if (val === '1') nextMode = 'default';
      else if (val === '2') nextMode = 'off';
      else nextMode = 'list';
    }
    applyExternalAutoNext(nextMode, doc, loc);
  }, 0);
}

function handlePodSwitchClick(sw, doc, loc, e) {
  if (state.autoNext === 'default' || !sw || !isUserSyncEvent(e)) return;
  setTimeout(() => {
    if (state.autoNext === 'default') return;
    let nextMode;
    if (!isSwitchOn(sw)) {
      nextMode = 'off';
    } else {
      const recOn = !!(doc && doc.querySelector && doc.querySelector(REC_AUTO_PLAY_ON_SEL));
      nextMode = recOn ? 'default' : 'list';
    }
    applyExternalAutoNext(nextMode, doc, loc);
  }, 0);
}

function handleVolumeInputChange(input, e) {
  if (state.volumeBalance === 'default' || !input || !isUserSyncEvent(e)) return;
  const nextMode = input.checked ? 'on' : 'off';
  if (nextMode !== state.volumeBalance) {
    state.volumeBalance = nextMode;
    store.setVolumeBalance(nextMode);
    notifyExternalSync('volumeBalance', nextMode);
    if (nextMode === 'default' && state.autoNext === 'default') detachSyncDelegation();
  }
}

function bindAutoNextSync(doc, loc) {
  if (state.autoNext === 'default' || !doc || typeof doc.querySelectorAll !== 'function') return;
  const radios = doc.querySelectorAll(HANDOFF_RADIO_ALL_SEL) || [];
  for (const radio of radios) {
    if (!radio || boundAutoNextControls.has(radio) || typeof radio.addEventListener !== 'function') continue;
    boundAutoNextControls.add(radio);
    radio.addEventListener('change', (e) => handleHandoffRadioChange(radio, doc, loc, e));
  }
  const recSwitches = doc.querySelectorAll(REC_AUTO_PLAY_ANY_SEL) || [];
  for (const sw of recSwitches) {
    if (!sw || boundAutoNextControls.has(sw) || typeof sw.addEventListener !== 'function') continue;
    boundAutoNextControls.add(sw);
    sw.addEventListener('click', (e) => handleRecSwitchClick(sw, doc, loc, e));
  }
  const podSwitches = doc.querySelectorAll(POD_CONTINUOUS_ANY_SEL) || [];
  for (const sw of podSwitches) {
    if (!sw || boundAutoNextControls.has(sw) || typeof sw.addEventListener !== 'function') continue;
    boundAutoNextControls.add(sw);
    sw.addEventListener('click', (e) => handlePodSwitchClick(sw, doc, loc, e));
  }
}

function bindVolumeBalanceSync(doc) {
  if (state.volumeBalance === 'default') return;
  const input = findVolumeBalanceInput(doc);
  if (!input || boundVolumeInputs.has(input) || typeof input.addEventListener !== 'function') return;
  boundVolumeInputs.add(input);
  input.addEventListener('change', (e) => handleVolumeInputChange(input, e));
}

function detachSyncDelegation() {
  if (lazySettingTimer) {
    clearTimeout(lazySettingTimer);
    lazySettingTimer = null;
  }
  if (syncDoc && typeof syncDoc.removeEventListener === 'function') {
    if (syncChangeHandler) syncDoc.removeEventListener('change', syncChangeHandler);
    if (syncClickHandler) syncDoc.removeEventListener('click', syncClickHandler);
  }
  syncDoc = syncLoc = syncChangeHandler = syncClickHandler = null;
}

function attachSyncDelegation(doc, loc) {
  if (syncDoc === doc && syncChangeHandler && syncClickHandler) {
    syncLoc = loc;
    return;
  }
  detachSyncDelegation();
  syncDoc = doc;
  syncLoc = loc;
  syncChangeHandler = (e) => {
    const t = e && e.target;
    if (!t) return;
    if (state.autoNext !== 'default' && typeof t.matches === 'function' && t.matches(HANDOFF_RADIO_ALL_SEL)) {
      handleHandoffRadioChange(t, syncDoc, syncLoc, e);
      return;
    }
    if (state.volumeBalance !== 'default' && t === findVolumeBalanceInput(syncDoc)) {
      handleVolumeInputChange(t, e);
    }
  };
  syncClickHandler = (e) => {
    if (state.volumeBalance === 'default') return;
    const t = e && e.target;
    if (
      t &&
      typeof t.closest === 'function' &&
      t.closest('.bpx-player-ctrl-setting, .bpx-player-ctrl-setting-more')
    ) {
      if (lazySettingTimer) clearTimeout(lazySettingTimer);
      lazySettingTimer = setTimeout(() => {
        lazySettingTimer = null;
        if (state.volumeBalance !== 'default' && syncDoc) {
          applyVolumeBalanceDom(state.volumeBalance, syncDoc);
          bindVolumeBalanceSync(syncDoc);
        }
      }, 80);
    }
  };
  if (typeof doc.addEventListener === 'function') {
    doc.addEventListener('change', syncChangeHandler);
    doc.addEventListener('click', syncClickHandler);
  }
}

function updateSyncDelegation(doc, loc) {
  const shouldSync =
    (state.autoNext !== 'default' || state.volumeBalance !== 'default') && isVodPath(loc.pathname || '');
  if (shouldSync) attachSyncDelegation(doc, loc);
  else detachSyncDelegation();
}

function detachSpeedGuard() {
  if (speedGuardDoc && typeof speedGuardDoc.removeEventListener === 'function') {
    if (speedGuardDown) speedGuardDoc.removeEventListener('keydown', speedGuardDown);
    if (speedGuardUp) speedGuardDoc.removeEventListener('keyup', speedGuardUp);
  }
  speedGuardDoc = speedGuardDown = speedGuardUp = null;
  tempBoostActive = false;
  tempBoostUntil = 0;
}

function attachSpeedGuard(doc) {
  if (speedGuardDoc === doc && speedGuardDown && speedGuardUp) return;
  detachSpeedGuard();
  speedGuardDoc = doc;
  speedGuardDown = (e) => {
    if (state.rememberSpeed && e && e.key === 'ArrowRight' && e.repeat && !isEditableEvent(e)) {
      tempBoostActive = true;
    }
  };
  speedGuardUp = (e) => {
    if (e && e.key === 'ArrowRight' && tempBoostActive) {
      tempBoostActive = false;
      tempBoostUntil = Date.now() + 400;
    }
  };
  if (typeof doc.addEventListener === 'function') {
    doc.addEventListener('keydown', speedGuardDown);
    doc.addEventListener('keyup', speedGuardUp);
  }
}

function isElementVisible(el) {
  if (!el || el.hidden === true) return false;
  if (el.style && (el.style.display === 'none' || el.style.visibility === 'hidden')) return false;
  if (el.nodeType === 1 && typeof getComputedStyle === 'function') {
    try {
      const cs = getComputedStyle(el);
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0')) return false;
    } catch {}
  }
  return true;
}

function scheduleCancelEnding(doc, video) {
  endCancelTimer = stopTimer(endCancelTimer);
  const tryClick = () => {
    if (state.autoNext === 'default' || (video && video.ended === false)) return true;
    const cancelBtn = doc.querySelector && doc.querySelector('.bpx-player-ending-related-item-cancel');
    if (cancelBtn && isElementVisible(cancelBtn)) return clickProgrammatically(cancelBtn);
    return false;
  };
  if (tryClick()) return;
  let tries = 0;
  endCancelTimer = setInterval(() => {
    if (++tries >= 20 || tryClick()) endCancelTimer = stopTimer(endCancelTimer);
  }, 150);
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
        if (
          state.rememberSpeed &&
          Date.now() >= m.initUntil &&
          !tempBoostActive &&
          Date.now() >= tempBoostUntil
        ) {
          store.setSavedSpeed(clampSpeed(video.playbackRate));
        }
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
        const shouldCancel = state.autoNext === 'off' || (state.autoNext === 'list' && isLastPart(doc, loc));
        if (!shouldCancel) return;
        scheduleCancelEnding(doc, video);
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
  const targetScreen = state.playerLayout === 'web' ? 'web' : 'wide';
  const sc = c.getAttribute && c.getAttribute('data-screen');
  if (
    sc === targetScreen ||
    sc === 'full' ||
    sc === 'mini' ||
    (sc && sc !== 'normal' && !forceLayoutSwitch)
  ) {
    appliedLayoutRoute = rk;
    forceLayoutSwitch = false;
    return true;
  }
  const btn = doc.querySelector(
    state.playerLayout === 'web' ? '.bpx-player-ctrl-web' : '.bpx-player-ctrl-wide'
  );
  if (!btn || !btn.click) return false;
  appliedLayoutRoute = rk;
  forceLayoutSwitch = false;
  btn.click();
  return true;
}

function startTimers(doc, loc, storage) {
  layoutTimer = stopTimer(layoutTimer);
  attachTimer = stopTimer(attachTimer);
  endCancelTimer = stopTimer(endCancelTimer);
  if (routeSettleTimer) {
    clearTimeout(routeSettleTimer);
    routeSettleTimer = null;
  }
  const path = loc.pathname || '';
  if (state.autoNext !== 'default' && (isVodPath(path) || loc.hostname === 'www.bilibili.com' || storage)) {
    applyAutoNextStorage(state.autoNext, storage);
  }
  if (
    state.volumeBalance !== 'default' &&
    (isVodPath(path) || loc.hostname === 'www.bilibili.com' || storage)
  ) {
    applyVolumeBalanceStorage(state.volumeBalance, storage);
  }
  if (state.playerLayout !== 'off' && isVodPath(path) && !tryLayout(doc, loc)) {
    let n = 0;
    layoutTimer = setInterval(() => {
      if (++n >= 25 || tryLayout(doc, loc)) layoutTimer = stopTimer(layoutTimer);
    }, 200);
  }
  const vod = isVodPath(path);
  const needSpeed = state.rememberSpeed && vod;
  const needCharge = state.skipCharge && path.startsWith('/video/');
  const needAutoNext = state.autoNext !== 'default' && vod;
  const needVolumeBalance = state.volumeBalance !== 'default' && vod;
  if (!needSpeed && !needCharge && !needAutoNext && !needVolumeBalance) return;
  let autoApplied = false;
  let volApplied = false;
  const attach = () => {
    const curAuto = state.autoNext !== 'default' && vod;
    const curVol = state.volumeBalance !== 'default' && vod;
    if (needSpeed) ensureExtRates(doc);
    if (curAuto) {
      bindAutoNextSync(doc, loc);
      if (!autoApplied) autoApplied = applyAutoNextDom(state.autoNext, doc, loc);
    } else {
      autoApplied = true;
    }
    if (curVol) {
      bindVolumeBalanceSync(doc);
      if (!volApplied) volApplied = applyVolumeBalanceDom(state.volumeBalance, doc);
    } else {
      volApplied = true;
    }
    const v = findActiveVideo(doc);
    if (v) bindVideo(v, doc, loc);
    return (
      (!curAuto || autoApplied) &&
      (!curVol || volApplied) &&
      !!v &&
      (!needSpeed || !!(doc.querySelector && doc.querySelector('[data-bili-ext-rate]')))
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
    if (!state.playerHotkeys || e.ctrlKey || e.metaKey || e.altKey || isEditableEvent(e)) return;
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
  if (env && typeof env.onSync === 'function') externalSyncHandler = env.onSync;
  const prevLayout = state.playerLayout;
  const nextLayout = opts.playerLayout || 'off';
  state = {
    playerLayout: nextLayout,
    autoNext: opts.autoNext === 'list' || opts.autoNext === 'off' ? opts.autoNext : 'default',
    volumeBalance:
      opts.volumeBalance === 'off' || opts.volumeBalance === 'on' ? opts.volumeBalance : 'default',
    rememberSpeed: !!opts.rememberSpeed,
    playerHotkeys: !!opts.playerHotkeys,
    skipCharge: !!opts.skipCharge
  };
  if (layoutInitialized && nextLayout !== prevLayout) {
    appliedLayoutRoute = '';
    forceLayoutSwitch = nextLayout !== 'off';
  }
  layoutInitialized = true;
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
  if (state.rememberSpeed && isVodPath(loc.pathname || '')) attachSpeedGuard(doc);
  else detachSpeedGuard();
  updateSyncDelegation(doc, loc);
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
  forceLayoutSwitch = false;
  lastRoute = routeKey(loc);
  if (state.rememberSpeed && isVodPath(loc.pathname || '')) attachSpeedGuard(doc);
  else detachSpeedGuard();
  updateSyncDelegation(doc, loc);
  startTimers(doc, loc, env && env.storage);
  if (state.autoNext === 'list' && isVodPath(loc.pathname || '') && typeof setTimeout === 'function') {
    routeSettleTimer = setTimeout(() => {
      routeSettleTimer = null;
      if (state.autoNext === 'list') applyAutoNextDom('list', doc, loc);
    }, 500);
  }
}

/** Reset internal state for unit tests. */
export function resetPlayerUxForTest() {
  layoutTimer = stopTimer(layoutTimer);
  attachTimer = stopTimer(attachTimer);
  endCancelTimer = stopTimer(endCancelTimer);
  if (routeSettleTimer) {
    clearTimeout(routeSettleTimer);
    routeSettleTimer = null;
  }
  detachHotkeys();
  detachSyncDelegation();
  detachSpeedGuard();
  appliedLayoutRoute = lastRoute = '';
  layoutInitialized = false;
  forceLayoutSwitch = false;
  programmaticClicks = 0;
  externalSyncHandler = null;
  boundAutoNextControls = new WeakSet();
  boundVolumeInputs = new WeakSet();
  handledSyncEvents = new WeakSet();
  state = {
    playerLayout: 'off',
    autoNext: 'default',
    volumeBalance: 'default',
    rememberSpeed: false,
    playerHotkeys: false,
    skipCharge: false
  };
}
