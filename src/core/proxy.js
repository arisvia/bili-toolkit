/**
 * 代理编排层 —— 把「页面的播放请求」变成「用 B 账号发出的、参数已抬高并重新签名的请求」。
 *
 * 流水线：
 *   校验白名单 → 查缓存 → 抬高画质参数 → 注入 csrf → 重签 wbi → 用 B 的 Cookie 发送
 *   → 失败时降级重试（换发送方式 / 退回原始参数）→ 仍然失败则交还原页面（走 A）
 *   → 打会员补丁 → 写缓存 → 返回
 */
import { QUALITY_PRESETS, LIVE_QN_PRESETS, STRATEGIES, DEFAULTS } from '../config.js';
import { store } from './store.js';
import { resolveEndpoint } from './endpoints.js';
import { httpRequest, parseJsonSafe } from './transport.js';
import {
  ensureMixinKey,
  invalidateMixinKey,
  getEffectiveCookie,
  hasCookie,
  getBCsrf,
  resolveStrategy,
  isBorrowSameAsBrowser
} from './session.js';
import { parseCookie } from './cookie.js';
import { borrowAccountId, markInvalid, byId } from './accounts.js';
import { signUrl, hasWbiSignature } from './wbi.js';
import {
  patchJsonText,
  scoreCdnUrl,
  extractStreamFileKey,
  extractVipFromNav,
  extractMidFromNav
} from './patch.js';
import { cacheGet, cacheSet, cacheClear, cacheGeneration, coalesce, cacheInfo } from './cache.js';
import { log, stats, setCurrentMedia } from './log.js';
import { recordMediaStreams } from './stream-export.js';

/** nav 端点：-10403 复核账号是否真的失效时用（与 session.js 同一个地址） */
const NAV_URL = 'https://api.bilibili.com/x/web-interface/nav';

function shortCdnHost(rawUrl) {
  if (!rawUrl) return { host: '', score: null };
  try {
    const u = new URL(rawUrl);
    const full = u.hostname.toLowerCase();
    const score = scoreCdnUrl(rawUrl);
    const short = full
      .replace(/\.bilivideo\.(com|cn)$/i, '')
      .replace(/^upos-[a-z0-9]+-(mirror[a-z0-9-]+)$/i, 'upos-$1');
    return { host: short || full, score };
  } catch {
    return { host: '', score: null };
  }
}

function bestAudioLabel(dash) {
  if (!dash || typeof dash !== 'object') return '';
  if (dash.flac && dash.flac.audio) {
    const bw = Number(dash.flac.audio.bandwidth) || 0;
    return bw ? `Hi-Res ${Math.round(bw / 1000)}k` : 'Hi-Res';
  }
  if (dash.dolby && Array.isArray(dash.dolby.audio) && dash.dolby.audio.length) {
    return '杜比全景声';
  }
  if (Array.isArray(dash.audio) && dash.audio.length) {
    const top = dash.audio.reduce((a, b) => (!a || (b.bandwidth || 0) > (a.bandwidth || 0) ? b : a), null);
    if (!top) return '';
    const id = Number(top.id) || 0;
    if (id === 30280) return '192K';
    if (id === 30232) return '132K';
    if (id === 30216) return '64K';
    const bw = Number(top.bandwidth) || 0;
    return bw ? `${Math.round(bw / 1000)}k` : '';
  }
  return '';
}

/** 从 B 的响应里把「实际拿到的播放流」提取出来，用于日志与面板实时展示 */
export function summarize(text) {
  try {
    const o = JSON.parse(text);
    const d = (o && (o.data || o.result)) || null;
    if (!d || typeof d !== 'object') return { quality: null };
    const pu = d.playurl && typeof d.playurl === 'object' ? d.playurl : null;
    const src = pu || (d.video_info && typeof d.video_info === 'object' ? d.video_info : d);

    const videoStreams = [];
    const audioStreams = [];
    const audioTracks = [];
    let primaryUrl = '';
    if (src.dash && Array.isArray(src.dash.video)) {
      for (const v of src.dash.video) {
        if (!v) continue;
        const vUrl = v.baseUrl || v.base_url || '';
        if (!primaryUrl && vUrl) primaryUrl = vUrl;
        const vCdn = shortCdnHost(vUrl);
        videoStreams.push({
          id: v.id,
          codec: v.codecid,
          bandwidth: v.bandwidth,
          width: v.width,
          height: v.height,
          frameRate: v.frameRate || v.frame_rate,
          cdnHost: vCdn.host,
          cdnScore: vCdn.score,
          fileKey: extractStreamFileKey(vUrl)
        });
      }
    }
    if (src.dash && Array.isArray(src.dash.audio)) {
      for (const a of src.dash.audio) {
        if (!a) continue;
        audioStreams.push({ id: a.id, bandwidth: a.bandwidth });
        audioTracks.push({
          id: Number(a.id) || 0,
          bandwidth: Number(a.bandwidth) || 0,
          fileKey: extractStreamFileKey(a.baseUrl || a.base_url || '')
        });
      }
    }
    if (src.dash && src.dash.dolby && Array.isArray(src.dash.dolby.audio)) {
      for (const da of src.dash.dolby.audio) {
        if (!da) continue;
        audioTracks.push({
          id: Number(da.id) || 30250,
          bandwidth: Number(da.bandwidth) || 0,
          fileKey: extractStreamFileKey(da.baseUrl || da.base_url || '')
        });
      }
    }
    if (src.dash && src.dash.flac && src.dash.flac.audio) {
      const fa = src.dash.flac.audio;
      audioTracks.push({
        id: Number(fa.id) || 30251,
        bandwidth: Number(fa.bandwidth) || 0,
        fileKey: extractStreamFileKey(fa.baseUrl || fa.base_url || '')
      });
    }

    const rawFormats = Array.isArray(src.support_formats)
      ? src.support_formats
      : Array.isArray(d.support_formats)
        ? d.support_formats
        : [];
    const formats = rawFormats.length
      ? rawFormats.map((f) => (f && typeof f === 'object' ? f.quality : f)).filter(Boolean)
      : Array.isArray(src.accept_quality)
        ? src.accept_quality
        : Array.isArray(d.accept_quality)
          ? d.accept_quality
          : [];

    let durlKbps = null;
    const durlList = Array.isArray(src.durl) ? src.durl : [];
    if (durlList.length && durlList[0]) {
      if (!primaryUrl && durlList[0].url) primaryUrl = durlList[0].url;
      if (durlList[0].size && durlList[0].length) {
        const durSec = durlList[0].length / 1000;
        if (durSec > 0) durlKbps = Math.round((durlList[0].size * 8) / durSec / 1000);
      }
    }

    // 直播端点（getRoomPlayInfo）结构：data.playurl_info.playurl.stream[].format[].codec[]
    let liveQuality = null;
    let liveCodec = null;
    let liveFormats = [];
    if (
      !videoStreams.length &&
      !durlList.length &&
      d.playurl_info &&
      d.playurl_info.playurl &&
      Array.isArray(d.playurl_info.playurl.stream)
    ) {
      for (const stream of d.playurl_info.playurl.stream) {
        for (const fmt of (stream && stream.format) || []) {
          for (const c of (fmt && fmt.codec) || []) {
            if (!c) continue;
            if (liveQuality === null && c.current_qn !== undefined)
              liveQuality = Number(c.current_qn) || null;
            if (!liveFormats.length && Array.isArray(c.accept_qn) && c.accept_qn.length) {
              liveFormats = c.accept_qn.slice();
            }
            if (!liveCodec && c.codec_name) {
              const cn = String(c.codec_name).toLowerCase();
              if (cn.includes('av1')) liveCodec = 13;
              else if (cn.includes('hevc') || cn.includes('h265')) liveCodec = 12;
              else if (cn.includes('avc') || cn.includes('h264')) liveCodec = 7;
            }
            if (!primaryUrl && Array.isArray(c.url_info) && c.url_info[0] && c.url_info[0].host) {
              primaryUrl = c.url_info[0].host + (c.base_url || '');
            }
            if (liveQuality !== null && primaryUrl) break;
          }
          if (liveQuality !== null && primaryUrl) break;
        }
        if (liveQuality !== null && primaryUrl) break;
      }
      if (
        !liveFormats.length &&
        Array.isArray(d.playurl_info.playurl.g_qn_desc) &&
        d.playurl_info.playurl.g_qn_desc.length
      ) {
        liveFormats = d.playurl_info.playurl.g_qn_desc.map((x) => x && x.qn).filter(Boolean);
      }
    }

    const cdn = shortCdnHost(primaryUrl);
    return {
      quality: src.quality !== undefined ? src.quality : liveQuality,
      videoStreams,
      audioTracks,
      audioStreams: audioStreams.length,
      audioLabel: bestAudioLabel(src.dash),
      cdnHost: cdn.host,
      cdnScore: cdn.score,
      codec: src.video_codecid || src.codecid || liveCodec || null,
      kbps: durlKbps,
      durl: durlList.length,
      formats: formats.length ? formats : liveFormats,
      timelength: src.timelength
    };
  } catch {
    return { quality: null };
  }
}

/** 基础请求头：过滤掉不该转发的头 */
function buildHeaders(src, method) {
  const out = {
    Accept: '*/*',
    'Accept-Language': 'zh-CN,zh;q=0.9',
    Origin: 'https://www.bilibili.com',
    Referer: 'https://www.bilibili.com/'
  };
  const blocked = /^(cookie|host|origin|referer|content-length|connection|sec-|accept-encoding)$/i;
  for (const [k, v] of Object.entries(src || {})) {
    if (!blocked.test(k)) out[k] = String(v);
  }
  if (method === 'POST') out['Content-Type'] = out['Content-Type'] || 'application/json';
  return out;
}

/* ------------------------------------------------------------------ *
 * 参数改写
 * ------------------------------------------------------------------ */
function applyQuality(ep, url) {
  if (ep.kind === 'live') {
    url.searchParams.set('qn', String(LIVE_QN_PRESETS[store.getLiveQn()] || LIVE_QN_PRESETS.max));
    return;
  }
  // 服务端把 qn 当作「返回码流的上限」：客户端不主动抬高，就拿不到更高的画质。
  const preset = QUALITY_PRESETS[store.getQuality()] || QUALITY_PRESETS.max;
  const origFnval = Number(url.searchParams.get('fnval')) || 0;
  const nextFnval = (origFnval & 16) !== 0 ? origFnval | preset.fnval : preset.fnval;
  url.searchParams.set('qn', String(preset.qn));
  url.searchParams.set('fnval', String(nextFnval));
  url.searchParams.set('fnver', '0');
  url.searchParams.set('fourk', String(preset.fourk));
  url.searchParams.set('otype', 'json');
  url.searchParams.set('platform', 'pc');
  url.searchParams.set('high_quality', '1');
  url.searchParams.delete('try_look'); // 试看限定由服务端控制，这里不主动请求
  // 新版番剧页会带 is_qn_trial=1（未登录/非会员的试看标记）；带着它请求 B 的会员画质
  // 会被服务端降级成试看流，必须删掉，让 qn=127 真正按大会员档位取流。
  url.searchParams.delete('is_qn_trial');
}

/** 把 csrf 写进 body（JSON 或 form-urlencoded） */
function injectCsrf(body, csrf) {
  if (!body || !csrf) return body;
  const s = String(body);
  if (s.trim().startsWith('{')) {
    try {
      const o = JSON.parse(s);
      if (o && typeof o === 'object') {
        o.csrf = csrf;
        return JSON.stringify(o);
      }
    } catch {
      /* 交给下面的正则兜底 */
    }
  }
  if (/csrf=/.test(s)) return s.replace(/(csrf=)[^&]*/g, '$1' + csrf);
  return (s ? s + (s.endsWith('&') ? '' : '&') : '') + 'csrf=' + encodeURIComponent(csrf);
}

/** 反向操作：把 body 里的 csrf 删干净（借用源没有 csrf 时用） */
function stripCsrf(body) {
  const s = String(body || '');
  if (!s) return s;
  if (s.trim().startsWith('{')) {
    try {
      const o = JSON.parse(s);
      if (o && typeof o === 'object') {
        delete o.csrf;
        return JSON.stringify(o);
      }
    } catch {
      /* 交给下面的正则兜底 */
    }
  }
  return s
    .replace(/(^|&)csrf=[^&]*/g, '')
    .replace(/(^|&)csrf_token=[^&]*/g, '')
    .replace(/^&/, '');
}

/**
 * 准备最终的请求：抬高参数 + 注入 csrf + 重签 wbi。
 * @returns {{url:string, body:string, originalUrl:string, originalBody:string, upgraded:boolean, signed:boolean, note?:string}}
 *
 * `originalBody` 是**没有注入 B 的 csrf** 的 body，专门给「参数被拒后退回原始参数重试」用。
 * 拿不到时为空串（GET 请求）。`originalUrl` 同理（borrow 源没有 csrf 时已删掉页面那个）。
 */
async function prepare(ep, method, rawUrl, rawBody, sameAsBrowser = false) {
  const url = new URL(rawUrl);
  applyQuality(ep, url);

  let csrf = '';
  if (ep.csrf) {
    if (sameAsBrowser) {
      let docCsrf = '';
      try {
        const dp = parseCookie((typeof document !== 'undefined' && document.cookie) || '');
        docCsrf = dp.bili_jct || dp['bili-jct'] || '';
      } catch {}
      csrf = docCsrf || getBCsrf();
    } else {
      csrf = getBCsrf();
    }
  }
  if (csrf) {
    url.searchParams.set('csrf', csrf);
    url.searchParams.delete('csrf_token');
  } else if (ep.csrf) {
    // 借用源没有 csrf 时必须**删掉页面自带的**那个：留下就是拿 A 的 csrf 配 B 的
    // SESSDATA 发出去（findings §13），服务端只会回 -111，比不带更难查。
    url.searchParams.delete('csrf');
    url.searchParams.delete('csrf_token');
  }

  // 「原始参数」必须把画质参数退回页面值，同时维持 csrf 与当前 Cookie 同源：
  // 退回重试仍使用同源 Cookie，绝不能把 A 的 csrf 发出去。
  let originalUrl = rawUrl;
  if (ep.csrf) {
    const origU = new URL(rawUrl);
    if (csrf) {
      origU.searchParams.set('csrf', csrf);
      origU.searchParams.delete('csrf_token');
    } else {
      origU.searchParams.delete('csrf');
      origU.searchParams.delete('csrf_token');
    }
    originalUrl = origU.href;
  }

  let body =
    method === 'POST' && rawBody
      ? csrf
        ? injectCsrf(rawBody, csrf)
        : ep.csrf
          ? stripCsrf(rawBody)
          : rawBody
      : '';

  // 重试要用的「维持当前 csrf（或已删净 A 的 csrf）」的原始参数 body。
  const originalBody =
    method === 'POST' && rawBody
      ? ep.csrf
        ? csrf
          ? injectCsrf(rawBody, csrf)
          : stripCsrf(rawBody)
        : rawBody
      : '';

  // wbi 签名：参数动过就必须重签，否则 -403
  const needsSign = ep.wbi === 'required' || (ep.wbi === 'if-present' && hasWbiSignature(url));
  if (!needsSign) {
    return { url: url.href, body, originalUrl, originalBody, upgraded: true, signed: false };
  }

  const mixinKey = await ensureMixinKey();
  if (!mixinKey) {
    if (ep.wbi === 'required') {
      // 拿不到密钥就不要改参数，否则签名必挂；退回原样请求，至少能播放。
      // 这个状态必须让用户看得见 —— 否则表现为「画质死活不升级」且毫无线索。
      stats.signedFallback = (stats.signedFallback || 0) + 1;
      const note = '缺少 wbi 密钥，已退回原始参数（画质不升级）';
      log.warn(ep.id, note);
      return {
        url: originalUrl,
        body: originalBody,
        originalUrl,
        originalBody,
        upgraded: false,
        signed: false,
        note
      };
    }
    return {
      url: url.href,
      body,
      originalUrl,
      originalBody,
      upgraded: true,
      signed: false,
      note: '缺少 wbi 密钥，参数已抬高但未重签'
    };
  }

  const signed = signUrl(url, mixinKey);
  return { url: signed.href, body, originalUrl, originalBody, upgraded: true, signed: true };
}

/* ------------------------------------------------------------------ *
 * 发送（含策略重试）
 * ------------------------------------------------------------------ */
async function sendWithB(method, url, headers, body, deadline, sameAsBrowser = false) {
  if (sameAsBrowser) {
    const remaining = deadline ? deadline - Date.now() : DEFAULTS.timeoutMs;
    if (remaining <= 500) {
      return { ok: false, status: 0, text: '', headersRaw: '', error: 'deadline-exceeded' };
    }
    // 同号时直接走浏览器原生 Cookie 罐：不设 anonymous:true、不覆盖 cookie，
    // 既避免 HttpOnly SESSDATA 轮换后池内副本过期，也避开管理器丢弃自定义 Cookie 的兼容性问题。
    return httpRequest({
      method,
      url,
      headers,
      body,
      timeout: Math.min(DEFAULTS.timeoutMs, remaining)
    });
  }
  const cookie = getEffectiveCookie();
  const strategy = await resolveStrategy();
  const order = [strategy, ...STRATEGIES.map((_, i) => i).filter((i) => i !== strategy)];

  let lastErr = '';
  for (let attempt = 0; attempt < order.length; attempt++) {
    const remaining = deadline ? deadline - Date.now() : DEFAULTS.timeoutMs;
    if (remaining <= 500) {
      lastErr = lastErr || 'deadline-exceeded';
      break;
    }
    const perAttemptTimeout = Math.min(DEFAULTS.timeoutMs, remaining);
    const res = await httpRequest({
      method,
      url,
      headers,
      body,
      cookie,
      strategyIdx: order[attempt],
      timeout: perAttemptTimeout
    });
    // 有 HTTP 结果就直接交给上层判断业务码；只有纯网络错误才值得换一种发送方式
    if (res.ok || res.text) return res;
    lastErr = res.error || 'http' + res.status;
    if (attempt < order.length - 1 && (!deadline || deadline - Date.now() > 1500)) {
      log.warn(`发送方式 ${order[attempt] + 1} 失败（${lastErr}），换下一种重试`);
    } else if (attempt < order.length - 1) {
      break;
    }
  }
  return { ok: false, status: 0, text: '', headersRaw: '', error: lastErr || 'unknown' };
}

/* ------------------------------------------------------------------ *
 * mode: proxy
 * ------------------------------------------------------------------ */
/**
 * 归一化缓存键：只保留决定响应内容的业务主键与当前代理配置，
 * 屏蔽 gaia_source / session / w_rid / wts / is_qn_trial 等动态参数，
 * 让 prefetch 预热能被播放器的真实请求命中。
 *
 * 约束（改动前先读，违反任何一条都会静默坏掉）：
 *   · 键必须带端点 id。4 个番剧端点共享 `ep=<id>`，而响应形状不同
 *     （`data.playurl` vs `result.video_info`），coalesce 会把一个的响应喂给另一个。
 *   · drm_tech_type 必须进键。DRM 变体的 baseUrl 可能是另一套地址，不能互换。
 *   · 番剧按 ep_id 成键、**不带 cid**（播放器请求就不带 cid，带上反而撞不上）。
 *   · season_id 不用：它标识整季，同季不同集会得到同一个键 → 跨集串流。
 */
export function cacheKey(ep, url, body) {
  let identity = '';
  try {
    const u = new URL(url);
    const sp = u.searchParams;
    const parts = [];
    const bvid = sp.get('bvid');
    const avid = sp.get('avid') || sp.get('aid');
    const cid = sp.get('cid');
    const epId = sp.get('ep_id');
    // season_id 刻意不用（见函数头）：这类请求无法安全标识一集，返回 null
    const roomId = sp.get('room_id');
    if (roomId) {
      parts.push('room=' + roomId);
    } else if (epId) {
      // 番剧：ep_id 唯一标识一集。故意不带 cid（见函数头）
      parts.push('ep=' + epId);
    } else {
      // UGC：同一 bvid 下有多个分P，只有 cid 能区分
      if (bvid) parts.push('bvid=' + bvid);
      else if (avid) parts.push('avid=' + avid);
      if (!cid) return null;
      parts.push('cid=' + cid);
    }
    // drm_tech_type 必须进键（见函数头）
    const drm = sp.get('drm_tech_type');
    if (drm) parts.push('drm=' + drm);
    if (!parts.length) return null;
    identity = parts.join('&');
  } catch {
    return null;
  }
  const cfgKey =
    (ep.kind === 'live' ? store.getLiveQn() : store.getQuality()) +
    ':' +
    store.getCodec() +
    ':' +
    store.getAudioPref() +
    ':' +
    store.getCdnMode() +
    ':' +
    store.getRegion() +
    ':' +
    (store.isPatchUi() ? '1' : '0');
  // 借用范围必须进键：同一集在「仅番剧」与「全部」下走的是不同链路（后者才代理）。
  const scopeKey = ep.kind === 'live' ? 'live' : store.getBorrowScope();
  return `${ep.id}|${identity}|${scopeKey}|${cfgKey}|${body ? body.length + ':' + body.slice(0, 64) : ''}`;
}

/**
 * 这些业务码很可能是「抬高参数 / 重签名」引起的，用原始参数再试一次。
 * 其它码（如 -10403 大会员专享、-101 未登录）重试没有意义，直接回退或切换账号。
 */
const RETRY_ON_ORIGINAL = new Set([-400, -403, -404, -405, -412]);

/**
 * -10403 是「这一集你没权限」，**不是**「账号失效了」。
 * 它覆盖地区/版权限制、单点付费、充电专属与真正的权益不足，前三种与账号健康无关。
 * 而失效标记不会自愈，只能手动重探 —— 所以一律先用 nav 复核账号本身。
 * 文案正则只作快速放行：命中就必然是内容限制，连 nav 都不用发。
 */
const CONTENT_RESTRICTION_RE =
  /地区|区域|版权|境外|境内|付费|单点|购买|点播|充电|限免|仅限|area|region|copyright/i;

/** 文案已明确指向内容限制时，连 nav 复核都省掉 */
function isContentRestrictionByMessage(message) {
  return CONTENT_RESTRICTION_RE.test(String(message || ''));
}

/**
 * 用 nav 复核借用源账号是否还健康。判据必须保守 —— 标失效不可自愈，
 * 而复核本身可能因与账号健康无关的原因失败。**只有**这两种情况允许标失效：
 * nav 明确说该账号没登录，或确认是该账号且会员掉了。
 * 其余（网络失败 / 非成功信封 / 返回的 mid 不是该账号）一律不判死。
 *
 * @returns {Promise<{alive:boolean, vip:boolean, reason:string}>}
 */
async function verifyBorrowAccount(accountId, deadline) {
  try {
    const remaining = deadline ? deadline - Date.now() : 4000;
    if (remaining <= 800) return { alive: true, vip: true, reason: 'verify-budget-exhausted' };
    const acc = byId(accountId);
    if (!acc || !acc.cookie) return { alive: false, vip: false, reason: 'no-account' };
    const res = await httpRequest({
      method: 'GET',
      url: NAV_URL,
      headers: { Referer: 'https://www.bilibili.com/' },
      // 必须远小于钩子的 15s 总预算：failover 最多两轮，两轮各等 10s 就会超时
      timeout: Math.min(4000, remaining),
      cookie: acc.cookie,
      strategyIdx: Math.max(0, store.getStrategy())
    });
    if (!res.ok) return { alive: true, vip: true, reason: 'nav-unreachable' };

    const json = parseJsonSafe(res.text);
    if (!json) return { alive: true, vip: true, reason: 'nav-not-json（风控页/HTML），不判死' };
    // 只有 -101「未登录」是明确的死亡判决，其它业务码都是「复核没做成」
    if (json.code === -101) return { alive: false, vip: false, reason: 'nav code=-101 未登录' };
    if (json.code !== 0 || !json.data) {
      return { alive: true, vip: true, reason: `nav code=${json.code}（非成功信封），不判死` };
    }

    // 身份核对：nav 回的不是这个账号 → Cookie 没送出去，读到的权益属于浏览器那个号
    const who = extractMidFromNav(res.text);
    if (who.mid && acc.mid && String(who.mid) !== String(acc.mid)) {
      return {
        alive: true,
        vip: true,
        reason: `nav 返回 mid=${who.mid} ≠ 账号 mid=${acc.mid}（Cookie 未送达），不判死`
      };
    }

    const vip = extractVipFromNav(res.text);
    return {
      alive: true,
      vip: Number(vip.vipStatus) === 1,
      reason: `nav vipStatus=${vip.vipStatus}`
    };
  } catch (e) {
    // 复核出错绝不标失效：宁可本集降级，也不凭网络抖动把好账号打死
    return { alive: true, vip: true, reason: 'verify-error:' + ((e && e.message) || e) };
  }
}

/**
 * 判定这次业务错误是否应把借用源标为失效。
 * @returns {Promise<boolean>} true = 确认账号失效，可以 markInvalid
 */
async function shouldMarkAccountInvalid(code, message, accountId, deadline) {
  /*
   * -101 与 -10403 同样可能误杀：浏览器未登录且管理器送不出指定 Cookie 时，
   * 每个代理请求都是匿名发出，服务端回 -101 —— 健康的号会被标失效且不自愈。
   */
  if (code !== -101 && code !== -10403) return false;
  if (code === -10403 && isContentRestrictionByMessage(message)) {
    log.info(`-10403 文案指向内容限制，不复核账号：${String(message).slice(0, 40)}`);
    return false;
  }

  const v = await verifyBorrowAccount(accountId, deadline);
  if (!v.alive || !v.vip) {
    log.warn(`${code} 经 nav 复核确认账号失效（${v.reason}），标记为失效`);
    return true;
  }
  log.info(`${code} 经 nav 复核账号正常（${v.reason}），不标失效`);
  return false;
}

/** 按用户设定的借用范围（全部 / 仅番剧 / 仅视频）决定当前端点是否走代理 */
export function matchesBorrowScope(ep, scope = store.getBorrowScope()) {
  if (!ep || scope === 'all' || !scope) return true;
  const isBangumi = ep.kind === 'ogv' || String(ep.id || '').startsWith('pgc-');
  if (scope === 'ogv') return isBangumi;
  if (scope === 'video') return ep.kind === 'video' && !isBangumi;
  return true;
}

/**
 * 识别 B 站匿名/未登录态返回的 UGC playurl 指纹（findings §3）：
 * `dash.video` 最高只有 32（480P），但 `quality` 仍虚报 >= 64 且 `support_formats` 仍列出 1080P+。
 * 仅对普通视频（排除 pgc-/pugv- 试看）且参数已抬高时启用，避免误伤番剧/课程试看流。
 */
export function isAnonymousPlayurlResponse(ep, prep, summary) {
  if (!ep || ep.kind !== 'video') return false;
  const id = String(ep.id || '');
  if (id.startsWith('pgc-') || id.startsWith('pugv-')) return false;
  if (!prep || !prep.upgraded) return false;
  if (!summary || !Array.isArray(summary.videoStreams) || !summary.videoStreams.length) return false;
  const maxVidQ = summary.videoStreams.reduce((m, v) => Math.max(m, Number(v && v.id) || 0), 0);
  const formats = Array.isArray(summary.formats) ? summary.formats : [];
  return (
    maxVidQ > 0 && maxVidQ <= 32 && Number(summary.quality) >= 64 && formats.some((q) => Number(q) >= 80)
  );
}

export async function handleProxy(ep, msg) {
  const method = msg.method || 'GET';
  const ttl = store.getCacheTtl();
  // key 为 null 表示「无法安全地标识这一集」（通常是缺 cid），此时一律不读不写缓存：
  // 宁可多发一次请求，也不能把别的集/别的账号的播放地址喂给播放器。
  const key = cacheKey(ep, msg.url, method === 'POST' ? msg.body : '');

  const cached = key ? cacheGet(key) : undefined;
  if (cached) {
    stats.cacheServed++;
    log.debug(`[缓存命中] ${ep.id}`);
    setCurrentMedia(ep.id, cached.summary, true);
    recordMediaStreams(ep.id, cached.body, msg.url);
    return {
      passthrough: false,
      status: cached.status,
      statusText: 'OK',
      body: cached.body,
      headersRaw: cached.headersRaw,
      cached: true
    };
  }

  // 记下发起时的借用来源。切号 / 改借用源会 resetCache()，
  // 但已经在途的请求不受影响 —— 它回来时若还按原样写进缓存，
  // 就会把上一个账号的播放地址继续供出去最多一个 TTL（默认 120 秒）。
  // 用代际号比对：缓存被清空过就不写，宁可不缓存也不能供错号的响应。
  const myGen = cacheGeneration();
  const deadline = Date.now() + Math.max(3000, DEFAULTS.timeoutMs - 1000);

  const result = await coalesce(key, async () => {
    const headers = buildHeaders(msg.headers, method);
    const triedIds = new Set();

    for (let failover = 0; failover < 2; failover++) {
      if (failover > 0 && deadline - Date.now() < 1500) break;
      const curBorrowId = borrowAccountId();
      if (curBorrowId) triedIds.add(curBorrowId);
      const sameAsBrowser = isBorrowSameAsBrowser();

      const prep = await prepare(ep, method, msg.url, msg.body, sameAsBrowser);
      let res = await sendWithB(method, prep.url, headers, prep.body, deadline, sameAsBrowser);
      let usedOriginalFallback = false;

      // 业务错误：签名/参数被拒则退回未抬高参数的原始请求再试一次
      let json = parseJsonSafe(res.text);
      if (
        res.ok &&
        json &&
        json.code !== 0 &&
        prep.upgraded &&
        RETRY_ON_ORIGINAL.has(json.code) &&
        deadline - Date.now() > 1000
      ) {
        usedOriginalFallback = true;
        // -403 可能是跨零点 wbi 密钥轮换导致，立即失效缓存密钥以便下次请求拉新
        if (json.code === -403 && prep.signed) invalidateMixinKey();
        log.warn(`${ep.id} 参数被拒（code=${json.code}），退回原始参数重试`);
        // 必须连 body 一起退回：POST 端点（/ogv/player/playview、/ogv/player/playurl）是 csrf:true，
        // prepare() 已把 B 的 bili_jct 写进 prep.body。这里若还用 msg.body，
        // 等于把 A 的 csrf 配 B 的 SESSDATA 发出去 —— 服务端必然再拒一次，
        // 重试对最需要它的番剧端点反而永远失败。
        res = await sendWithB(
          method,
          prep.originalUrl,
          buildHeaders(msg.headers, method),
          prep.originalBody,
          deadline,
          sameAsBrowser
        );
        json = parseJsonSafe(res.text);
      }

      if (!res.ok) {
        stats.proxyFail++;
        stats.lastError = `${ep.id} ${res.error || 'HTTP ' + res.status}`;
        log.warn(`代理失败 ${ep.id}：${res.error || 'HTTP ' + res.status}，已回退为 A 账号原始请求`);
        return { passthrough: true };
      }

      if (json && json.code !== 0) {
        stats.proxyFail++;
        stats.lastError = `${ep.id} code=${json.code} ${json.message || ''}`;
        log.warn(`代理返回业务错误 ${ep.id}：code=${json.code} ${json.message || ''}`);
        if (sameAsBrowser) {
          // 同号走浏览器原生登录态，不凭瞬时页面错误把池内账号标死，直接回退原请求
          return { passthrough: true };
        }
        // -10403 默认不是「账号坏了」，必须经 nav 复核才允许标失效（见 shouldMarkAccountInvalid）。
        const confirmed = curBorrowId
          ? await shouldMarkAccountInvalid(json.code, json.message, curBorrowId, deadline)
          : false;
        if (confirmed && curBorrowId) {
          markInvalid(curBorrowId, `${json.code} ${json.message || ''}`);
          const nextBorrowId = borrowAccountId();
          // 池内仍有其他可用大会员账号时自动切换重试一次，避免当次播放直接降级
          if (failover === 0 && nextBorrowId && !triedIds.has(nextBorrowId) && deadline - Date.now() > 1500) {
            log.info(`已自动切换至备用账号重试 ${ep.id}`);
            continue;
          }
        }
        return { passthrough: true };
      }

      const rawSummary =
        !sameAsBrowser && ep.kind === 'video' && prep.upgraded && !usedOriginalFallback
          ? summarize(res.text)
          : null;
      if (!sameAsBrowser && rawSummary && isAnonymousPlayurlResponse(ep, prep, rawSummary)) {
        stats.proxyFail++;
        const msgErr = `${ep.id} 疑似匿名响应（仅 480P / quality=${rawSummary.quality}，借用 Cookie 可能未送达或已失效）`;
        stats.lastError = msgErr;
        log.warn(msgErr);
        const v = curBorrowId
          ? await verifyBorrowAccount(curBorrowId, deadline)
          : { alive: true, vip: true, reason: 'no-id' };
        if ((!v.alive || !v.vip) && curBorrowId) {
          log.warn(`匿名 480P 经 nav 复核确认账号失效（${v.reason}），标记为失效`);
          markInvalid(curBorrowId, `匿名响应 ${v.reason}`);
          const nextBorrowId = borrowAccountId();
          if (failover === 0 && nextBorrowId && !triedIds.has(nextBorrowId) && deadline - Date.now() > 1500) {
            log.info(`已自动切换至备用账号重试 ${ep.id}`);
            continue;
          }
        }
        // 不缓存疑似匿名 480P 响应，交还页面走浏览器原生登录态播放
        return { passthrough: true };
      }

      const patched = patchJsonText(res.text, {
        patchVip: store.isPatchUi(),
        region: store.getRegion(),
        codec: store.getCodec(),
        audio: store.getAudioPref(),
        cdnMode: store.getCdnMode()
      });
      const summary = summarize(patched);
      const effectiveUpgraded = prep.upgraded && !usedOriginalFallback;
      const viaTag = sameAsBrowser ? '，浏览器原生登录态' : '';
      stats.proxyOk++;
      stats.lastEndpoint = ep.id;
      stats.lastError = '';
      setCurrentMedia(ep.id, summary, false);
      recordMediaStreams(ep.id, patched, msg.url);
      log.info(
        `代理成功 ${ep.id}${effectiveUpgraded ? '（已抬高画质参数' + (prep.signed ? '并重签 wbi' : '') + viaTag + '）' : '（原始参数' + viaTag + '）'}` +
          ` 画质=${summary.quality ?? '-'} 码流=${summary.videoStreams.length} 条` +
          (prep.note ? ` [${prep.note}]` : '')
      );
      return {
        passthrough: false,
        status: res.status,
        statusText: res.statusText || 'OK',
        body: patched,
        headersRaw: res.headersRaw,
        summary,
        upgraded: effectiveUpgraded,
        usedOriginalFallback
      };
    }

    return { passthrough: true };
  });

  // 参数被拒后退回的响应绝不缓存；仅因瞬时缺 wbi 密钥未抬高时用 5s 短缓存，避免把低画质锁死 120s
  const effectiveTtl = result.usedOriginalFallback
    ? 0
    : result.upgraded === false
      ? Math.min(ttl, 5000)
      : ttl;
  if (key && !result.passthrough && effectiveTtl > 0 && myGen === cacheGeneration()) {
    cacheSet(
      key,
      {
        status: result.status,
        statusText: result.statusText,
        body: result.body,
        headersRaw: result.headersRaw,
        summary: result.summary
      },
      effectiveTtl
    );
  }
  return result;
}

/**
 * 识别「不应改写为 PC 4K DASH」的预览类请求：
 *   1. B 站首页（www.bilibili.com/）上的卡片悬停预览；
 *   2. 显式要求 HTML5 / 单文件 durl（platform=html5 或 fnval=1）的请求 —— 强改 fnval=4048 会令响应缺失 durl 导致预览黑屏。
 */
export function isPreviewOnlyRequest(ep, rawUrl) {
  if (!ep || ep.kind === 'live') return false;
  try {
    if (
      typeof location !== 'undefined' &&
      location.hostname === 'www.bilibili.com' &&
      (location.pathname === '/' || location.pathname === '/index.html')
    ) {
      return true;
    }
  } catch {}
  try {
    const u = new URL(rawUrl);
    const platform = (u.searchParams.get('platform') || '').toLowerCase();
    const fnval = u.searchParams.get('fnval');
    if (platform === 'html5' || fnval === '1') return true;
  } catch {}
  return false;
}

/* ------------------------------------------------------------------ *
 * 对外入口
 * ------------------------------------------------------------------ */
/**
 * 处理来自主世界钩子的一条请求。
 * @returns {Promise<object>} 至少包含 passthrough:boolean
 */
export async function handleRequest(msg) {
  const ep = resolveEndpoint(msg.url, msg.method);
  if (!ep) return { passthrough: true };
  if (!store.isEnabled() || !hasCookie() || !matchesBorrowScope(ep) || isPreviewOnlyRequest(ep, msg.url)) {
    stats.passthrough++;
    return { passthrough: true };
  }

  try {
    return await handleProxy(ep, msg);
  } catch (e) {
    stats.proxyFail++;
    stats.lastError = String((e && e.message) || e);
    log.error('代理异常', e);
    return { passthrough: true };
  }
}

/**
 * 预热缓存：在播放器发起首个 playurl 之前就把 B 侧的响应准备好。
 * 这是「首次打开就能出大会员画质、且不必反复切选集」的关键优化。
 */
export function prefetch(url, method, body, headers) {
  return handleRequest({ url, method: method || 'GET', body: body || '', headers: headers || {} }).catch(
    () => null
  );
}

export function resetCache() {
  cacheClear();
}

/** 转发缓存模块的统计，供 UI 显示 */
export function cacheStats() {
  return cacheInfo();
}
