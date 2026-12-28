/**
 * URL tracking-parameter cleaner.
 */

export const UNIVERSAL_TRACKING_PARAMS = new Set(
  'spm_id_from from_spmid vd_source seid msource bsource share_source share_medium share_plat share_session_id share_tag share_times share_from bbid buvid is_story_h5 plat_id unique_k vt trackid launch_id live_from visit_id session_id broadcast_type is_room_feed hotRank popular_rank refer_from csource c_source extra_jump_from goto search_source ts'.split(
    ' '
  )
);

export const VIEW_ONLY_TRACKING_PARAMS = new Set(['from', 'source', 'mid', 'up_id']);

const SKIP_HOSTS = new Set(['passport.bilibili.com', 'pay.bilibili.com', 'account.bilibili.com']);
const VIEW_PATH_RE = /^\/(?:video|bangumi|opus|read)(?:\/|$)/;

/** Remove tracking query parameters while keeping functional keys intact. */
export function cleanBiliUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return rawUrl;
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    return rawUrl;
  }
  const h = u.hostname;
  if ((h !== 'bilibili.com' && !h.endsWith('.bilibili.com')) || SKIP_HOSTS.has(h)) return rawUrl;
  const view = h === 'live.bilibili.com' || VIEW_PATH_RE.test(u.pathname);
  const del = [];
  for (const k of u.searchParams.keys()) {
    if (UNIVERSAL_TRACKING_PARAMS.has(k) || (view && VIEW_ONLY_TRACKING_PARAMS.has(k))) del.push(k);
  }
  if (!del.length) return rawUrl;
  del.forEach((k) => u.searchParams.delete(k));
  return u.toString();
}

/** Build a clean share URL with optional playback timestamp (seconds). */
export function buildCleanShareUrl(rawUrl, currentSec) {
  const cleaned = cleanBiliUrl(rawUrl);
  if (!Number.isFinite(currentSec) || currentSec < 1) return cleaned;
  try {
    const u = new URL(cleaned);
    if (/^\/(?:video|bangumi\/play)\//.test(u.pathname)) {
      u.searchParams.set('t', String(Math.floor(currentSec)));
      return u.toString();
    }
  } catch {}
  return cleaned;
}

let active = false;
let historyHooked = false;
let popBound = false;
let origReplace = null;
let targetHistory = null;
let bootTimer = null;

function getHistory() {
  try {
    if (typeof unsafeWindow !== 'undefined' && unsafeWindow && unsafeWindow.history) {
      return unsafeWindow.history;
    }
  } catch {}
  return typeof window !== 'undefined' ? window.history : null;
}

function toRelClean(argUrl) {
  if (!active || !argUrl || typeof location === 'undefined') return argUrl;
  try {
    const abs = new URL(String(argUrl), location.href);
    const cleaned = cleanBiliUrl(abs.href);
    if (cleaned === abs.href) return argUrl;
    const u = new URL(cleaned);
    return u.origin === location.origin ? u.pathname + u.search + u.hash : cleaned;
  } catch {
    return argUrl;
  }
}

export function applyCurrentUrlClean() {
  if (!active || typeof location === 'undefined') return false;
  const hist = targetHistory || getHistory();
  const replace = origReplace || (hist && hist.replaceState);
  if (!hist || typeof replace !== 'function') return false;
  const next = toRelClean(location.href);
  if (!next || next === location.href) return false;
  try {
    replace.call(hist, hist.state, '', next);
    return true;
  } catch {
    return false;
  }
}

function ensureHooks() {
  if (!historyHooked) {
    const hist = getHistory();
    if (hist && typeof hist.replaceState === 'function' && typeof hist.pushState === 'function') {
      targetHistory = hist;
      origReplace = hist.replaceState;
      const origPush = hist.pushState;
      const wrap = (orig) =>
        function (s, t, u) {
          return arguments.length >= 3 ? orig.call(this, s, t, toRelClean(u)) : orig.apply(this, arguments);
        };
      try {
        hist.replaceState = wrap(origReplace);
        hist.pushState = wrap(origPush);
        historyHooked = true;
      } catch {}
    }
  }
  if (!popBound && typeof window !== 'undefined' && window.addEventListener) {
    popBound = true;
    window.addEventListener('popstate', () => {
      if (active) applyCurrentUrlClean();
    });
  }
}

/** Enable or disable URL tracking-parameter cleaning (zero work when disabled). */
export function syncUrlClean(enabled) {
  const prev = active;
  active = !!enabled;
  if (!active) {
    if (bootTimer) clearTimeout(bootTimer);
    bootTimer = null;
    return;
  }
  ensureHooks();
  applyCurrentUrlClean();
  if (!prev && !bootTimer && typeof setTimeout === 'function') {
    bootTimer = setTimeout(() => {
      bootTimer = null;
      if (active) applyCurrentUrlClean();
    }, 800);
  }
}
