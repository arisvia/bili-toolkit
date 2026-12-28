/** Cookie 原文解析（兼容 JSON / DevTools 12 列 TSV / Cookie 字符串）。 */

/** 字段分级（唯一事实源）；auto 为设备/会话字段，不入池存储。 */
export const TIERS = {
  SESSDATA: { tier: 'required', label: '必需' },
  bili_jct: { tier: 'ogv', label: '番剧必需' },
  'bili-jct': { tier: 'ogv', label: '番剧必需' },
  DedeUserID: { tier: 'identity', label: '切号必需' },
  DedeUserID__ckMd5: { tier: 'identity', label: '切号必需' },
  sid: { tier: 'auto', label: '浏览器自带' },
  buvid3: { tier: 'auto', label: '浏览器自带' },
  buvid4: { tier: 'auto', label: '浏览器自带' },
  bili_ticket: { tier: 'auto', label: '浏览器自带' },
  bili_ticket_expires: { tier: 'auto', label: '浏览器自带' },
  buvid_fp: { tier: 'auto', label: '浏览器自带' },
  b_nut: { tier: 'auto', label: '浏览器自带' },
  b_lsid: { tier: 'auto', label: '浏览器自带' },
  _uuid: { tier: 'auto', label: '浏览器自带' }
};

/** 身份字段：借用与切号都用得到，默认全选 */
const IDENTITY_FIELDS = ['SESSDATA', 'DedeUserID', 'DedeUserID__ckMd5', 'bili_jct', 'bili-jct'];

/** 最小集：只够借用（番剧要 csrf） */
export const MINIMAL = ['SESSDATA', 'bili_jct', 'bili-jct'];

/** 默认集：借用与切号所需的最小身份字段集合 */
export const ESSENTIAL = IDENTITY_FIELDS;

export function tierOf(name) {
  return TIERS[name] || { tier: 'optional', label: '可选' };
}

/** 解析 Cookie 文本为字段表与识别格式 */
export function parseCookieText(raw) {
  const text = String(raw || '').trim();
  const fields = {};
  if (!text) return { fields, format: '' };

  // 1) Chrome 导出的 JSON
  if (text[0] === '[' || text[0] === '{') {
    try {
      const j = JSON.parse(text);
      const arr = Array.isArray(j) ? j : j.cookies || [];
      for (const c of arr) if (c && c.name) fields[c.name] = String(c.value ?? '');
    } catch {
      /* 不是 JSON，往下走 */
    }
    if (Object.keys(fields).length) return { fields, format: 'Chrome 导出的 JSON' };
  }

  const lines = text.split(/\r?\n/).filter((l) => l.trim());

  // 2) TSV —— 关键：只取前两列
  if (lines.some((l) => l.includes('\t'))) {
    let wide = 0;
    for (const line of lines) {
      if (!line.includes('\t')) continue;
      const cols = line.split('\t');
      const name = (cols[0] || '').trim();
      if (!name) continue;
      let value = (cols[1] ?? '').trim();
      if (value.length > 1 && value[0] === '"' && value[value.length - 1] === '"') {
        value = value.slice(1, -1).replace(/""/g, '"');
      }
      if (cols.length > 2) wide++;
      fields[name] = value;
    }
    if (Object.keys(fields).length) {
      return {
        fields,
        format:
          wide > 0
            ? `DevTools 表格文本（${Object.keys(fields).length} 行 × ${12} 列，已只取 Name/Value）`
            : '表格文本（两列）'
      };
    }
  }

  // 3) Cookie 字符串：仅当 ';' 后紧跟合法 cookie 名 + '=' 时才视为分隔符，避免误切 JSON 值内部的 ';'
  const segments = [];
  let segStart = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== ';') continue;
    let j = i + 1;
    while (j < text.length && /\s/.test(text[j])) j++;
    let k = j;
    while (k < text.length && /[A-Za-z0-9_.\-]/.test(text[k])) k++;
    if (k > j && k - j <= 64 && text[k] === '=') {
      const seg = text.slice(segStart, i);
      if (seg.includes('=')) segments.push(seg);
      segStart = j;
      i = j - 1; // 从名字起点继续
    }
  }
  const tailSeg = text.slice(segStart);
  if (tailSeg.includes('=')) segments.push(tailSeg);

  for (const seg of segments) {
    const i = seg.indexOf('=');
    if (i <= 0) continue;
    const name = seg.slice(0, i).trim();
    if (name) fields[name] = seg.slice(i + 1).trim();
  }
  if (Object.keys(fields).length) return { fields, format: 'Cookie 字符串' };

  return { fields, format: '无法识别' };
}

/** 按预设筛选字段（essential / all / min） */
export function pickFields(fields, preset) {
  const keys = Object.keys(fields);
  if (preset === 'min') return keys.filter((k) => MINIMAL.includes(k));
  if (preset === 'all') return keys;
  return keys.filter((k) => ESSENTIAL.includes(k));
}

/** 字段排序：必需 → 番剧 → 切号 → 浏览器自带 → 可选 */
const ORDER = { required: 0, ogv: 1, identity: 2, auto: 3, optional: 4 };

export function sortFields(keys) {
  return keys.slice().sort((a, b) => {
    const d = ORDER[tierOf(a).tier] - ORDER[tierOf(b).tier];
    return d !== 0 ? d : a.localeCompare(b);
  });
}

/** 组装成 Cookie 字符串 */
export function joinCookie(fields, keys) {
  return keys
    .filter((k) => fields[k] !== undefined)
    .map((k) => `${k}=${fields[k]}`)
    .join('; ');
}

/** 面板里的帮助文案 */
export function helperHelp() {
  return [
    '【怎么拿】',
    'F12 → Application → Cookies → https://www.bilibili.com → 全选复制',
    '',
    '把复制到的内容原样粘进上面的框即可 —— 不用整理格式：',
    '· DevTools 的 12 列表格文本（默认就是这个）',
    '· name=value; name=value 字符串',
    '· Chrome 导出的 JSON',
    '',
    '【会保存的】',
    '· SESSDATA —— 登录态。HttpOnly，document.cookie 拿不到，',
    '  只能从 DevTools 面板复制，没有替代方案。',
    '· DedeUserID / DedeUserID__ckMd5 —— 只有切号才用得上，',
    '  缺了切号后前端认不出「我是谁」。',
    '· bili_jct —— 番剧 OGV 必需（POST 版 playview/playurl 要用 csrf）。',
    '  它无法从 SESSDATA 推导，只能一起复制。',
    '',
    '【不保存的】',
    '· sid —— 会话 Cookie，访问 /x/player/wbi/v2 时服务端会自动重发，切号时仍会顺带清理。',
    '· buvid3 / buvid4 / bili_ticket / buvid_fp 等设备字段。',
    '  实测逐个删掉对接口毫无影响（SESSDATA 单独就是 4K），',
    '  而且它们属于浏览器这台设备，不属于任何账号 ——',
    '  存进来只会在切号时被误当成旧号残留删掉。',
    '',
    'Cookie 只写入本机的油猴存储，不会上传到任何地方。'
  ].join('\n');
}
