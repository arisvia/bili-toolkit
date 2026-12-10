/**
 * 账号操作的编排层 —— 面板与菜单只调这里，不直接碰 store / GM API。
 *
 * 每一类操作都有「必须一起做的事」，散在 UI 里最容易漏：
 *   · 换借用源 → 清播放缓存 + 重签 wbi 密钥 + 通知钩子更新配置
 *   · 切登录态 → 先删旧账号独有字段，再写新账号，最后刷新页面
 *   · 探测身份 → 结果写回池子，同时镜像回旧版键
 * 这层就是把这些不漏。
 */
import { sanitizeCookie, validateCookie, parseCookie } from './cookie.js';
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
  readBrowserCookie,
  getEffectiveCookie,
  getBCsrf,
  hasCookie,
  needsProbe
} from './session.js';

import {
  addAccount,
  removeAccount,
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
  clearBrowserIdentityCookies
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
let browserWhoCache = { at: 0, who: { mid: '', uname: '', vipStatus: 0 } };

export function invalidateBrowserWho() {
  browserWhoCache = { at: 0, who: { mid: '', uname: '', vipStatus: 0 } };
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

/**
 * 保存一个账号（粘贴的 Cookie），并探测身份。
 * 探测失败也保留 Cookie —— 保留比丢弃好：用户能看到「已保存但验证失败」，
 * 而不是刚粘贴就没了还得重新从 DevTools 复制。
 *
 * @returns {Promise<{ok:boolean, reason:string, account?:object, saved:boolean, isNew:boolean}>}
 */
export async function saveAccount(cookieInput, opts = {}) {
  const cookie = sanitizeCookie(cookieInput);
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
  if (r.ok) {
    markProbed(added.id, r.account);
    if (opts.label) renameAccount(added.id, opts.label);
  }
  syncLegacyMirror();
  afterSwitch();
  return {
    ok: r.ok,
    reason: r.reason,
    account: r.account,
    saved: true,
    isNew: added.isNew,
    id: added.id,
    strategy: r.strategy,
    aAccount: r.aAccount
  };
}

/** 仅验证，不保存（面板上的「仅验证」按钮） */
export async function testAccount(cookieInput) {
  const cookie = sanitizeCookie(cookieInput);
  if (!cookie) return { ok: false, reason: 'empty' };
  const check = validateCookie(cookie);
  if (!check.ok) return { ok: false, reason: 'incomplete', problems: check.problems };
  return probeIdentity(cookie, { adopt: false });
}

/** 重探某个账号的会员状态（不传 id 则探当前借用源） */
export async function reprobe(id) {
  const r = await probeAccount(id);
  if (r.ok) syncLegacyMirror();
  return r;
}

/** 串行节流重探池内全部账号，避免瞬时并发触发风控 */
export async function reprobeAll(onStep) {
  const all = list();
  let okCount = 0;
  let failCount = 0;
  for (let i = 0; i < all.length; i++) {
    const acc = all[i];
    const r = await probeAccount(acc.id);
    if (r.ok) okCount++;
    else failCount++;
    if (typeof onStep === 'function') onStep({ index: i + 1, total: all.length, ok: r.ok, account: acc });
    if (i < all.length - 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  syncLegacyMirror();
  afterSwitch();
  return { total: all.length, okCount, failCount };
}

/* ------------------------------------------------------------------ *
 * 启动期静默自愈
 * ------------------------------------------------------------------ */

/** 同一页面的自愈只跑一次：SPA 路由切换不重复触发，也不与用户手点的重探叠加 */
let autoProbePromise = null;

/**
 * 启动时静默重探「需要重探」的账号，让借用链自己恢复，不必手动点。
 *
 * 为什么需要它：失效标记（invalid）**不会自愈**。一旦账号被标失效，
 * hasVip() 立刻变 false，resolveBorrow() 就此跳过它 —— 而全仓没有任何自动重探路径，
 * 只能靠用户手动点「重探」。用户看到的就是「代理突然失效了，要我手动点」。
 *
 * 覆盖三种状态（缺一不可）：
 *   · invalid      —— 被标失效的账号。Cookie 往往只是换了/过期，能探回来就自愈。
 *   · checkedAt=0  —— 从未探过的账号。不探它就永远进不了借用候选（resolveBorrow 的 borrowUnprobed）。
 *   · stale(>24h)  —— 探测结论过期。会员可能已开通或已过期，结论不更新就一直错。
 *
 * 刻意不做的事：
 *   · 不并发：串行 + 250ms 间隔，避免瞬时并发触发风控（与 reprobeAll 一致）。
 *   · 不抛错、不打断播放：任何失败都只记日志，绝不影响当前正在播放的视频。
 *   · 不重试失败的账号：探不回来就保持原状，等下次启动或用户手动处理。
 *
 * @returns {Promise<{probed:number, healed:number, failed:number}>}
 */
export function autoReprobe() {
  if (autoProbePromise) return autoProbePromise;

  const targets = list().filter((a) => a && a.cookie && (a.invalid || needsProbe(a)));
  if (!targets.length) {
    /*
     * 空列表**不能锁死闸门**。document-start 时 GM 存储可能只送来旧版 b.cookie
     * 而 b.accounts 还没到 —— hasCookie() 已为真、list() 却是空的，于是这里记下
     * 「跑过了」，等 b.accounts 真的到达时就再也不会自愈，而 store.onChange 也不会
     * 重新触发本函数。返回未缓存的 promise，让下次调用还能再判断一次。
     */
    return Promise.resolve({ probed: 0, healed: 0, failed: 0 });
  }

  log.info(TEXT.startup.autoProbeBegin.replace('{n}', String(targets.length)));
  autoProbePromise = (async () => {
    let healed = 0;
    let failed = 0;
    // 借用源在探测**之前**是谁：探测会改 vipStatus / invalid，
    // 会员过期或失效标记被清都会让 resolveBorrow() 换一个号 —— 而换号必须清缓存。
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
        // 「自愈」= 探之前不可用、探之后可用（会员回来了 / 失效标记被清）
        const after = byId(before.id);
        if (after && !after.invalid && Number(after.vipStatus) === 1) healed++;
      } else {
        failed++;
      }
      if (i < targets.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
    /*
     * 必须按「借用源真的变了吗」来决定，而不是按 healed/failed 计数。
     *
     * 早先只在 healed > 0 || failed > 0 时调 afterSwitch()，漏掉了一类：
     * 探测**成功**但会员掉了（vipStatus 1→0）—— healed 与 failed 都不加，
     * 于是 resolveBorrow() 已经悄悄换了借用源，而缓存里还留着旧账号取回来的播放地址，
     * 最多继续供出去一个 TTL。这正是代际号机制要防的「跨账号复用」，
     * 但代际号只能拦住**写回**，清缓存没发生就拦不住**读取**。
     */
    const borrowAfter = borrowAccountId();
    if (healed > 0 || failed > 0 || borrowAfter !== borrowBefore) {
      syncLegacyMirror();
      /*
       * 这里只清播放缓存 + 推配置，**不**调 invalidateMixinKey()。
       *
       * boot() 的顺序是 warmMixin() → healAccounts()：wbi 密钥刚预热好，
       * 钩子的预热请求也已经填进缓存。若这里走完整的 afterSwitch()，
       * 探测结束（0.3~5s 后）会把两者一起清掉，首个 playurl 又要重新抢密钥 ——
       * 抢不到就退回未抬高参数的原始请求，正是 warmMixin 想避免的「首次画质不升级」。
       * wbi 密钥只跟签名有关，与借用源是谁无关，没必要在这里失效。
       */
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

/**
 * 指定借用来源；传 null 恢复自动挑选。
 * 只影响「用谁的 Cookie 取播放地址」，不碰浏览器登录态 —— 弹幕评论仍归当前号。
 */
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

/**
 * 把浏览器登录态切成指定账号。
 *
 * 流程刻意是「先算差集 → 写 → 删 → 切记录 → 刷新」，理由：
 *   · 差集必须用**切换前**的 Cookie 算。切换后再问「浏览器里有什么」，
 *     拿到的已经是新值，差集恒为空，旧字段就永久残留了。
 *   · 写完必须刷新页面。首屏 SSR 里嵌的是旧身份（__INITIAL_STATE__.user、
 *     __playinfo__），不刷新的话界面上还是旧号，且播放器会先播一次低画质。
 *   · 需要重新探测 wbi 密钥 —— 密钥与账号无关，但保险起见一并作废，
 *     避免切换途中用旧缓存签了名。
 *
 * @returns {Promise<{ok:boolean, reason:string, needReload:boolean, stale:string[], written:string[]}>}
 */
export async function switchLoginTo(id) {
  const target = byId(id);
  if (!target) return { ok: false, reason: 'notFound', needReload: false, stale: [], written: [] };
  if (!canWriteCookies()) {
    return { ok: false, reason: 'unsupported', needReload: false, stale: [], written: [] };
  }
  // 没有 bili_jct 就切号 = 写进一个「能播放、但投币/点赞/评论全 -111」的登录态：
  // 前端 csrf 只能从 document.cookie 读，池里没存就补不出来（无法从 SESSDATA 推导）。
  // 宁可拒绝，也不能让人以为切成功了。
  // 必须排在最前面 —— 下面「已是当前号就重写一遍」的捷径也走 applyAccount，同样会写出坏 csrf。
  const tgt = parseCookie(target.cookie);
  if (!tgt.bili_jct && !tgt['bili-jct']) {
    return { ok: false, reason: TEXT.notify.noCsrfWrite, needReload: false, stale: [], written: [] };
  }
  const who = browserWhoCache.who;
  const isAlreadyInBrowser = !!who.mid && who.mid === target.mid;
  if (target.id === activeAccount()?.id && hasCookie() && isAlreadyInBrowser) {
    // 已经是当前身份且浏览器也确实是它，重新写一遍修复 Cookie，不必刷新
    const already = await applyAccount(target.cookie, []);
    return {
      ok: already.ok,
      reason: already.ok ? TEXT.notify.switchAlready : already.reason,
      needReload: false,
      stale: [],
      written: already.written
    };
  }

  // 关键自愈：如果 target.cookie 缺少 DedeUserID，但 target.mid 已知，
  // 必须自动补齐 DedeUserID，否则切号后浏览器 document.cookie 里没有 uid，B 站前端认不出人！
  let cookieToApply = target.cookie;
  const parsed = parseCookie(cookieToApply);
  if (!parsed.DedeUserID && target.mid) {
    cookieToApply = `${cookieToApply}; DedeUserID=${target.mid}`;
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
  const result = await clearBrowserIdentityCookies();
  if (!result.ok) {
    return {
      ok: false,
      level: result.level,
      removed: result.removed || [],
      reason: result.reason || 'failed'
    };
  }
  browserWhoCache = { at: Date.now(), who: { mid: '', uname: '', vipStatus: 0 } };
  afterSwitch();
  syncLegacyMirror();
  log.info(TEXT.notify.softLogoutCleaned, result.removed);
  return { ok: true, level: result.level, removed: result.removed };
}

/* ------------------------------------------------------------------ *
 * 删除与重命名
 * ------------------------------------------------------------------ */

/**
 * 删除账号。
 *
 * 刻意**不**改浏览器登录态：删掉的只是池子里的记录。如果顺带把浏览器也登出，
 * 用户可能正用着这个号，被一次误点踢下线就无法挽回。要停用请用「切号」。
 */
export function forgetAccount(id) {
  const acc = byId(id);
  if (!acc) return { ok: false, reason: 'notFound' };
  const wasBorrow = borrowAccountId() === id;
  const r = removeAccount(id);
  if (!r.ok) return r;
  afterSwitch();
  syncLegacyMirror();
  return { ok: true, reason: '', wasBorrow };
}

/* ------------------------------------------------------------------ *
 * 面板用的只读视图
 * ------------------------------------------------------------------ */

/**
 * 汇总面板需要的全部信息。
 * 放在一处是为了让「界面显示的」与「代理实际用的」必然同源 ——
 * 分别算两次迟早会出现界面说 A、请求发 B 的情况。
 */
export function overview() {
  const accounts = list();
  const active = activeAccount();
  const borrow = resolveBorrow();
  const borrowAcc = borrow.account;
  const cookieMid =
    typeof document !== 'undefined' ? parseCookie(document.cookie || '').DedeUserID || '' : '';
  const currentBrowserMid = cookieMid || browserWhoCache.who.mid || '';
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
    isBorrow: !!borrowAcc && a.id === borrowAcc.id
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
    browserMid: currentBrowserMid
  };
}

/**
 * 异步版：额外识别「浏览器当前登录的是谁」，以及它与池子的关系。
 *
 * 与 overview 分开是因为它要发一次 nav 请求，而 overview 是渲染列表时的同步入口 ——
 * 不能让列表渲染被网络延迟拖住。
 *
 * 关键区分（面板文案也是这么写的）：
 *   · 脚本能知道当前是谁（nav 会返回）
 *   · 脚本拿不到当前的 SESSDATA（HttpOnly）
 * 所以 `inPool` 命中时可以直接复用池里那份凭证；没命中时只能提示去 DevTools 复制，
 * 绝不能假装「已自动导入」。
 */
export async function overviewAsync() {
  const o = overview();
  if (Date.now() - browserWhoCache.at > BROWSER_ID_TTL_MS) {
    browserWhoCache = { at: Date.now(), who: await identifyBrowserAccount() };
  }
  const who = browserWhoCache.who;
  let row = who.mid ? o.rows.find((r) => r.mid && r.mid === who.mid) : null;

  /*
   * activeId 与浏览器真实登录态对齐 —— 这是「双向同步」里缺失的那一半。
   *
   * 旧行为：activeId 只在 switchLoginTo() 与 addAccount() 里更新，用户在 B 站
   * 官网自己换号登录后池子毫不知情，界面继续把旧号标成「登录中」。
   * overviewAsync 算出了 browserMismatch 却只用于显示，从不回写。
   *
   * 现在：**只在浏览器登录的号能在池里命中时**回写 activeId。
   *
   * 刻意**不**在「登录的号不在池里」时清空 activeId：
   *   · resolveBorrow() 依赖 activeId 决定借用链，清空会让借用源跟着消失，
   *     并把原因误报成「账号池为空」（实测复现过）；
   *   · 那种状态下 browserMismatch 已经如实告诉界面「标记不可信」，
   *     而借用照常工作 —— 保留 activeId 才是无损的。
   * 浏览器未登录时同样不动：登出不该改动池子记录。
   *
   * 只在真的不一致时才写存储：面板每次渲染都会调本函数，无条件写会变成高频 GM 写入。
   */
  if (who.mid && row && o.activeId !== row.id) {
    /*
     * 写之前必须确认这个 mid **此刻**仍然成立，否则两个标签页会来回覆盖。
     *
     * browserWhoCache 有 30 秒 TTL 且是每个标签页各自的。用户在标签页 B 切号
     * （switchLoginTo → setActiveId(Y)）之后，标签页 A 还握着 who.mid = X，
     * 此时 A 的面板一渲染就会把 activeId 写回 X，把 B 的切换撤销；B 收到远端变更
     * 又写回 Y…… 每次远端写还会让对方 resetCache()，播放缓存被反复清空约 30 秒。
     *
     * 判据：浏览器 Cookie 里的 DedeUserID 与 who.mid 一致才写。不一致说明
     * who 是缓存里的旧值，Cookie 才是此刻的真相 —— 直接作废缓存，不写。
     */
    const cookieMidNow =
      typeof document !== 'undefined' ? parseCookie(document.cookie || '').DedeUserID || '' : '';
    if (cookieMidNow && cookieMidNow !== who.mid) {
      /*
       * 作废缓存后**必须用 Cookie 的身份**重新组装视图，不能把刚判定为过期的 who
       * 再传回去 —— overviewAsyncAfterSync 会用它覆盖 overview() 刚算对的 browserMid。
       * 实测：rows 里 isActive 已经是 Cookie 那个号，browserMid/inPoolId 却还是旧号，
       * 同一个返回值自相矛盾，面板会把**错误的账号**标成「登录中」。
       * 昵称/头像/会员状态留空（下一轮 nav 会补），宁可少显示也不能显示错的。
       */
      invalidateBrowserWho();
      return overviewAsyncAfterSync(
        { mid: cookieMidNow, uname: '', face: '', vipStatus: 0 },
        readBrowserCookie()
      );
    }
    /*
     * 回写 activeId 会改变 resolveBorrow() 的结果（自动借用源跟着激活号走），
     * 而缓存里可能还留着**旧借用源**取回来的播放地址 —— 不清缓存就会把旧账号的流
     * 继续供出去最多一个 TTL。其它所有改身份的地方（switchLoginTo / addAccount /
     * useAsBorrowSource）都走 afterSwitch()，这里不能例外。
     *
     * 只在借用源**真的变了**时才清：仅仅同步标记不该让正在播放的视频重新取流。
     */
    const borrowBefore = o.borrowId;
    setActiveId(row.id);
    const borrowAfter = overview().borrowId;
    if (borrowAfter !== borrowBefore) {
      resetCache();
      pushConfig(liveConfig());
    }
    log.info(TEXT.startup.activeSynced, who.uname || who.mid, TEXT.startup.activeSyncedInPool);
    // 回写后重新取一次视图，保证本次返回值与存储一致（界面与代理必须同源）
    return overviewAsyncAfterSync(who, readBrowserCookie());
  }

  // 能不能一键导入，取决于**此刻** document.cookie 里有没有 SESSDATA ——
  // 运行时探测而不是写死结论。不同浏览器 / 扩展 / 站点版本下都可能不同。
  const bc = readBrowserCookie();

  return Object.assign(o, {
    browserMid: who.mid,
    browserUname: who.uname,
    browserFace: who.face || '',
    browserVip: who.vipStatus === 1,
    /** 当前登录的号在池子里 —— 凭证现成，可以直接借用，不必再复制 */
    inPool: !!row,
    inPoolId: row ? row.id : '',
    inPoolBorrow: !!row && row.id === o.borrowId,
    /** 当前号不在池中，但脚本读得到它的 Cookie → 可以一键导入 */
    canAutoImport: !!who.mid && !row && bc.hasSessdata,
    /** 读不到凭证 → 只能走 DevTools（界面必须如实说明，不能假装能自动导入） */
    needsManualCopy: !!who.mid && !row && !bc.hasSessdata,
    /** 池里记录的当前身份与浏览器真实状态对不上 —— 回写后这里恒为 false */
    browserMismatch: !!who.mid && !!o.activeId && !row
  });
}

/** 回写 activeId 之后重新组装视图（避免递归，且保证读到的是刚写完的值） */
function overviewAsyncAfterSync(who, bc) {
  const o = overview();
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

/**
 * 一键把当前登录的号收进池子。
 *
 * 只在 `readBrowserCookie().hasSessdata` 为真时才可能成功 —— 读不到就明确
 * 返回 needManualCopy，**绝不用别的东西凑一个假 Cookie**（比如拿 A 的 device
 * 字段拼一个空壳，那会在切号时把用户踢下线）。
 *
 * @returns {Promise<{ok:boolean, reason:string, account?:object, isNew?:boolean}>}
 */
export async function importBrowserAccount() {
  const bc = readBrowserCookie();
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
      preferCdn: store.isPreferCdn()
    }
  };
  const text = await encryptBackup(payload, password);
  return { ok: true, count: accounts.length, text };
}

/** 解密并安全合并导入账号池（不覆盖已有账号，保留自定义备注） */
export async function importEncryptedBackup(rawText, password, opts = {}) {
  const payload = await decryptBackup(rawText, password);
  let added = 0;
  let updated = 0;
  for (const item of payload.accounts) {
    if (!item || typeof item.cookie !== 'string') continue;
    const res = addAccount(item.cookie, {
      label: item.label || '',
      mid: item.mid || '',
      uname: item.uname || '',
      face: item.face || '',
      vipStatus: item.vipStatus || 0,
      vipType: item.vipType || 0,
      vipDueDate: item.vipDueDate || 0,
      checkedAt: item.checkedAt || 0
    });
    if (!res.ok) continue;
    if (res.isNew) added++;
    else updated++;
  }
  if (opts.applySettings && payload.settings && typeof payload.settings === 'object') {
    const s = payload.settings;
    if (typeof s.enabled === 'boolean') store.setEnabled(s.enabled);
    if (typeof s.borrowScope === 'string') store.setBorrowScope(s.borrowScope);
    if (typeof s.patchUi === 'boolean') store.setPatchUi(s.patchUi);
    if (typeof s.softLogout === 'boolean') store.setSoftLogout(s.softLogout);
    if (typeof s.prefetch === 'boolean') store.setPrefetch(s.prefetch);
    if (typeof s.quickSwitch === 'boolean') store.setQuickSwitch(s.quickSwitch);
    if (typeof s.quality === 'string') store.setQuality(s.quality);
    if (typeof s.liveQn === 'string') store.setLiveQn(s.liveQn);
    if (typeof s.region === 'string') store.setRegion(s.region);
    if (typeof s.codec === 'string') store.setCodec(s.codec);
    if (typeof s.audioPref === 'string') store.setAudioPref(s.audioPref);
    if (typeof s.cdnMode === 'string') store.setCdnMode(s.cdnMode);
    else if (typeof s.preferCdn === 'boolean') store.setPreferCdn(s.preferCdn);
  }
  syncLegacyMirror();
  afterSwitch();
  invalidateBrowserWho();
  return { ok: true, added, updated, total: added + updated };
}
