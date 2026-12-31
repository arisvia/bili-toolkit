/** 账号操作编排层：统一协调存储、代理缓存、签名密钥、钩子配置与 Cookie 切换。 */
import {
  IDENTITY_COOKIE_KEYS,
  BORROW_SCOPES,
  PLAYER_LAYOUTS,
  AUTO_NEXT_MODES,
  VOLUME_BALANCE_MODES,
  FEED_MODES,
  QUALITY_PRESETS,
  LIVE_QN_PRESETS,
  CODEC_PRESETS,
  AUDIO_PREFS,
  CDN_MODES
} from '../config.js';
import { REGION_MODES } from './region.js';
import { sanitizeCookie, validateCookie, parseCookie } from './cookie.js';
import { parseCookieText, joinCookie } from './cookie-parse.js';
import { TEXT } from './text.js';
import { log } from './log.js';
import { store } from './store.js';
import { resetCache } from './proxy.js';
import { pushConfig } from './bus.js';
import { liveConfig } from './inject.js';
import { encryptBackup, decryptBackup } from './backup.js';
import {
  probeIdentity,
  probeAccount,
  invalidateMixinKey,
  ensureMixinKey,
  syncLegacyMirror,
  identifyBrowserAccount,
  setKnownBrowserMid,
  getEffectiveCookie,
  getBCsrf,
  hasCookie,
  needsProbe
} from './session.js';

import {
  addAccount,
  removeAccount,
  dedupeAccountByMid,
  syncActiveByMid,
  renameAccount,
  setActiveId,
  setBorrowId,
  byId,
  list,
  activeAccount,
  borrowAccountId,
  borrowCookie,
  resolveBorrow,
  markProbed
} from './accounts.js';
import {
  applyAccount,
  staleKeysFor,
  presentIdentityKeys,
  canWriteCookies,
  clearBrowserIdentityCookies,
  readBrowserIdentityCookies
} from './browser-cookie.js';

const PROGRESS_STORAGE_KEY = '__bili_vip_resume_progress__';

/** 保存当前页面视频的播放进度，供切号刷新后热恢复 */
export function savePlaybackProgress() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  try {
    const v = document.querySelector('video');
    if (v && typeof v.currentTime === 'number' && v.currentTime > 2) {
      const data = {
        url: location.href.split('#')[0].split('?')[0],
        time: v.currentTime,
        paused: !!v.paused,
        savedAt: Date.now()
      };
      sessionStorage.setItem(PROGRESS_STORAGE_KEY, JSON.stringify(data));
    }
  } catch (e) {}
}

/** 刷新加载后，若发现切号前的播放进度缓存，尝试就地恢复进度 */
export function restorePlaybackProgress() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  try {
    const raw = sessionStorage.getItem(PROGRESS_STORAGE_KEY);
    if (!raw) return;
    sessionStorage.removeItem(PROGRESS_STORAGE_KEY);
    const data = JSON.parse(raw);
    if (!data || !data.time || Date.now() - data.savedAt > 60000) return;
    const curUrl = location.href.split('#')[0].split('?')[0];
    if (data.url !== curUrl) return;

    let attempts = 0;
    const timer = setInterval(() => {
      attempts++;
      const v = document.querySelector('video');
      if (v && v.duration && v.duration > 5) {
        clearInterval(timer);
        try {
          v.currentTime = data.time;
          if (!data.paused && v.paused) {
            v.play().catch(() => {});
          }
          log.info(TEXT.notify.progressResumed, Math.floor(data.time) + 's');
        } catch (e) {}
      } else if (attempts >= 30) {
        clearInterval(timer);
      }
    }, 300);
  } catch (e) {}
}

const BROWSER_ID_TTL_MS = 30 * 1000;
const EMPTY_WHO = { mid: '', uname: '', face: '', vipStatus: 0, vipType: 0, vipDueDate: 0 };
let browserWhoCache = { at: 0, cookieMid: '', who: { ...EMPTY_WHO } };
let browserWhoGen = 0;
let overviewAsyncInflight = null;

/** 读取浏览器 document.cookie 中当前的 DedeUserID */
export function readCookieMid() {
  if (typeof document === 'undefined') return '';
  try {
    return parseCookie(document.cookie || '').DedeUserID || '';
  } catch {
    return '';
  }
}

/** 读取浏览器 document.cookie 中当前的 bili_jct */
function readCookieCsrf() {
  if (typeof document === 'undefined') return '';
  try {
    const p = parseCookie(document.cookie || '');
    return p.bili_jct || p['bili-jct'] || '';
  } catch {
    return '';
  }
}

/** 浏览器可见身份签名（DedeUserID 与 bili_jct 任一变化即表明切号或同号凭据轮换） */
export function readCookieIdentitySig() {
  return `${readCookieMid()}|${readCookieCsrf()}`;
}

/** 检测浏览器同号 bili_jct 是否已相对池内记录发生轮换漂移 */
function detectCsrfDrift(acc, docMid, docCsrf) {
  if (!acc || !docMid || !docCsrf || String(acc.mid || '') !== String(docMid)) return false;
  const storedCsrf = parseCookie(acc.cookie).bili_jct || '';
  return !!storedCsrf && storedCsrf !== docCsrf;
}

/** 零网络开销的浏览器 → 账号池凭据回刷；不可读 HttpOnly 时仅回报漂移告警 */
export async function syncBrowserSessionToPool() {
  const docMid = readCookieMid();
  const docCsrf = readCookieCsrf();
  if (!docMid) return { synced: false, drifted: false, reason: 'no-cookie-mid' };
  const acc = list().find((a) => a.mid && a.mid === docMid);
  if (!acc) return { synced: false, drifted: false, reason: 'not-in-pool' };

  const bc = await readBrowserIdentityCookies();
  const stored = parseCookie(acc.cookie);
  const canSyncCookie =
    bc && bc.hasSessdata && bc.fields && (!bc.fields.DedeUserID || String(bc.fields.DedeUserID) === docMid);

  if (!canSyncCookie) {
    return {
      synced: false,
      drifted: detectCsrfDrift(acc, docMid, docCsrf),
      accountId: acc.id,
      reason: 'httponly-unreadable'
    };
  }

  const sessChanged = bc.fields.SESSDATA !== stored.SESSDATA;
  const fieldChanged = IDENTITY_COOKIE_KEYS.some((k) => bc.fields[k] && bc.fields[k] !== stored[k]);
  if (!sessChanged && !fieldChanged) {
    return { synced: false, drifted: false, accountId: acc.id };
  }

  const wouldDropCsrf = sessChanged && !bc.fields.bili_jct && !!stored.bili_jct && !acc.invalid;
  if (wouldDropCsrf) {
    return {
      synced: false,
      drifted: detectCsrfDrift(acc, docMid, docCsrf),
      accountId: acc.id,
      reason: 'missing-csrf'
    };
  }

  const merged = sessChanged ? { ...bc.fields } : { ...stored, ...bc.fields };
  if (!merged.DedeUserID) merged.DedeUserID = docMid;
  const nextCookie = IDENTITY_COOKIE_KEYS.filter((k) => merged[k])
    .map((k) => `${k}=${merged[k]}`)
    .join('; ');

  const res = addAccount(nextCookie, {
    mid: acc.mid,
    uname: acc.uname,
    face: acc.face,
    vipStatus: acc.vipStatus,
    vipType: acc.vipType,
    vipDueDate: acc.vipDueDate,
    checkedAt: sessChanged ? 0 : acc.checkedAt
  });
  if (!res.ok) return { synced: false, drifted: false, accountId: acc.id, reason: res.reason };

  syncLegacyMirror();
  resetCache();
  pushConfig(liveConfig());
  invalidateBrowserWho();
  log.info(TEXT.startup.credsSynced, acc.uname || acc.mid);
  return { synced: true, drifted: false, id: res.id, oldId: acc.id };
}

export function invalidateBrowserWho() {
  browserWhoGen++;
  overviewAsyncInflight = null;
  browserWhoCache = { at: 0, cookieMid: '', who: { ...EMPTY_WHO } };
  setKnownBrowserMid('');
}

/** 统一解析 JSON / 12 列 TSV / Cookie 字符串 / 多行键值 */
function normalizeCookieInput(rawInput) {
  const raw = String(rawInput || '').trim();
  if (!raw) return '';
  const isJsonOrTsv = raw[0] === '[' || raw[0] === '{' || raw.includes('\t');
  const prepared = isJsonOrTsv ? raw : raw.replace(/\r?\n/g, '; ');
  const { fields } = parseCookieText(prepared);
  const keys = Object.keys(fields);
  if (keys.length) return sanitizeCookie(joinCookie(fields, keys));
  return sanitizeCookie(raw);
}

/** 启动期按 document.cookie DedeUserID 同步对齐 activeId */
export function syncActiveFromCookie() {
  const mid = readCookieMid();
  if (!mid) return { changed: false, borrowChanged: false };
  const borrowBefore = borrowAccountId();
  const res = syncActiveByMid(mid);
  if (!res.changed) return { changed: false, borrowChanged: false };
  const borrowAfter = borrowAccountId();
  const borrowChanged = borrowAfter !== borrowBefore;
  if (borrowChanged) {
    resetCache();
    pushConfig(liveConfig());
    syncLegacyMirror();
  }
  return { changed: true, borrowChanged, account: res.account };
}

/** 换借用源 / 换账号后，播放器侧的缓存与签名必须一起失效 */
function afterSwitch() {
  resetCache();
  invalidateMixinKey();
  pushConfig(liveConfig());
}

/* ------------------------------------------------------------------ *
 * 加入账号
 * ------------------------------------------------------------------ */

/** 保存账号并探测身份（探测失败仍保留 Cookie 便于用户查看或重探） */
export async function saveAccount(cookieInput, opts = {}) {
  const cookie = normalizeCookieInput(cookieInput);
  if (!cookie) return { ok: false, reason: 'empty', saved: false, isNew: false };

  const check = validateCookie(cookie);
  if (!check.ok) {
    // 连 SESSDATA 都没有的 Cookie 没有任何价值，直接拒绝，别让池子里堆垃圾
    return { ok: false, reason: 'incomplete', saved: false, isNew: false, problems: check.problems };
  }

  const added = addAccount(cookie, { label: opts.label || '' });
  if (!added.ok) return { ok: false, reason: added.reason, saved: false, isNew: false };

  invalidateMixinKey();
  const r = await probeIdentity(cookie, { adopt: false });
  let mergedDup = false;
  if (r.ok) {
    markProbed(added.id, r.account);
    mergedDup = dedupeAccountByMid(added.id);
    if (opts.label) renameAccount(added.id, opts.label);
  }
  invalidateBrowserWho();
  syncLegacyMirror();
  afterSwitch();
  return {
    ok: r.ok,
    reason: r.reason,
    account: r.account,
    saved: true,
    isNew: added.isNew && !mergedDup,
    id: added.id,
    strategy: r.strategy,
    aAccount: r.aAccount
  };
}

/** 仅验证，不保存（面板上的「仅验证」按钮） */
export async function testAccount(cookieInput) {
  const cookie = normalizeCookieInput(cookieInput);
  if (!cookie) return { ok: false, reason: 'empty' };
  const check = validateCookie(cookie);
  if (!check.ok) return { ok: false, reason: 'incomplete', problems: check.problems };
  return probeIdentity(cookie, { adopt: false });
}

/** 重探某个账号的会员状态（不传 id 则探当前借用源） */
export async function reprobe(id) {
  let targetId = id || borrowAccountId();
  const targetAcc = targetId ? byId(targetId) : null;
  const docMid = readCookieMid();
  let synced = false;
  let drifted = false;
  if (targetAcc && docMid && targetAcc.mid && String(targetAcc.mid) === docMid) {
    const syncRes = await syncBrowserSessionToPool().catch(() => null);
    if (syncRes && syncRes.synced && syncRes.id) {
      targetId = syncRes.id;
      synced = true;
    } else if (syncRes && syncRes.drifted) {
      drifted = true;
    }
  }
  const r = await probeAccount(targetId);
  if (synced) r.synced = true;
  if (drifted) r.drifted = true;
  if (r.ok) syncLegacyMirror();
  return r;
}

/** 串行节流重探池内全部账号，避免瞬时并发触发风控 */
export async function reprobeAll(onStep) {
  const syncRes = await syncBrowserSessionToPool().catch(() => null);
  const driftedId = syncRes && syncRes.drifted ? syncRes.accountId : '';
  const all = list();
  let okCount = 0;
  let failCount = 0;
  let driftedCount = 0;
  for (let i = 0; i < all.length; i++) {
    const acc = all[i];
    const isDrifted = !!driftedId && acc.id === driftedId;
    if (isDrifted) driftedCount++;
    const r = await probeAccount(acc.id);
    if (r.ok) okCount++;
    else failCount++;
    if (typeof onStep === 'function')
      onStep({ index: i + 1, total: all.length, ok: r.ok, drifted: isDrifted, account: acc });
    if (i < all.length - 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  syncLegacyMirror();
  afterSwitch();
  return { total: all.length, okCount, failCount, driftedCount };
}

/* ------------------------------------------------------------------ *
 * 启动期静默自愈
 * ------------------------------------------------------------------ */

/** 同一页面的自愈只跑一次：SPA 路由切换不重复触发，也不与用户手点的重探叠加 */
let autoProbePromise = null;

/** 启动期串行静默重探失效 / 未探测 / 过期的账号（绝不阻塞起播） */
export function autoReprobe() {
  if (autoProbePromise) return autoProbePromise;

  const targets = list().filter((a) => a && a.cookie && (a.invalid || needsProbe(a)));
  if (!targets.length) {
    // 空列表不锁死闸门，避免 document-start 时 GM 存储延迟导致后续不再自愈
    return Promise.resolve({ probed: 0, healed: 0, failed: 0 });
  }

  log.info(TEXT.startup.autoProbeBegin.replace('{n}', String(targets.length)));
  autoProbePromise = (async () => {
    let healed = 0;
    let failed = 0;
    const borrowBefore = borrowAccountId();
    for (let i = 0; i < targets.length; i++) {
      const before = targets[i];
      let ok = false;
      try {
        const r = await probeAccount(before.id);
        ok = !!r.ok;
      } catch (e) {
        ok = false;
        log.warn(TEXT.startup.autoProbeError, (e && e.message) || e);
      }
      if (ok) {
        const after = byId(before.id);
        if (after && !after.invalid && Number(after.vipStatus) === 1) healed++;
      } else {
        failed++;
      }
      if (i < targets.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
    // 借用源若变动（含探测成功但会员过期）必须清缓存，否则会继续供出旧号流
    const borrowAfter = borrowAccountId();
    if (healed > 0 || failed > 0 || borrowAfter !== borrowBefore) {
      syncLegacyMirror();
      // 仅清播放缓存，保留刚预热的 wbi 密钥
      resetCache();
      pushConfig(liveConfig());
      // 密钥被清掉的话立刻补回来，不等下一个请求
      ensureMixinKey().catch(() => {});
    }
    log.info(TEXT.startup.autoProbeDone.replace('{n}', String(healed)).replace('{m}', String(failed)));
    return { probed: targets.length, healed, failed };
  })();

  return autoProbePromise;
}

/** 测试用：清掉「只跑一次」的闸门 */
export function resetAutoProbeForTest() {
  autoProbePromise = null;
}

/* ------------------------------------------------------------------ *
 * 借用源
 * ------------------------------------------------------------------ */

/** 指定借用来源（传 null 恢复自动挑选），不改动浏览器登录态 */
export function useAsBorrowSource(id) {
  if (id && !byId(id)) return { ok: false, reason: 'notFound' };
  setBorrowId(id || null);
  afterSwitch();
  syncLegacyMirror();
  const r = resolveBorrow();
  return { ok: true, reason: r.reason, borrowId: r.account ? r.account.id : '' };
}

/** 恢复自动挑选 */
export function useAutoBorrowSource() {
  return useAsBorrowSource(null);
}

/* ------------------------------------------------------------------ *
 * 一键切号（改写浏览器登录态）
 * ------------------------------------------------------------------ */

/** 切换浏览器登录态（先算差集 → 写新 Cookie → 删残留 → 更新记录 → 刷新） */
export async function switchLoginTo(id) {
  const target = byId(id);
  if (!target) return { ok: false, reason: 'notFound', needReload: false, stale: [], written: [] };
  if (!canWriteCookies()) {
    return { ok: false, reason: 'unsupported', needReload: false, stale: [], written: [] };
  }
  // 缺 bili_jct 会导致切号后互动接口全报 -111，必须最先拦截
  const tgt = parseCookie(target.cookie);
  if (!tgt.bili_jct && !tgt['bili-jct']) {
    return { ok: false, reason: TEXT.notify.noCsrfWrite, needReload: false, stale: [], written: [] };
  }
  // 补齐 DedeUserID 避免切换后前端识别不到用户
  let cookieToApply = target.cookie;
  const parsed = parseCookie(cookieToApply);
  if (!parsed.DedeUserID && target.mid) {
    cookieToApply = `${cookieToApply}; DedeUserID=${target.mid}`;
  }

  const who = browserWhoCache.who;
  const curCookieMid = readCookieMid();
  const cacheStillValid = !(browserWhoCache.at > 0 && browserWhoCache.cookieMid && !curCookieMid);
  let isAlreadyInBrowser = curCookieMid
    ? curCookieMid === target.mid
    : cacheStillValid && !!who.mid && who.mid === target.mid;
  if (isAlreadyInBrowser && parsed.SESSDATA) {
    // 同一 mid 但池内已刷新了新 SESSDATA（例如重新扫码/粘贴新凭证）时，走完整切换流程以清理旧字段并刷新
    const bc = await readBrowserIdentityCookies();
    if (bc.hasSessdata && bc.fields.SESSDATA !== parsed.SESSDATA) {
      isAlreadyInBrowser = false;
    }
  }
  if (target.id === activeAccount()?.id && hasCookie() && isAlreadyInBrowser) {
    // 已经是当前身份且浏览器也确实是它，重新写一遍修复 Cookie，不必刷新
    const already = await applyAccount(cookieToApply, []);
    return {
      ok: already.ok,
      reason: already.ok ? TEXT.notify.switchAlready : already.reason,
      needReload: false,
      stale: [],
      written: already.written
    };
  }
  if (curCookieMid && curCookieMid !== target.mid) {
    await syncBrowserSessionToPool().catch(() => {});
  }
  // 切换前「已知存在」的字段：优先用当前登录账号记录（而非借用源）＋ 页面 document.cookie，
  // 避免「当前登录 A、借用 B」切到 C 时漏删 A 独有的 sid 等字段。
  const prevAcc = activeAccount();
  const before = presentIdentityKeys((prevAcc && prevAcc.cookie) || borrowCookie());
  const stale = staleKeysFor(cookieToApply, before);

  const applied = await applyAccount(cookieToApply, stale);
  if (!applied.ok) {
    return { ok: false, reason: applied.reason, needReload: false, stale, written: applied.written };
  }

  savePlaybackProgress();
  setActiveId(target.id);
  invalidateBrowserWho(); // 浏览器登录态刚变，30 秒缓存必须立刻作废
  afterSwitch();
  syncLegacyMirror();
  log.info(
    TEXT.notify.switchLogged + (target.uname || target.mid || target.id),
    '写入',
    applied.written.length,
    '个字段'
  );

  return {
    ok: true,
    reason: applied.reason,
    needReload: true,
    stale: applied.removed,
    written: applied.written
  };
}

/**
 * 软登出：清空浏览器本地持久化身份 Cookie，保留池内凭据与服务端会话。
 */
export async function softLogout() {
  await syncBrowserSessionToPool().catch(() => {});
  const result = await clearBrowserIdentityCookies();
  if (!result.ok) {
    return {
      ok: false,
      level: result.level,
      removed: result.removed || [],
      reason: result.reason || 'failed'
    };
  }
  browserWhoGen++;
  overviewAsyncInflight = null;
  browserWhoCache = { at: Date.now(), cookieMid: '', who: { ...EMPTY_WHO } };
  setKnownBrowserMid('');
  afterSwitch();
  syncLegacyMirror();
  log.info(TEXT.notify.softLogoutCleaned, result.removed);
  return { ok: true, level: result.level, removed: result.removed };
}

/* ------------------------------------------------------------------ *
 * 删除与重命名
 * ------------------------------------------------------------------ */

/** 仅移除池内记录，不动浏览器登录态 */
export function forgetAccount(id) {
  const acc = byId(id);
  if (!acc) return { ok: false, reason: 'notFound' };
  const wasBorrow = borrowAccountId() === id;
  const r = removeAccount(id);
  if (!r.ok) return r;
  invalidateBrowserWho();
  afterSwitch();
  syncLegacyMirror();
  return { ok: true, reason: '', wasBorrow };
}

/* ------------------------------------------------------------------ *
 * 面板用的只读视图
 * ------------------------------------------------------------------ */

function buildOverview(overrideBrowserMid) {
  const accounts = list();
  const active = activeAccount();
  const borrow = resolveBorrow();
  const borrowAcc = borrow.account;
  const cookieMid = readCookieMid();
  const cookieCsrf = readCookieCsrf();
  const curPoolAcc = cookieMid ? accounts.find((a) => a.mid && a.mid === cookieMid) : null;
  const credDrifted = detectCsrfDrift(curPoolAcc, cookieMid, cookieCsrf);
  const cacheStillValid = !(browserWhoCache.at > 0 && browserWhoCache.cookieMid && !cookieMid);
  const currentBrowserMid =
    overrideBrowserMid !== undefined
      ? String(overrideBrowserMid || '')
      : cookieMid || (cacheStillValid ? browserWhoCache.who.mid : '') || '';
  const rows = accounts.map((a) => ({
    id: a.id,
    label: a.label,
    uname: a.uname,
    face: a.face || '',
    mid: a.mid,
    vip: a.vipStatus === 1,
    vipDueDate: Number(a.vipDueDate) || 0,
    invalid: !!a.invalid,
    checkedAt: a.checkedAt,
    stale: needsProbe(a),
    isActive: !!currentBrowserMid && !!a.mid && a.mid === currentBrowserMid,
    isBorrow: !!borrowAcc && a.id === borrowAcc.id,
    credDrifted: !!(cookieMid && a.mid && a.mid === cookieMid && credDrifted)
  }));
  return {
    rows,
    activeId: active ? active.id : '',
    borrowId: borrowAcc ? borrowAcc.id : '',
    borrowMode: borrow.mode,
    borrowReason: borrow.reason,
    /** 借用源与当前身份不一致 —— 界面必须把这件事说出来，否则用户会困惑「我明明不是大会员」 */
    borrowedFromOther: !!active && !!borrowAcc && active.id !== borrowAcc.id,
    canWrite: canWriteCookies(),
    hasCsrf: !!getBCsrf(),
    effectiveMasked: hasCookie() ? maskSummary() : '',
    browserMid: currentBrowserMid,
    credDrifted
  };
}

/** 汇总面板只读视图（与代理共用同一套借用决策） */
export function overview() {
  return buildOverview(undefined);
}

/**
 * 若浏览器可读出与池内同 mid 账号的新鲜身份 Cookie（如官网重新登录或补齐 csrf/sid），
 * 自动把新凭据与最新身份回刷进池子，实现「浏览器已登录 → 池子」同步。
 */
function syncBrowserCredsIntoPool(acc, who, bc) {
  if (!acc || !who.mid) return { updated: false, id: acc ? acc.id : '' };
  const stored = parseCookie(acc.cookie);
  let targetId = acc.id;
  let changed = false;

  const canSyncCookie =
    bc &&
    bc.hasSessdata &&
    bc.fields &&
    (!bc.fields.DedeUserID || String(bc.fields.DedeUserID) === String(who.mid));

  if (canSyncCookie) {
    const sessChanged = bc.fields.SESSDATA !== stored.SESSDATA;
    const wouldDropCsrf = sessChanged && !bc.fields.bili_jct && !!stored.bili_jct && !acc.invalid;
    const fieldImproved = IDENTITY_COOKIE_KEYS.some((k) => bc.fields[k] && bc.fields[k] !== stored[k]);
    if (!wouldDropCsrf && (sessChanged || fieldImproved)) {
      // SESSDATA 换新时绝不沿用旧会话的 bili_jct / sid；相同 SESSDATA 时保留池内已有字段并补齐缺失项
      const merged = sessChanged ? { ...bc.fields } : { ...stored, ...bc.fields };
      if (!merged.DedeUserID) merged.DedeUserID = String(who.mid);
      const nextCookie = IDENTITY_COOKIE_KEYS.filter((k) => merged[k])
        .map((k) => `${k}=${merged[k]}`)
        .join('; ');
      const res = addAccount(nextCookie, {
        mid: who.mid,
        uname: who.uname,
        face: who.face,
        vipStatus: who.vipStatus,
        vipType: who.vipType,
        vipDueDate: who.vipDueDate
      });
      if (res.ok) {
        targetId = res.id;
        markProbed(res.id, who);
        changed = true;
      }
    } else if (!sessChanged && (acc.invalid || !acc.checkedAt || needsProbe(acc))) {
      // 同一份 SESSDATA 刚经 nav 证实已登录，清除失效标记或刷新探测时间（零额外请求）
      markProbed(acc.id, who);
      changed = true;
    }
  }

  if (!changed && !acc.invalid) {
    // 即使拿不到 HttpOnly SESSDATA，也在档案/会员状态确有变化时同步，且完全一致时零写入
    const unameDiff = !!who.uname && who.uname !== acc.uname;
    const faceDiff = !!who.face && who.face !== acc.face;
    const vipDiff = (who.vipStatus === 1 ? 1 : 0) !== (acc.vipStatus === 1 ? 1 : 0);
    const vipTypeDiff = Number(who.vipType) > 0 && Number(who.vipType) !== Number(acc.vipType || 0);
    const vipDueDiff = Number(who.vipDueDate) > 0 && Number(who.vipDueDate) !== Number(acc.vipDueDate || 0);
    if (unameDiff || faceDiff || vipDiff || vipTypeDiff || vipDueDiff) {
      markProbed(acc.id, who);
      changed = true;
    }
  }

  return { updated: changed, id: targetId };
}

/** 异步汇总浏览器当前登录号与池子的对齐关系 */
export function overviewAsync() {
  if (overviewAsyncInflight) return overviewAsyncInflight;
  const p = runOverviewAsync().finally(() => {
    if (overviewAsyncInflight === p) overviewAsyncInflight = null;
  });
  overviewAsyncInflight = p;
  return p;
}

async function runOverviewAsync() {
  const myGen = browserWhoGen;
  const cookieMidBefore = readCookieMid();
  const cookieChanged = browserWhoCache.at > 0 && cookieMidBefore !== browserWhoCache.cookieMid;
  if (Date.now() - browserWhoCache.at > BROWSER_ID_TTL_MS || cookieChanged) {
    const fetched = await identifyBrowserAccount();
    if (myGen !== browserWhoGen) {
      return overviewAsyncAfterSync(
        { ...EMPTY_WHO, mid: readCookieMid() },
        await readBrowserIdentityCookies()
      );
    }
    browserWhoCache = { at: Date.now(), cookieMid: readCookieMid(), who: fetched };
    setKnownBrowserMid(fetched.mid);
  }
  const who = browserWhoCache.who;
  const bc = await readBrowserIdentityCookies();
  if (myGen !== browserWhoGen) {
    return overviewAsyncAfterSync({ ...EMPTY_WHO, mid: readCookieMid() }, bc);
  }
  const o = buildOverview(who.mid);
  const acc = who.mid ? list().find((a) => a.mid && a.mid === who.mid) : null;

  // 仅在登录号命中池内时双向对齐 activeId；池外或登出不清空以免破坏借用链
  if (who.mid && acc) {
    const cookieMidNow = readCookieMid();
    if (cookieMidNow && cookieMidNow !== who.mid) {
      // 跨标签切号时缓存已过期，绝不回写旧号
      invalidateBrowserWho();
      return overviewAsyncAfterSync({ ...EMPTY_WHO, mid: cookieMidNow }, bc);
    }

    const borrowBeforeId = o.borrowId;
    const borrowBeforeCookie = borrowCookie();

    const syncedCred = syncBrowserCredsIntoPool(acc, who, bc);
    const targetId = syncedCred.id || acc.id;
    const curActive = activeAccount();
    const activeChanged = !curActive || curActive.id !== targetId;
    if (activeChanged) {
      setActiveId(targetId);
      log.info(TEXT.startup.activeSynced, who.uname || who.mid, TEXT.startup.activeSyncedInPool);
    }

    if (syncedCred.updated || activeChanged) {
      const borrowAfterId = borrowAccountId();
      const borrowAfterCookie = borrowCookie();
      if (borrowAfterId !== borrowBeforeId || borrowAfterCookie !== borrowBeforeCookie) {
        resetCache();
        pushConfig(liveConfig());
        syncLegacyMirror();
      }
    }
    return overviewAsyncAfterSync(who, bc);
  }

  return overviewAsyncAfterSync(who, bc);
}

/** 回写同步之后重新组装视图（避免递归，且保证 rows[].isActive 与 browserMid 内部完全一致） */
function overviewAsyncAfterSync(who, bc) {
  const o = buildOverview(who.mid);
  const row = who.mid ? o.rows.find((r) => r.mid && r.mid === who.mid) : null;
  return Object.assign(o, {
    browserMid: who.mid,
    browserUname: who.uname,
    browserFace: who.face || '',
    browserVip: who.vipStatus === 1,
    inPool: !!row,
    inPoolId: row ? row.id : '',
    inPoolBorrow: !!row && row.id === o.borrowId,
    canAutoImport: !!who.mid && !row && bc.hasSessdata,
    needsManualCopy: !!who.mid && !row && !bc.hasSessdata,
    browserMismatch: !!who.mid && !!o.activeId && !row
  });
}

/** 一键把浏览器当前登录账号加入池子（读不到 SESSDATA 时回报 needManualCopy） */
export async function importBrowserAccount() {
  const bc = await readBrowserIdentityCookies();
  if (!bc.hasSessdata) return { ok: false, reason: 'needManualCopy' };

  // 探测走 addAccount 的常规路径：入池 → 探 nav → 回写昵称与会员状态
  const r = await saveAccount(bc.cookie);
  if (!r.ok) return r;
  invalidateBrowserWho(); // 池子变了，重新认一次（现在它已在池中）
  return r;
}

/** 借用源 Cookie 的脱敏摘要（只给字段数与身份，绝不给完整值） */
function maskSummary() {
  const parsed = parseCookie(getEffectiveCookie());
  const s = parsed.SESSDATA || '';
  const n = Object.keys(parsed).length;
  if (!s) return TEXT.pool.borrowNoSessdata;
  return `mid=${parsed.DedeUserID || '?'} SESSDATA=${s.slice(0, 4)}***${s.slice(-3)} (${n} 项)`;
}

/** 面板的改名按钮直接转发到这里，保持 UI 只依赖 switcher */
export function renamePoolAccount(id, label) {
  return renameAccount(id, label);
}

/**
 * 扫码添加成功后的处理流程：
 *  1. 入池并探测身份（同 mid 已存在时就地刷新新凭证）；
 *  2. 同步写入浏览器当前登录态（与官方扫码登录体验对齐）；
 *  3. 切号后刷新配置并重置缓存。
 */
export async function saveAndApplyScannedAccount(cookieString) {
  const r = await saveAccount(cookieString);
  if (!r.ok) return r;
  const sw = await switchLoginTo(r.id);
  invalidateBrowserWho();
  return { ...r, switch: sw };
}

/** 导出账号池与设置为口令加密的 JSON 文本 */
export async function exportEncryptedBackup(password) {
  const active = activeAccount();
  const o = buildOverview(undefined);
  const lockedBorrow = o.borrowMode === 'manual' ? byId(o.borrowId) : null;
  const accounts = list().map((a) => ({
    cookie: a.cookie,
    label: a.label,
    mid: a.mid,
    uname: a.uname,
    face: a.face,
    vipStatus: a.vipStatus,
    vipType: a.vipType,
    vipDueDate: a.vipDueDate || 0,
    checkedAt: a.checkedAt
  }));
  const payload = {
    exportedAt: Date.now(),
    accounts,
    activeId: active ? active.id : '',
    activeMid: active ? active.mid || '' : '',
    borrowId: lockedBorrow ? lockedBorrow.id : '',
    borrowMid: lockedBorrow ? lockedBorrow.mid || '' : '',
    settings: {
      enabled: store.isEnabled(),
      borrowScope: store.getBorrowScope(),
      patchUi: store.isPatchUi(),
      softLogout: store.isSoftLogout(),
      prefetch: store.isPrefetch(),
      quickSwitch: store.isQuickSwitch(),
      quality: store.getQuality(),
      liveQn: store.getLiveQn(),
      region: store.getRegion(),
      codec: store.getCodec(),
      audioPref: store.getAudioPref(),
      cdnMode: store.getCdnMode(),
      preferCdn: store.isPreferCdn(),
      cleanUrl: store.isCleanUrl(),
      cleanVideo: store.isCleanVideo(),
      cleanLive: store.isCleanLive(),
      playerLayout: store.getPlayerLayout(),
      rememberSpeed: store.isRememberSpeed(),
      savedSpeed: store.getSavedSpeed(),
      playerHotkeys: store.isPlayerHotkeys(),
      noMiniPlayer: store.isNoMiniPlayer(),
      skipCharge: store.isSkipCharge(),
      autoNext: store.getAutoNext(),
      volumeBalance: store.getVolumeBalance(),
      showIpLocation: store.isShowIpLocation(),
      feedMode: store.getFeedMode()
    }
  };
  const text = await encryptBackup(payload, password);
  return { ok: true, count: accounts.length, text };
}

/** 解密并安全合并导入账号池（保留自定义备注与手动借用锁定） */
export async function importEncryptedBackup(rawText, password, opts = {}) {
  const payload = await decryptBackup(rawText, password);
  let added = 0;
  let updated = 0;
  const currentList = list();
  for (const item of payload.accounts) {
    if (!item || typeof item.cookie !== 'string') continue;
    const clean = sanitizeCookie(item.cookie);
    const sameExisting = currentList.find((a) => a.cookie === clean);
    const keepLocalMeta = sameExisting && Number(sameExisting.checkedAt || 0) > Number(item.checkedAt || 0);
    const res = addAccount(item.cookie, {
      label: item.label || '',
      mid: item.mid || '',
      uname: item.uname || '',
      face: item.face || '',
      vipStatus: keepLocalMeta ? undefined : item.vipStatus || 0,
      vipType: keepLocalMeta ? undefined : item.vipType || 0,
      vipDueDate: keepLocalMeta ? undefined : item.vipDueDate || 0,
      checkedAt: keepLocalMeta ? undefined : Number(item.checkedAt) || 0
    });
    if (!res.ok) continue;
    if (res.isNew) added++;
    else updated++;
  }
  const merged = list();
  if (payload.borrowId || payload.borrowMid) {
    const hitBorrow =
      (payload.borrowId && merged.find((a) => a.id === payload.borrowId)) ||
      (payload.borrowMid && merged.find((a) => a.mid && a.mid === String(payload.borrowMid)));
    if (hitBorrow) setBorrowId(hitBorrow.id);
  } else if (opts.applySettings && payload.borrowId === '' && !payload.borrowMid) {
    setBorrowId(null);
  }
  if (opts.applySettings && (payload.activeId || payload.activeMid)) {
    const hitActive =
      (payload.activeId && merged.find((a) => a.id === payload.activeId)) ||
      (payload.activeMid && merged.find((a) => a.mid && a.mid === String(payload.activeMid)));
    if (hitActive) setActiveId(hitActive.id);
  }
  if (opts.applySettings && payload.settings && typeof payload.settings === 'object') {
    const s = payload.settings;
    if (typeof s.enabled === 'boolean') store.setEnabled(s.enabled);
    if (typeof s.borrowScope === 'string' && BORROW_SCOPES.includes(s.borrowScope))
      store.setBorrowScope(s.borrowScope);
    if (typeof s.patchUi === 'boolean') store.setPatchUi(s.patchUi);
    if (typeof s.softLogout === 'boolean') store.setSoftLogout(s.softLogout);
    if (typeof s.prefetch === 'boolean') store.setPrefetch(s.prefetch);
    if (typeof s.quickSwitch === 'boolean') store.setQuickSwitch(s.quickSwitch);
    if (typeof s.quality === 'string' && Object.prototype.hasOwnProperty.call(QUALITY_PRESETS, s.quality))
      store.setQuality(s.quality);
    if (typeof s.liveQn === 'string' && Object.prototype.hasOwnProperty.call(LIVE_QN_PRESETS, s.liveQn))
      store.setLiveQn(s.liveQn);
    if (typeof s.region === 'string' && Object.prototype.hasOwnProperty.call(REGION_MODES, s.region))
      store.setRegion(s.region);
    if (typeof s.codec === 'string' && Object.prototype.hasOwnProperty.call(CODEC_PRESETS, s.codec))
      store.setCodec(s.codec);
    if (typeof s.audioPref === 'string' && AUDIO_PREFS.includes(s.audioPref)) store.setAudioPref(s.audioPref);
    if (typeof s.cdnMode === 'string' && CDN_MODES.includes(s.cdnMode)) store.setCdnMode(s.cdnMode);
    else if (typeof s.preferCdn === 'boolean') store.setPreferCdn(s.preferCdn);
    if (typeof s.cleanUrl === 'boolean') store.setCleanUrl(s.cleanUrl);
    if (typeof s.cleanVideo === 'boolean') store.setCleanVideo(s.cleanVideo);
    if (typeof s.cleanLive === 'boolean') store.setCleanLive(s.cleanLive);
    if (typeof s.playerLayout === 'string' && PLAYER_LAYOUTS.includes(s.playerLayout))
      store.setPlayerLayout(s.playerLayout);
    if (typeof s.rememberSpeed === 'boolean') store.setRememberSpeed(s.rememberSpeed);
    if (
      typeof s.savedSpeed === 'number' &&
      Number.isFinite(s.savedSpeed) &&
      s.savedSpeed >= 0.25 &&
      s.savedSpeed <= 4
    )
      store.setSavedSpeed(s.savedSpeed);
    if (typeof s.playerHotkeys === 'boolean') store.setPlayerHotkeys(s.playerHotkeys);
    if (typeof s.noMiniPlayer === 'boolean') store.setNoMiniPlayer(s.noMiniPlayer);
    if (typeof s.skipCharge === 'boolean') store.setSkipCharge(s.skipCharge);
    if (typeof s.autoNext === 'string' && AUTO_NEXT_MODES.includes(s.autoNext)) store.setAutoNext(s.autoNext);
    if (typeof s.volumeBalance === 'string' && VOLUME_BALANCE_MODES.includes(s.volumeBalance))
      store.setVolumeBalance(s.volumeBalance);
    if (typeof s.showIpLocation === 'boolean') store.setShowIpLocation(s.showIpLocation);
    if (typeof s.feedMode === 'string' && FEED_MODES.includes(s.feedMode)) store.setFeedMode(s.feedMode);
  }
  syncLegacyMirror();
  afterSwitch();
  invalidateBrowserWho();
  return { ok: true, added, updated, total: added + updated };
}
