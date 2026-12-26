/**
 * 浏览器 Cookie 改写 —— 把账号池里的某个账号真正设为浏览器登录态。
 *
 * 为什么需要这个模块：用户脚本不能读 document.cookie 里的 SESSDATA（HttpOnly），
 * 但**能写** —— GM_setCookie / GM.cookie.set 是管理器的特权能力。
 * 于是「一键切换登录态」成立：把目标账号的身份字段写进浏览器，刷新后浏览器就是那个号。
 *
 * 三条硬约束，都来自实测与安全边界，破坏其中任何一条都会出线上故障：
 *
 *   1. **整组换，不换半个。** SESSDATA / bili_jct / sid / DedeUserID 必须同时换成同一个账号的值。
 *      只换 SESSDATA 会得到「B 的登录态 + A 的 csrf」，番剧 OGV 静默失败（code=0 但没有视频）。
 *   2. **删除也要删。** 旧账号独有的字段必须显式删除，否则会残留在浏览器里继续生效。
 *   3. **HttpOnly 属性要跟着走，但 bili_jct 必须可读。** SESSDATA 优先写成 HttpOnly；
 *      但部分管理器（实测 Violentmonkey 2.50.0 未开「允许访问 HttpOnly Cookie」时）
 *      会**静默丢弃**带 `httpOnly: true` 的写入，接口却回报成功。此时必须退回非 HttpOnly
 *      写入，否则切号只换了 bili_jct/DedeUserID，SESSDATA 还是旧号，刷新后整组被服务端重置。
 *      bili_jct 写成 HttpOnly 会让前端拿不到 csrf，投币 / 点赞 / 评论一律 -111。
 *
 * 能力探测：不同管理器提供的 API 名字不一样（GM.cookie.* 优先，退回 GM_setCookie）。
 * 两者都没有时如实报告不可用 —— 不能假装成功，也不能拿别的方式糊弄过去。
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

/**
 * 异步读取浏览器当前可见的身份 Cookie（优先 GM.cookie.list，再以 document.cookie 补齐）。
 *
 * 在支持读取 HttpOnly 的管理器（Tampermonkey beta / Violentmonkey / ScriptCat）下，
 * 可拿到包含 SESSDATA 在内的完整身份字段，用于「一键加入池子」与「浏览器 → 池子凭据同步」。
 * 管理器不支持或未授予 HttpOnly 权限时，安全退回 document.cookie，绝不伪造字段。
 */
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

/*
 * 关键细节：`GM.cookie.set()` 返回 Promise，同时**也**接受 callback；
 * 但 Violentmonkey 的实现只在 Promise 形态下回调。
 * 所以必须看返回值而不是「我传了 callback 就会有人调」——
 * 只等 callback 会让请求永远悬着，切号界面就一直卡在「正在改写」。
 */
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

/**
 * GM_setCookie 的签名是 (cookieString, details, callback) 或 (cookieString, callback)，
 * 且 details 里没有 domain 时默认当前页域名 —— 必须显式给 .bilibili.com，
 * 否则只会写到当前页（www.bilibili.com）的 host-only Cookie 上，api. 域拿不到。
 */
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

  // 计算持久有效期：B 站官方凭证生命周期通常为 180 天。
  // 若 Cookie 写入时不带 expirationDate / Max-Age，浏览器会默认将其标记为 Session Cookie，
  // 导致用户关闭浏览器后再打开时会话凭据被浏览器全部清空并变成未登录状态。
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

/**
 * 浏览器里当前实际存在哪些身份字段。
 *
 * 两个来源都要看，因为它们覆盖不同情况：
 *   · document.cookie —— 拿不到 HttpOnly，但能证明 DedeUserID / buvid* 在
 *   · GM.cookie.list   —— 非 beta 上也读不到 HttpOnly，但能证明其余字段在
 * 合起来仍可能漏（SESSDATA / bili_jct / sid 在两者里都不可见），
 * 所以这里的结果只是「已知存在」，真正的差集还要并上池内记录的旧账号 Cookie。
 */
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

// 已删除 listBrowserCookies() 与 browserAccountMid()：
// 前者走 GM.cookie.list（TM 文档说 HttpOnly 只在 beta 可读），后者拿它的结果去认 mid。
// 两者都没被调用 —— 「浏览器当前登录的是谁」后来改用 nav 返回的 mid + nickname 判断，
// 那条路不依赖读不读得到 HttpOnly（见 findings §7、§17），覆盖面更广也更能实测。
// 保留这段只会让人以为「beta 上自动识别会更准」，其实那条分支从来没跑过。
