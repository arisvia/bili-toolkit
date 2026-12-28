/** 多账号池纯数据与决策层：activeId（当前登录）、borrowId（显式借用源）与自动解析解耦。 */
import { store } from './store.js';
import { sanitizeCookie, parseCookie, cookieFingerprint } from './cookie.js';
import { PROBE_TTL_MS } from '../config.js';
import { TEXT } from './text.js';
import { log } from './log.js';

/** 用 SESSDATA 的 FNV 哈希作账号 id（去重且不泄露凭证） */
export function fingerprintId(cookie) {
  const fp = cookieFingerprint(sanitizeCookie(cookie));
  return fp && fp !== 'none' ? fp : '';
}

export function hasVip(account) {
  return !!account && !account.invalid && Number(account.vipStatus) === 1;
}

/* ------------------------------------------------------------------ *
 * 存储
 * ------------------------------------------------------------------ */

function emptyPool() {
  return { v: 1, accounts: [], activeId: '', borrowId: '' };
}

function normalizeAccount(raw) {
  const cookie = sanitizeCookie(raw.cookie);
  const parsed = parseCookie(cookie);
  return {
    id: String(raw.id || fingerprintId(cookie) || ''),
    cookie,
    label: String(raw.label || ''),
    mid: String(raw.mid ?? parsed.DedeUserID ?? ''),
    uname: String(raw.uname || ''),
    face: String(raw.face || ''),
    vipStatus: Number(raw.vipStatus) === 1 ? 1 : 0,
    vipType: Number(raw.vipType) || 0,
    vipDueDate: Number(raw.vipDueDate) || 0,
    invalid: !!raw.invalid,
    checkedAt: Number(raw.checkedAt) || 0,
    addedAt: Number(raw.addedAt) || 0
  };
}

/** 补齐缺失的 / 清掉悬空的 id，保证池内自洽 */
function normalizePool(raw) {
  const p = raw && typeof raw === 'object' ? raw : {};
  const out = emptyPool();
  out.borrowId = p.borrowId ? String(p.borrowId) : '';

  const seen = new Set();
  const list = Array.isArray(p.accounts) ? p.accounts : [];
  for (const raw2 of list) {
    if (!raw2 || typeof raw2 !== 'object') continue;
    const acc = normalizeAccount(raw2);
    // 没有 SESSDATA 的条目毫无用处（借不到任何权益），直接丢弃。
    // 这里判 Cookie 字段本身而不是判 id —— 显式写了一个 id 的坏条目照样要清掉。
    if (!acc.id || !parseCookie(acc.cookie).SESSDATA || seen.has(acc.id)) continue;
    seen.add(acc.id);
    out.accounts.push(acc);
  }

  const activeId = p.activeId ? String(p.activeId) : '';
  out.activeId = seen.has(activeId) ? activeId : '';
  if (out.borrowId && !seen.has(out.borrowId)) out.borrowId = '';
  // 从没设过当前身份时，姑且用第一个，避免界面完全空着无从下手
  if (!out.activeId && out.accounts.length) out.activeId = out.accounts[0].id;
  return out;
}

/** 兼容旧版单账号扁平键，首次读到空池时迁移 */
function migrateLegacy() {
  const legacyCookie = store.getLegacyCookie();
  const legacyAccount = store.getLegacyAccount();
  if (!legacyCookie) return false;

  const id = fingerprintId(legacyCookie);
  if (!id) return false;

  const acc = normalizeAccount({
    id,
    cookie: legacyCookie,
    mid: legacyAccount && legacyAccount.mid,
    uname: legacyAccount && legacyAccount.uname,
    vipStatus: legacyAccount && legacyAccount.vipStatus,
    vipType: legacyAccount && legacyAccount.vipType,
    // 迁移来的探测时间是旧版的，避免刚升级就为了一次历史结论再发一遍 nav
    checkedAt: (legacyAccount && legacyAccount.at) || 0,
    addedAt: (legacyAccount && legacyAccount.at) || Date.now()
  });

  store.setPool({ v: 1, accounts: [acc], activeId: id, borrowId: '' });
  // 只记指纹，绝不把 uname/mid 之外的任何内容带进日志
  log.debug('旧的单账号设置已并入账号池', acc.uname || acc.mid || id);
  return true;
}

/** 读池子（必要时先迁移旧数据） */
export function pool() {
  const raw = store.getPool();
  if (raw && typeof raw === 'object' && Array.isArray(raw.accounts) && raw.accounts.length) {
    return normalizePool(raw);
  }
  // document-start 时 GM 存储可能未就绪返回 null，绝不能在此写回空池覆盖真实数据
  if (migrateLegacy()) return normalizePool(store.getPool());
  return emptyPool();
}

export function savePool(p) {
  store.setPool(normalizePool(p));
}

export function list() {
  return pool().accounts;
}

export function byId(id) {
  if (!id) return null;
  return pool().accounts.find((a) => a.id === id) || null;
}

export function activeAccount() {
  const p = pool();
  return byId(p.activeId);
}

/* ------------------------------------------------------------------ *
 * 借用来源
 * ------------------------------------------------------------------ */
/** 解析当前借用源（manual 锁定 / auto 自动 / self 本号）；锁定无权益时经 reason 告知 */
export function resolveBorrow() {
  const p = pool();
  if (p.borrowId) {
    const acc = p.accounts.find((a) => a.id === p.borrowId);
    if (acc) {
      if (acc.invalid) return { account: acc, mode: 'manual', reason: TEXT.pool.borrowLockedInvalid };
      if (!hasVip(acc)) return { account: acc, mode: 'manual', reason: TEXT.pool.borrowLockedNoVip };
      return { account: acc, mode: 'manual', reason: '' };
    }
  }

  const active = p.accounts.find((a) => a.id === p.activeId);
  if (!active) return { account: null, mode: 'self', reason: TEXT.pool.borrowEmpty };
  if (hasVip(active)) return { account: active, mode: 'auto', reason: '' };

  const donor = p.accounts.find((a) => a.id !== active.id && hasVip(a));
  if (donor) return { account: donor, mode: 'auto', reason: TEXT.pool.borrowFromMember };

  const known = p.accounts.filter((a) => a.checkedAt > 0);
  if (known.length === p.accounts.length)
    return { account: active, mode: 'self', reason: TEXT.pool.borrowNoMember };
  return { account: active, mode: 'self', reason: TEXT.pool.borrowUnprobed };
}

/** 借用来源的 Cookie；没有可用账号时返回空串 */
export function borrowCookie() {
  const r = resolveBorrow();
  return r.account ? r.account.cookie : '';
}

export function borrowAccountId() {
  const r = resolveBorrow();
  return r.account ? r.account.id : '';
}

/* ------------------------------------------------------------------ *
 * 增删改
 * ------------------------------------------------------------------ */

/**
 * 加入账号。已存在（同 SESSDATA）则就地更新，返回同一个 id。
 * @returns {{ok:boolean, id:string, reason:string, isNew:boolean}}
 */
export function addAccount(cookieInput, meta = {}) {
  const cookie = sanitizeCookie(cookieInput);
  if (!cookie) return { ok: false, id: '', reason: 'empty', isNew: false };

  const parsed = parseCookie(cookie);
  if (!parsed.SESSDATA) return { ok: false, id: '', reason: 'noSessdata', isNew: false };

  const p = pool();
  const id = fingerprintId(cookie);
  const mid = String(meta.mid || parsed.DedeUserID || '');
  const existing =
    p.accounts.find((a) => a.id === id) || (mid ? p.accounts.find((a) => a.mid && a.mid === mid) : null);
  // Cookie 变更则作废旧探测结论，避免失效凭据继续显示「大会员」
  const sameCookie = !!existing && existing.cookie === cookie;

  const acc = normalizeAccount({
    id,
    cookie,
    // 名字是用户起的，与 Cookie 无关，换 Cookie 时必须保住
    label: meta.label || (existing && existing.label) || '',
    // mid 优先用探测结果，其次用 Cookie 里的 DedeUserID —— 后者足以在池里区分账号
    mid: meta.mid || parsed.DedeUserID || (sameCookie && existing.mid) || '',
    uname: meta.uname || (sameCookie && existing.uname) || '',
    face: meta.face || (sameCookie && existing.face) || '',
    vipStatus: sameCookie && meta.vipStatus === undefined ? existing.vipStatus : meta.vipStatus,
    vipType: sameCookie && meta.vipType === undefined ? existing.vipType : meta.vipType,
    vipDueDate: sameCookie && meta.vipDueDate === undefined ? existing.vipDueDate : meta.vipDueDate,
    checkedAt:
      meta.checkedAt !== undefined ? Number(meta.checkedAt) || 0 : sameCookie ? existing.checkedAt : 0,
    addedAt: (existing && existing.addedAt) || Date.now()
  });

  // 如果是同一个账号（同 mid）刷新了新 SESSDATA，就地替换保持原顺序并将引用迁移到新 id
  const existingIdx = existing ? p.accounts.findIndex((a) => a.id === existing.id) : -1;
  if (existingIdx >= 0) {
    p.accounts[existingIdx] = acc;
    p.accounts = p.accounts.filter((a, idx) => idx === existingIdx || a.id !== id);
  } else {
    p.accounts = p.accounts.filter((a) => a.id !== id).concat([acc]);
  }
  if (!p.activeId || (existing && p.activeId === existing.id)) p.activeId = id;
  if (existing && p.borrowId === existing.id) p.borrowId = id;
  savePool(p);
  return { ok: true, id, reason: '', isNew: !existing };
}

export function removeAccount(id) {
  const p = pool();
  const acc = p.accounts.find((a) => a.id === id);
  if (!acc) return { ok: false, reason: 'notFound' };

  p.accounts = p.accounts.filter((a) => a.id !== id);
  if (p.activeId === id) p.activeId = p.accounts.length ? p.accounts[0].id : '';
  if (p.borrowId === id) p.borrowId = '';
  savePool(p);
  if (!p.accounts.length) {
    // 删掉最后一个账号时一并清空旧版镜像键，否则下次 pool() 会通过 migrateLegacy() 把它复活
    store.setLegacyCookie('');
    store.setLegacyAccount(null);
  }
  return { ok: true, reason: '' };
}

/**
 * 合并池内同 mid 的重复条目（典型场景：粘贴无 DedeUserID 的新 SESSDATA，
 * 入池时尚不知 mid，探完 nav 拿到真实 mid 后需要并掉旧的同人条目）。
 */
export function dedupeAccountByMid(keepId) {
  const p = pool();
  const keep = p.accounts.find((a) => a.id === keepId);
  if (!keep || !keep.mid) return false;
  const dups = p.accounts.filter((a) => a.id !== keepId && a.mid && a.mid === keep.mid);
  if (!dups.length) return false;

  const dupIds = new Set(dups.map((d) => d.id));
  if (!keep.label) {
    const labeled = dups.find((d) => d.label);
    if (labeled) keep.label = labeled.label;
  }
  p.accounts = p.accounts.filter((a) => !dupIds.has(a.id));
  if (dupIds.has(p.activeId)) p.activeId = keepId;
  if (dupIds.has(p.borrowId)) p.borrowId = keepId;
  savePool(p);
  return true;
}

/** 按浏览器真实 mid 同步 activeId（仅在池内命中且不一致时写入；池外/未登录绝不清空） */
export function syncActiveByMid(mid) {
  const targetMid = String(mid || '');
  if (!targetMid) return { changed: false, account: null };
  const p = pool();
  const hit = p.accounts.find((a) => a.mid && a.mid === targetMid);
  if (!hit) return { changed: false, account: null };
  if (p.activeId === hit.id) return { changed: false, account: hit };
  p.activeId = hit.id;
  savePool(p);
  return { changed: true, account: hit };
}

export function renameAccount(id, label) {
  const p = pool();
  const acc = p.accounts.find((a) => a.id === id);
  if (!acc) return false;
  acc.label = String(label || '').slice(0, 40);
  savePool(p);
  return true;
}

/** 切换「浏览器当前身份」（只改记录，不动浏览器 Cookie） */
export function setActiveId(id) {
  const p = pool();
  if (id && !p.accounts.some((a) => a.id === id)) return false;
  p.activeId = id ? String(id) : '';
  savePool(p);
  return true;
}

/** 指定借用来源；传 null 恢复自动挑选 */
export function setBorrowId(id) {
  const p = pool();
  if (id && !p.accounts.some((a) => a.id === id)) return false;
  p.borrowId = id ? String(id) : '';
  savePool(p);
  return true;
}

/** 回写探测结果（session.js 在拿到 nav 响应后调用） */
export function markProbed(id, info) {
  const p = pool();
  const acc = p.accounts.find((a) => a.id === id);
  if (!acc) return false;
  // 空值保留原值：probeIdentity 缺字段时给的是空串而非 undefined
  if (info.mid !== undefined && info.mid !== null && String(info.mid) !== '') acc.mid = String(info.mid);
  if (info.uname !== undefined && info.uname !== null && String(info.uname) !== '')
    acc.uname = String(info.uname);
  if (info.face) acc.face = String(info.face);
  acc.vipStatus = Number(info.vipStatus) === 1 ? 1 : 0;
  acc.vipType = Number(info.vipType) || 0;
  if (info.vipDueDate !== undefined) acc.vipDueDate = Number(info.vipDueDate) || 0;
  acc.invalid = false;
  acc.checkedAt = Date.now();
  savePool(p);
  return true;
}

/** 标记账号凭据在业务上已失效（遇到 code=-101 或 -10403） */
export function markInvalid(id, reason = '') {
  const p = pool();
  const acc = p.accounts.find((a) => a.id === id);
  if (!acc) return false;
  acc.invalid = true;
  acc.vipStatus = 0;
  acc.vipType = 0;
  savePool(p);
  if (reason) log.warn(`账号 [${acc.uname || acc.mid || id}] 凭据已失效：${reason}`);
  return true;
}

/** 探测结果是否已过期（从未探过也算过期） */
export function needsProbe(account, now = Date.now()) {
  if (!account) return false;
  return now - (Number(account.checkedAt) || 0) > PROBE_TTL_MS;
}

/** 清空整个池子（含旧版镜像键）。目前只有测试用，但语义明确，单点保留比散落各处好。 */
export function clearPool() {
  store.setPool(emptyPool());
  store.setLegacyCookie('');
  store.setLegacyAccount(null);
}
