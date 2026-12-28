/**
 * 浏览器 Cookie 改写：整组切换身份字段并清理残留；仅 SESSDATA 设 HttpOnly（写入失败回退非 HttpOnly），
 * bili_jct 必须保留给前端读取作 CSRF，否则 POST 全报 -111。
 */
import { IDENTITY_COOKIE_KEYS, SESSION_CLEAR_COOKIE_KEYS, HTTP_ONLY_COOKIE_KEYS } from '../config.js';
import { parseCookie } from './cookie.js';
import { TEXT } from './text.js';
import { log } from './log.js';

const COOKIE_DOMAIN = '.bilibili.com';
const COOKIE_PATH = '/';

/**
 * 支持层级：
 *   2 = GM.cookie.*  —— 有独立的 delete，能精确删掉旧号残留字段
 *   1 = 仅 GM_setCookie —— 只能覆盖写；删除靠「写一个过期时间」等价实现
 *   0 = 都没有       —— 切号整体不可用
 */
export function getCookieApi() {
  try {
    if (typeof GM !== 'undefined' && GM && GM.cookie && typeof GM.cookie.set === 'function') {
      return GM.cookie;
    }
  } catch (e) {}
  try {
    if (typeof GM_cookie !== 'undefined' && GM_cookie && typeof GM_cookie.set === 'function') {
      return GM_cookie;
    }
  } catch (e) {}
  return null;
}

function apiLevel() {
  if (getCookieApi()) return 2;
  if (typeof GM_setCookie === 'function') return 1;
  return 0;
}

/** 能否改写浏览器登录态 */
export function canWriteCookies() {
  return apiLevel() > 0;
}

/**
 * 归一化 GM.cookie.list / GM_cookie.list（同时兼容 Promise 与 callback 两种签名）。
 * 返回 Cookie 数组；接口不存在或报错时返回 null。
 */
function gmCookieList(details) {
  const api = getCookieApi();
  if (!api || typeof api.list !== 'function') return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const done = (cookies, err) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(!err && Array.isArray(cookies) ? cookies : null);
    };
    timer = setTimeout(() => done(null, new Error('timeout')), 3000);
    if (timer && typeof timer.unref === 'function') timer.unref();
    try {
      const p = api.list(details, done);
      if (Array.isArray(p)) {
        done(p, null);
      } else if (p && typeof p.then === 'function') {
        p.then(
          (res) => done(res, null),
          (e) => done(null, e)
        );
      }
    } catch (e) {
      done(null, e);
    }
  });
}

function pickPreferredCookie(list, name) {
  if (!Array.isArray(list)) return null;
  let fallback = null;
  for (const c of list) {
    if (!c || c.name !== name || !c.value) continue;
    const dom = String(c.domain || '').toLowerCase();
    if (dom === COOKIE_DOMAIN || dom === 'bilibili.com') return c;
    if (!fallback) fallback = c;
  }
  return fallback;
}

async function readSessdata() {
  const list = await gmCookieList({
    url: 'https://www.bilibili.com/',
    name: 'SESSDATA'
  });
  if (list === null) return { supported: false, value: null };
  const hit = pickPreferredCookie(list, 'SESSDATA');
  return { supported: true, value: hit ? hit.value : null };
}

/** 读取浏览器可见身份 Cookie（GM.cookie.list 优先，退回 document.cookie） */
export async function readBrowserIdentityCookies() {
  const fields = {};
  let fromManager = false;

  const collectFromList = (list) => {
    if (!Array.isArray(list)) return;
    for (const key of IDENTITY_COOKIE_KEYS) {
      if (fields[key]) continue;
      const hit = pickPreferredCookie(list, key);
      if (hit && hit.value) {
        fields[key] = String(hit.value).trim();
        if (key === 'SESSDATA') fromManager = true;
      }
    }
  };

  const list = await gmCookieList({ url: 'https://www.bilibili.com/' });
  collectFromList(list);
  // 部分管理器仅在当前域无 url 参数时返回当前站点 Cookie；若上面未取到 SESSDATA 再补查一次
  if (!fields.SESSDATA && list !== null && !list.length) {
    collectFromList(await gmCookieList({}));
  }

  let docRaw = '';
  try {
    docRaw = (typeof document !== 'undefined' && document.cookie) || '';
  } catch (e) {}
  if (docRaw) {
    const docParsed = parseCookie(docRaw);
    for (const key of IDENTITY_COOKIE_KEYS) {
      if (!fields[key] && docParsed[key]) fields[key] = docParsed[key];
    }
    if (!fields.bili_jct && docParsed['bili-jct']) fields.bili_jct = docParsed['bili-jct'];
  }

  const keys = IDENTITY_COOKIE_KEYS.filter((k) => !!fields[k]);
  const cookie = keys.map((k) => `${k}=${fields[k]}`).join('; ');
  return {
    ok: true,
    cookie,
    hasSessdata: !!fields.SESSDATA,
    fields,
    readable: keys,
    fromManager
  };
}

/* ------------------------------------------------------------------ *
 * 底层调用（两种 API 形态都归一化成 Promise）
 * ------------------------------------------------------------------ */

// 兼容 Promise 与 callback 两种签名（Violentmonkey 仅走 Promise）
function gmCookieSet(details) {
  const api = getCookieApi();
  if (!api) return Promise.reject(new Error('no-cookie-api'));
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (err) => {
      if (settled) return;
      settled = true;
      // 成功时回调不带参数或传 undefined，都算成功
      if (err === undefined || err === null || err === false) resolve();
      else reject(new Error(String(err)));
    };
    try {
      const p = api.set(details, done);
      if (p && typeof p.then === 'function') p.then(() => done(), done);
    } catch (e) {
      reject(e);
    }
  });
}

function gmCookieDelete(details) {
  const api = getCookieApi();
  if (!api) return Promise.reject(new Error('no-cookie-api'));
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (err) => {
      if (settled) return;
      settled = true;
      if (err === undefined || err === null || err === false) resolve();
      else reject(new Error(String(err)));
    };
    try {
      const p = api.delete(details, done);
      if (p && typeof p.then === 'function') p.then(() => done(), done);
    } catch (e) {
      reject(e);
    }
  });
}

/** GM_setCookie 必须显式指定 .bilibili.com，否则只会写成 host-only */
function gmSetCookie(cookieString, details) {
  return new Promise((resolve, reject) => {
    try {
      GM_setCookie(cookieString, details, (err) => {
        // 某些实现成功时回调不带参数，传 undefined 视为成功
        if (err) reject(new Error(String(err)));
        else resolve();
      });
    } catch (e) {
      reject(e);
    }
  });
}

/** 用「过期时间设为过去」的方式删除（兼容只有 set 没有 delete 的实现） */
function gmSetCookieExpired(name, domain, path) {
  return new Promise((resolve, reject) => {
    const details = { domain, path, expirationDate: Math.floor(Date.now() / 1000) - 3600 };
    try {
      if (typeof GM_setCookie === 'function') {
        GM_setCookie(name + '=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT', details, (err) =>
          err ? reject(new Error(String(err))) : resolve()
        );
        return;
      }
    } catch (e) {
      reject(e);
    }
    reject(new Error('no-api'));
  });
}

/* ------------------------------------------------------------------ *
 * 对外接口
 * ------------------------------------------------------------------ */

/**
 * 把某个账号的 Cookie 写进浏览器。
 *
 * @param {string} cookieString 该账号的完整 Cookie
 * @param {string[]} staleKeys  旧账号独有、需要删掉的字段名
 * @returns {Promise<{ok:boolean, level:number, written:string[], removed:string[], reason:string}>}
 */
export async function applyAccount(cookieString, staleKeys = []) {
  const level = apiLevel();
  if (!level) {
    return { ok: false, level, written: [], removed: [], reason: TEXT.notify.cookieApiMissing };
  }

  const target = parseCookie(cookieString);
  if (!target.SESSDATA) {
    return { ok: false, level, written: [], removed: [], reason: TEXT.notify.noSessdataWrite };
  }

  const written = [];
  const errors = [];

  // 默认 180 天持久有效期，避免写成 Session Cookie 关浏览器丢失
  const nowSec = Math.floor(Date.now() / 1000);
  const DEFAULT_TTL_SEC = 180 * 24 * 3600; // 180 天持久有效期 (秒)
  const exp = nowSec + DEFAULT_TTL_SEC;
  const maxAge = DEFAULT_TTL_SEC;
  const expiresUtc = new Date(exp * 1000).toUTCString();

  const buildCookieDetails = (key, value, httpOnly) => {
    const details = {
      url: 'https://www.bilibili.com/',
      name: key,
      value,
      domain: COOKIE_DOMAIN,
      path: COOKIE_PATH,
      secure: true,
      expirationDate: exp
    };
    if (httpOnly) details.httpOnly = true;
    return details;
  };

  // 写入 .bilibili.com 前，先清理同名的 host-only Cookie（如 www.bilibili.com 或当前子域），
  // 否则 RFC 6265 下 host-only 旧值会与 .bilibili.com 新值并存并遮蔽登录态。
  if (level >= 2) {
    const queryUrls = ['https://www.bilibili.com/'];
    try {
      if (
        typeof location !== 'undefined' &&
        typeof location.hostname === 'string' &&
        /\.bilibili\.com$/i.test(location.hostname) &&
        location.hostname !== 'www.bilibili.com' &&
        location.hostname !== 'passport.bilibili.com'
      ) {
        queryUrls.push(`https://${location.hostname}/`);
      }
    } catch (e) {}
    for (const qUrl of queryUrls) {
      const existingList = await gmCookieList({ url: qUrl });
      if (!Array.isArray(existingList)) continue;
      for (const c of existingList) {
        if (!c || !IDENTITY_COOKIE_KEYS.includes(c.name) || target[c.name] === undefined) continue;
        const dom = String(c.domain || '').toLowerCase();
        if (c.hostOnly || (dom && dom !== COOKIE_DOMAIN && dom !== 'bilibili.com')) {
          await gmCookieDelete({
            name: c.name,
            domain: c.domain || new URL(qUrl).hostname,
            url: `https://${dom || new URL(qUrl).hostname}/`
          }).catch(() => {});
        }
      }
    }
  }

  for (const key of IDENTITY_COOKIE_KEYS) {
    const value = target[key];
    if (value === undefined) continue; // 目标账号没有这个字段，不该凭空造一个
    try {
      if (level >= 2) {
        await gmCookieSet(buildCookieDetails(key, value, HTTP_ONLY_COOKIE_KEYS.has(key)));
      } else {
        const parts = [
          `${key}=${value}`,
          `path=${COOKIE_PATH}`,
          `domain=${COOKIE_DOMAIN}`,
          'secure',
          `Max-Age=${maxAge}`,
          `Expires=${expiresUtc}`
        ];
        if (HTTP_ONLY_COOKIE_KEYS.has(key)) parts.push('httponly');
        await gmSetCookie(parts.join('; '), {
          domain: COOKIE_DOMAIN,
          path: COOKIE_PATH,
          expirationDate: exp
        });
      }
      if (
        !HTTP_ONLY_COOKIE_KEYS.has(key) &&
        typeof document !== 'undefined' &&
        typeof document.cookie === 'string'
      ) {
        try {
          document.cookie = `${key}=${value}; path=${COOKIE_PATH}; domain=${COOKIE_DOMAIN}; max-age=${maxAge}; expires=${expiresUtc}; secure`;
        } catch (e) {}
      }
      written.push(key);
    } catch (e) {
      errors.push(key + ': ' + (e && e.message));
      log.warn('写入 Cookie 失败', key, e && e.message);
    }
  }

  // 部分管理器（如 Violentmonkey 未授予 HttpOnly 权限时）对 HttpOnly 写入会「假成功」：
  // Promise 正常 resolve 但实际 Cookie 未变更。写入后读回校验，若不一致自动退回非 HttpOnly 重试一次。
  if (level >= 2 && written.includes('SESSDATA')) {
    let sess = await readSessdata();
    if (sess.supported && sess.value !== target.SESSDATA) {
      try {
        await gmCookieSet(buildCookieDetails('SESSDATA', target.SESSDATA, false));
        sess = await readSessdata();
      } catch (e) {
        errors.push('SESSDATA(fallback): ' + (e && e.message));
      }
    }
    if (sess.supported && sess.value !== target.SESSDATA) {
      written.splice(written.indexOf('SESSDATA'), 1);
      errors.push('SESSDATA: 写入后读回不一致');
    }
  }

  // 登录态没写成功就没有「切换」可言，直接失败，不要继续删东西
  if (!written.includes('SESSDATA')) {
    return {
      ok: false,
      level,
      written,
      removed: [],
      reason: 'SESSDATA ' + TEXT.notify.fieldFail + (errors.join('；') || '未知原因')
    };
  }

  const removed = [];
  if (staleKeys.length) {
    for (const key of staleKeys) {
      if (!SESSION_CLEAR_COOKIE_KEYS.includes(key) && target[key] !== undefined) continue; // 目标账号本来就有，不删（sid 等会话字段例外）
      try {
        if (level >= 2) {
          await gmCookieDelete({ name: key, url: 'https://www.bilibili.com/' });
          await gmCookieDelete({ name: key, domain: COOKIE_DOMAIN, url: 'https://www.bilibili.com/' }).catch(
            () => {}
          );
          await gmCookieDelete({
            name: key,
            domain: 'www.bilibili.com',
            url: 'https://www.bilibili.com/'
          }).catch(() => {});
        } else {
          await gmSetCookieExpired(key, COOKIE_DOMAIN, COOKIE_PATH);
        }
        if (typeof document !== 'undefined' && typeof document.cookie === 'string') {
          try {
            document.cookie = `${key}=; path=${COOKIE_PATH}; domain=${COOKIE_DOMAIN}; max-age=0; expires=Thu, 01 Jan 1970 00:00:00 GMT`;
          } catch (e) {}
        }
        removed.push(key);
      } catch (e) {
        log.warn('删除旧 Cookie 失败', key, e && e.message);
      }
    }
  }

  return {
    ok: true,
    level,
    written,
    removed,
    reason: errors.length ? TEXT.notify.fieldsFailed + errors.join('；') : ''
  };
}

/**
 * 彻底清空浏览器本地持久化的身份 Cookie（SESSDATA / bili_jct / DedeUserID / sid）。
 * 用于软登出保活，不碰设备字段（buvid* 等）。
 */
export async function clearBrowserIdentityCookies() {
  const level = apiLevel();
  if (!level) {
    return { ok: false, level, removed: [], reason: TEXT.notify.cookieApiMissing };
  }
  const curHost =
    typeof location !== 'undefined' &&
    typeof location.hostname === 'string' &&
    /\.bilibili\.com$/i.test(location.hostname) &&
    location.hostname !== 'www.bilibili.com' &&
    location.hostname !== 'passport.bilibili.com'
      ? location.hostname
      : '';
  const removed = [];
  const errors = [];
  for (const key of [...IDENTITY_COOKIE_KEYS, ...SESSION_CLEAR_COOKIE_KEYS]) {
    try {
      if (level >= 2) {
        await gmCookieDelete({ name: key, url: 'https://www.bilibili.com/' });
        await gmCookieDelete({ name: key, domain: COOKIE_DOMAIN, url: 'https://www.bilibili.com/' }).catch(
          () => {}
        );
        await gmCookieDelete({
          name: key,
          domain: 'www.bilibili.com',
          url: 'https://www.bilibili.com/'
        }).catch(() => {});
        await gmCookieDelete({
          name: key,
          domain: 'passport.bilibili.com',
          url: 'https://passport.bilibili.com/'
        }).catch(() => {});
        if (curHost) {
          await gmCookieDelete({
            name: key,
            domain: curHost,
            url: `https://${curHost}/`
          }).catch(() => {});
        }
      } else if (level === 1) {
        await gmSetCookieExpired(key, COOKIE_DOMAIN, COOKIE_PATH);
        await gmSetCookieExpired(key, 'www.bilibili.com', COOKIE_PATH).catch(() => {});
        if (curHost) await gmSetCookieExpired(key, curHost, COOKIE_PATH).catch(() => {});
      }
      if (typeof document !== 'undefined' && typeof document.cookie === 'string') {
        try {
          document.cookie = `${key}=; path=${COOKIE_PATH}; domain=${COOKIE_DOMAIN}; max-age=0; expires=Thu, 01 Jan 1970 00:00:00 GMT`;
          document.cookie = `${key}=; path=${COOKIE_PATH}; domain=www.bilibili.com; max-age=0; expires=Thu, 01 Jan 1970 00:00:00 GMT`;
          document.cookie = `${key}=; path=${COOKIE_PATH}; max-age=0; expires=Thu, 01 Jan 1970 00:00:00 GMT`;
        } catch (e) {}
      }
      removed.push(key);
    } catch (e) {
      errors.push(key + ': ' + (e && e.message));
      log.warn('清空 Cookie 失败', key, e && e.message);
    }
  }
  let ok = removed.includes('SESSDATA');
  // 与写入校验对称：部分管理器在未授予 HttpOnly 权限时会静默忽略 delete 却不抛错。
  // 软登出若没真正删掉 SESSDATA 绝不能回报 ok=true，必须放行原生退出流程。
  if (level >= 2 && ok) {
    const check = await readSessdata();
    if (check.supported && check.value) {
      ok = false;
      errors.push('SESSDATA: 删除后仍存在');
      log.warn('软登出校验失败：SESSDATA 仍存在于管理器 Cookie jar 中');
    }
  }
  return { ok, level, removed, errors, reason: errors.join('；') };
}

/** 汇总已知存在的身份字段与需清理的会话字段 */
export function presentIdentityKeys(extraCookie) {
  const names = new Set();
  const add = (cookieText) => {
    const p = parseCookie(cookieText);
    for (const k of Object.keys(p)) {
      if (IDENTITY_COOKIE_KEYS.includes(k) || SESSION_CLEAR_COOKIE_KEYS.includes(k)) names.add(k);
    }
  };
  add(extraCookie || '');
  add((typeof document !== 'undefined' && document.cookie) || '');
  return names;
}

/**
 * 判断切换后还需要删哪些字段：目标账号没有、而浏览器里有的身份字段，
 * 以及切号时需强制清理的会话字段（如 sid）。纯计算，不碰浏览器。
 *
 * @param {string} targetCookie 目标账号的 Cookie
 * @param {Set<string>|Iterable<string>} presentKeys 已知存在的字段名
 */
export function staleKeysFor(targetCookie, presentKeys) {
  const target = parseCookie(targetCookie);
  const stale = [];
  for (const key of IDENTITY_COOKIE_KEYS) {
    if (!presentKeys || !presentKeys.has(key)) continue; // 浏览器里没有，无需删
    if (target[key] !== undefined) continue; // 目标账号有，会被覆盖写
    stale.push(key);
  }
  for (const key of SESSION_CLEAR_COOKIE_KEYS) {
    stale.push(key);
  }
  return stale;
}
