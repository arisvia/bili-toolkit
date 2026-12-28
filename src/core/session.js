/** 借用会话：Cookie 统一取用、发送策略探测、wbi 密钥获取与身份探测。 */
import { STRATEGIES } from '../config.js';
import { store } from './store.js';
import {
  sanitizeCookie,
  parseCookie,
  backfillDeviceCookies,
  validateCookie,
  cookieFingerprint
} from './cookie.js';
import { httpRequest, parseJsonSafe } from './transport.js';
import { extractWbiKeys } from './wbi.js';
import { extractMidFromNav, extractVipFromNav } from './patch.js';
import { log } from './log.js';
import {
  borrowCookie,
  borrowAccountId,
  resolveBorrow,
  byId,
  markProbed,
  needsProbe,
  addAccount
} from './accounts.js';

const NAV_URL = 'https://api.bilibili.com/x/web-interface/nav';
const WBI_URL = 'https://api.bilibili.com/x/web-interface/wbi/img';

let cachedFingerprint = null;
let cachedFingerprintFor = '';

/** 当前生效 Cookie（池内借用源优先，退回旧版 b.cookie，并补齐设备字段） */
export function getEffectiveCookie() {
  const raw = borrowCookie() || store.getLegacyCookie();
  if (!raw) return '';
  const filled = backfillDeviceCookies(raw, document.cookie || '');
  // 指纹跟着实际来源走，否则切号后仍会返回上一个账号的指纹，缓存判断就全错了
  const src = borrowAccountId() || 'legacy';
  if (cachedFingerprint === null || cachedFingerprintFor !== src) {
    cachedFingerprint = cookieFingerprint(raw);
    cachedFingerprintFor = src;
  }
  return filled;
}

export function hasCookie() {
  return !!(borrowCookie() || store.getLegacyCookie());
}

/** 用户是否真的配置了有效 Cookie（UI 用来给明确提示，而不是等到播放才失败） */
export function cookieProblem() {
  const raw = borrowCookie() || store.getLegacyCookie();
  if (!raw) return '账号池为空，且没有旧的单账号设置';
  const v = validateCookie(sanitizeCookie(raw));
  return v.ok ? '' : v.problems.join('；');
}

/** 借用源的 bili_jct（番剧 OGV 接口的 csrf） */
export function getBCsrf() {
  const p = parseCookie(getEffectiveCookie());
  return p.bili_jct || p['bili-jct'] || '';
}

export function fingerprint() {
  if (cachedFingerprint === null) getEffectiveCookie();
  return cachedFingerprint;
}

/* ------------------------------------------------------------------ *
 * wbi 密钥
 * ------------------------------------------------------------------ */
let mixinKeyPromise = null;

function today() {
  // B 站 WBI 密钥按北京时间（UTC+8）零点轮换；用 UTC 会在北京时间 00:00~08:00 沿用前一天过期密钥
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

let knownBrowserMid = '';

/** 同步最近一次由 nav 识别到的浏览器登录 mid（在 document.cookie 缺 DedeUserID 时兜底判定同号） */
export function setKnownBrowserMid(mid) {
  knownBrowserMid = String(mid || '');
}

/** 借用号与浏览器当前登录号是否同 mid（同号改走原生 Cookie 罐） */
export function isBorrowSameAsBrowser() {
  const b = resolveBorrow();
  let borrowMid = b.account && b.account.mid ? String(b.account.mid) : '';
  if (!borrowMid) {
    try {
      const raw = borrowCookie() || store.getLegacyCookie();
      borrowMid = raw ? parseCookie(raw).DedeUserID || '' : '';
    } catch {}
  }
  if (!borrowMid) return false;
  let cookieMid = '';
  try {
    cookieMid = parseCookie((typeof document !== 'undefined' && document.cookie) || '').DedeUserID || '';
  } catch {}
  const browserMid = cookieMid || knownBrowserMid;
  return !!browserMid && browserMid === borrowMid;
}

/** 获取按天缓存的 mixinKey（nav 为主源，旧 wbi/img 兜底） */
export function ensureMixinKey() {
  const cached = store.getMixinKey();
  if (cached && cached.date === today() && cached.mixinKey) return Promise.resolve(cached.mixinKey);

  if (mixinKeyPromise) return mixinKeyPromise;

  const sameAsBrowser = isBorrowSameAsBrowser();
  const effCookie = sameAsBrowser ? '' : getEffectiveCookie();
  const strategyIdx = Math.max(0, store.getStrategy());
  const tryAnonNav = () =>
    httpRequest({
      method: 'GET',
      url: NAV_URL,
      headers: { Referer: 'https://www.bilibili.com/' },
      timeout: 8000,
      anonymous: true
    })
      .then((res) => {
        const keys = res.ok ? extractWbiKeys(parseJsonSafe(res.text)) : null;
        if (keys) return saveKeys(keys, 'nav-anon');
        return fetchWbiImgEndpoint(sameAsBrowser);
      })
      .catch(() => fetchWbiImgEndpoint(sameAsBrowser));

  mixinKeyPromise = httpRequest({
    method: 'GET',
    url: NAV_URL,
    headers: { Referer: 'https://www.bilibili.com/' },
    timeout: 10000,
    ...(sameAsBrowser ? {} : { cookie: effCookie || undefined, strategyIdx })
  })
    .then((res) => {
      const json = parseJsonSafe(res.text);
      const keys = json && extractWbiKeys(json);
      if (keys) return saveKeys(keys, 'nav');
      log.warn('nav 未取到 wbi 密钥，尝试匿名 nav 兜底');
      return tryAnonNav();
    })
    .catch((e) => {
      log.warn('获取 wbi 密钥异常：', e && e.message);
      return tryAnonNav();
    })
    .finally(() => {
      mixinKeyPromise = null;
    });

  return mixinKeyPromise;
}

function saveKeys(keys, via) {
  store.setMixinKey({ date: today(), mixinKey: keys.mixinKey, imgKey: keys.imgKey, subKey: keys.subKey });
  log.debug('wbi 密钥已更新（来源 ' + via + '）', keys.imgKey, keys.subKey);
  return keys.mixinKey;
}

/** 旧端点兜底（当前线上已 404，留着是为了形态再变时不至于彻底失联） */
async function fetchWbiImgEndpoint(sameAsBrowser = false) {
  const res = await httpRequest({
    method: 'GET',
    url: WBI_URL,
    headers: { Referer: 'https://www.bilibili.com/' },
    timeout: 8000,
    ...(sameAsBrowser
      ? {}
      : {
          cookie: getEffectiveCookie() || undefined,
          strategyIdx: Math.max(0, store.getStrategy())
        })
  });
  const keys = extractWbiKeys(parseJsonSafe(res.text));
  if (!keys) {
    log.warn(
      'wbi 密钥获取失败（nav=' +
        (!res.ok ? 'fail' : 'no-keys') +
        '，img端点=' +
        (res.ok ? 'no-keys' : 'http' + res.status) +
        '）。本次请求不抬高画质参数。'
    );
    return null;
  }
  return saveKeys(keys, 'wbi/img');
}

let sessionStrategyFallback = -1;

/** 强制下次重新拉取（用户点了「重新探测」或切换借用源） */
export function invalidateMixinKey() {
  sessionStrategyFallback = -1;
  store.setMixinKey(null);
}

/* ------------------------------------------------------------------ *
 * 身份探测
 * ------------------------------------------------------------------ */

/** 验证 Cookie 身份（adopt=false 时仅探测不入池） */
export async function probeIdentity(cookie, opts = {}) {
  const adopt = opts.adopt !== false;
  const raw = sanitizeCookie(cookie || borrowCookie() || store.getLegacyCookie());
  if (!raw) return { ok: false, reason: '尚未填写账号 Cookie' };

  const check = validateCookie(raw);
  if (!check.ok) return { ok: false, reason: 'Cookie 不完整：' + check.problems.join('；') };

  // 对照组：使用浏览器当前 Cookie（即页面真实登录的那个号）
  const aRes = await httpRequest({
    method: 'GET',
    url: NAV_URL,
    headers: { Referer: 'https://www.bilibili.com/' },
    timeout: 10000
  });
  const aAccount = aRes.ok ? extractMidFromNav(aRes.text) : { mid: '', uname: '', face: '' };

  // 待测与浏览器同号时 mid 相同属正常结果，但不持久化该发送策略
  const parsedRaw = parseCookie(raw);
  const isSameAsBrowser =
    (!!parsedRaw.SESSDATA && parsedRaw.SESSDATA === browserSessdata()) ||
    (!!parsedRaw.DedeUserID && !!aAccount.mid && String(parsedRaw.DedeUserID) === String(aAccount.mid));

  let sawALeak = false;
  for (let i = 0; i < STRATEGIES.length; i++) {
    const res = await httpRequest({
      method: 'GET',
      url: NAV_URL,
      headers: { Referer: 'https://www.bilibili.com/' },
      timeout: 10000,
      cookie: raw,
      strategyIdx: i
    });
    if (!res.ok) continue;
    const json = parseJsonSafe(res.text);
    if (!json || json.code !== 0 || !json.data) continue;

    const mid = String(json.data.mid ?? '');
    if (aAccount.mid && mid === aAccount.mid && !isSameAsBrowser) {
      // 返回的还是页面那个号，且待测 Cookie 确实是另一个号 → 这一种方式没送出去
      sawALeak = true;
      continue;
    }
    // 若待测 Cookie 就是当前浏览器登录号，返回该 mid 是自然的，
    // 但它不能证明「当前管理器具备指定 Cookie 的发送能力」。
    // 只有待测 Cookie 是另一个号、且服务端确实返回了新号 mid 时，
    // 才能证实该策略有效并持久化它。
    if (!isSameAsBrowser) store.setStrategy(i);
    const vip = extractVipFromNav(res.text);
    const account = {
      mid,
      uname: json.data.uname || '',
      face: json.data.face || '',
      vipStatus: vip.vipStatus,
      vipType: vip.vipType,
      vipDueDate: vip.vipDueDate || 0
    };

    if (adopt) {
      const added = addAccount(raw, account);
      if (added.ok) {
        markProbed(added.id, account);
        account.id = added.id;
      }
      mirrorLegacy(raw, account, isSameAsBrowser ? store.getStrategy() : i);
    }

    log.info(
      '账号验证通过：',
      account.uname,
      'mid=' + account.mid,
      '会员',
      account.vipStatus === 1 ? '大会员' : '非会员',
      '发送方式',
      i + 1
    );
    return {
      ok: true,
      reason: '',
      account,
      aAccount,
      strategy: isSameAsBrowser ? store.getStrategy() : i,
      id: account.id
    };
  }

  if (sawALeak) {
    return {
      ok: false,
      reason:
        '所有发送方式返回的都还是当前浏览器账号（' +
        (aAccount.uname || '未知') +
        '，mid=' +
        (aAccount.mid || '?') +
        '）。' +
        '请确认粘贴的是目标账号的 Cookie，且当前脚本管理器支持指定 Cookie（建议 Tampermonkey 4.18+）。'
    };
  }
  return {
    ok: false,
    reason:
      '账号 Cookie 未能通过验证（服务端返回未登录 / 校验失败）。' +
      '可能是 Cookie 已失效（SESSDATA 有有效期），或复制不完整。建议重新登录该账号后完整复制 Cookie 再试。'
  };
}

/** 镜像回旧版单账号键 */
function mirrorLegacy(cookie, account, strategy) {
  store.setLegacyCookie(cookie);
  store.setLegacyAccount({ ...account, at: Date.now(), strategy });
  store.setStrategy(strategy);
}

/** 镜像当前借用源到旧版键（空池时一并清空，避免下次启动误从旧键复活已删除账号） */
export function syncLegacyMirror() {
  const b = resolveBorrow();
  const acc = b.account;
  const cookie = acc ? acc.cookie : '';
  if (!acc || !cookie) {
    store.setLegacyCookie('');
    store.setLegacyAccount(null);
    return;
  }
  store.setLegacyCookie(cookie);
  store.setLegacyAccount({ ...acc, at: Date.now(), strategy: store.getStrategy() });
}

/** 运行时读取 document.cookie（不假设 HttpOnly 必然不可读） */
export function readBrowserCookie() {
  let raw = '';
  try {
    raw = document.cookie || '';
  } catch (e) {
    return { ok: false, cookie: '', hasSessdata: false, readable: [] };
  }
  const p = parseCookie(raw);
  const readable = Object.keys(p);
  return { ok: true, cookie: raw, hasSessdata: !!p.SESSDATA, readable };
}

/** 浏览器当前可见的 SESSDATA 原值；读不到时返回空串 */
function browserSessdata() {
  try {
    return parseCookie(document.cookie || '').SESSDATA || '';
  } catch (e) {
    return '';
  }
}

/** 通过 nav 识别浏览器当前登录账号身份（未登录时 mid 为空） */
export async function identifyBrowserAccount() {
  try {
    // 不传 cookie → transport 走「用浏览器当前 Cookie」分支，即浏览器真实登录的那个号
    const res = await httpRequest({
      method: 'GET',
      url: NAV_URL,
      headers: { Referer: 'https://www.bilibili.com/' },
      timeout: 8000
    });
    if (!res.ok) return { mid: '', uname: '', face: '', vipStatus: 0, vipType: 0, vipDueDate: 0 };
    const a = extractMidFromNav(res.text);
    const vip = extractVipFromNav(res.text);
    return {
      mid: a.mid,
      uname: a.uname,
      face: a.face || '',
      vipStatus: vip.vipStatus,
      vipType: vip.vipType,
      vipDueDate: vip.vipDueDate || 0
    };
  } catch (e) {
    return { mid: '', uname: '', face: '', vipStatus: 0, vipType: 0, vipDueDate: 0 };
  }
}

/** 原地重探池内账号（adopt:false 避免按 mid 去重误删其他条目） */
export async function probeAccount(id) {
  const targetId = id || borrowAccountId();
  const acc = targetId ? byId(targetId) : null;
  if (targetId && !acc) return { ok: false, reason: '账号不存在' };

  const r = await probeIdentity(acc ? acc.cookie : undefined, { adopt: false });
  if (r.ok && targetId) {
    markProbed(targetId, r.account);
    r.id = targetId;
  }
  return r;
}

/** 当前使用的发送策略；未探测过时先探测一次 */
export async function resolveStrategy() {
  const saved = store.getStrategy();
  if (saved >= 0 && saved < STRATEGIES.length) return saved;
  if (sessionStrategyFallback >= 0 && sessionStrategyFallback < STRATEGIES.length) {
    return sessionStrategyFallback;
  }
  if (!hasCookie()) return 0;
  const probe = await probeIdentity(undefined, { adopt: false });
  const picked = probe.ok && probe.strategy >= 0 && probe.strategy < STRATEGIES.length ? probe.strategy : 0;
  // 若待测号恰为当前浏览器号（isSameAsBrowser）导致策略未持久化，本会话内记住回落下标，
  // 避免每次 playurl 都先发两次 nav 探测。
  if (probe.ok && store.getStrategy() < 0) sessionStrategyFallback = picked;
  return picked;
}

export function strategyLabel(idx) {
  const s = STRATEGIES[idx];
  return s ? `方式 ${idx + 1}：${s.label}` : '未探测';
}

/** 校验 Cookie 是否满足基本要求（UI 用；区分「必需缺失」与「建议补齐」） */
export function quickCheck() {
  const raw = borrowCookie() || store.getLegacyCookie();
  if (!raw) return { ok: false, msg: '未设置' };
  const v = validateCookie(sanitizeCookie(raw));
  if (!v.ok) return { ok: false, msg: v.problems.join('；') };
  if (v.warnings.length) {
    return {
      ok: true,
      warn: v.warnings.join('\n'),
      msg: '可用，但建议补齐：' + v.warnings[0] + (v.warnings.length > 1 ? ` 等 ${v.warnings.length} 项` : '')
    };
  }
  return { ok: true, msg: '字段完整' };
}

export { needsProbe };
