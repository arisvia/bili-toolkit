/** Cookie 字符串的解析、清洗、补齐与脱敏。 */
import { DEVICE_COOKIE_BACKFILL } from '../config.js';

/** 清洗粘贴的 Cookie，统一成 "; " 分隔并把 bili-jct 归一成 bili_jct */
export function sanitizeCookie(input) {
  return String(input || '')
    .replace(/\r?\n/g, '; ')
    .replace(/\t/g, '; ')
    .replace(/;\s*;/g, '; ')
    .replace(/\bbili-jct\s*=/g, 'bili_jct=')
    .trim();
}

/** 解析成对象；同名键后者覆盖前者 */
export function parseCookie(str) {
  const out = {};
  for (const part of String(str || '').split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const k = part.slice(0, i).trim();
    if (k) out[k] = part.slice(i + 1).trim();
  }
  return out;
}

/** 取单个字段 */
export function cookieField(str, name) {
  return parseCookie(str)[name] || '';
}

/** 校验 B 账号 Cookie 完整性；problems 为硬性缺失，warnings 不阻断。 */
export function validateCookie(str) {
  const p = parseCookie(str);
  const problems = [];
  const warnings = [];

  if (!p.SESSDATA) {
    problems.push('缺少 SESSDATA —— 这是登录态，没有它任何权益都借不到');
    return { ok: false, problems, warnings, parsed: p }; // 没有它其余检查无意义
  }
  // 设备字段对接口无影响，不提示缺失
  if (!p.DedeUserID) warnings.push('缺少 DedeUserID —— 借用不受影响，但「切到此号」后前端认不出当前用户');
  if (!p.bili_jct && !p['bili-jct']) {
    warnings.push('缺少 bili_jct（番剧 OGV 的 POST 端点要用 csrf，且无法从 SESSDATA 推导）');
  }
  return { ok: problems.length === 0, problems, warnings, parsed: p };
}

/** 补齐缺失的设备级 Cookie；绝不混入身份或 csrf 字段。 */
export function backfillDeviceCookies(bCookie, aCookie) {
  const b = parseCookie(bCookie);
  const a = parseCookie(aCookie);
  const missing = DEVICE_COOKIE_BACKFILL.filter((k) => !b[k] && a[k]);
  if (!missing.length) return bCookie;

  const parts = String(bCookie)
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
  const have = new Set(parts.map((s) => s.slice(0, s.indexOf('=')).trim()));
  for (const k of missing) {
    if (have.has(k)) continue;
    parts.push(`${k}=${a[k]}`);
  }
  return parts.join('; ');
}

/** 脱敏显示，绝不把完整 SESSDATA 打到日志里 */
export function maskCookie(str) {
  const p = parseCookie(str);
  if (!p.SESSDATA) return '（未设置或缺少 SESSDATA）';
  const s = p.SESSDATA;
  const head = s.slice(0, 4);
  const tail = s.slice(-3);
  const n = Object.keys(p).length;
  return `mid=${p.DedeUserID || '?'} SESSDATA=${head}***${tail} (${n} 项)`;
}

/** 生成一个不会泄露内容的指纹，用于判断「换了 B 账号」 */
export function cookieFingerprint(str) {
  const s = cookieField(str, 'SESSDATA');
  if (!s) return 'none';
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}
