import { NAME, NS, VERSION } from '../meta.js';
import { scoreCdnUrl } from './patch.js';

/**
 * 日志与运行统计。
 * 环形缓冲保留最近 N 条，方便在设置面板里导出排查信息。
 */
const RING_MAX = 200;
const ring = [];

export const stats = {
  proxyOk: 0,
  proxyFail: 0,
  passthrough: 0,
  cacheServed: 0,
  lastError: '',
  lastEndpoint: '',
  /** 最近一次拿到的播放流信息，供面板实时展示 */
  current: null
};

/** 画质码 → 默认标准分辨率 [宽, 高]（当码流未显式带宽高时兜底） */
export const STD_RESOLUTION = {
  6: [426, 240],
  16: [640, 360],
  32: [852, 480],
  64: [1280, 720],
  74: [1280, 720],
  80: [1920, 1080],
  112: [1920, 1080],
  116: [1920, 1080],
  120: [3840, 2160],
  125: [3840, 2160],
  126: [3840, 2160],
  127: [7680, 4320]
};

/** 画质码 → 名称 */
export const QUALITY_NAME = {
  6: '240P',
  16: '360P',
  32: '480P',
  64: '720P',
  74: '720P60',
  80: '1080P',
  112: '1080P+',
  116: '1080P60',
  120: '4K',
  125: 'HDR',
  126: '杜比视界',
  127: '8K'
};

const CODEC_NAME = { 7: 'AVC', 12: 'HEVC', 13: 'AV1' };

export function qualityName(q) {
  if (q === null || q === undefined) return '—';
  return QUALITY_NAME[q] || 'Q' + q;
}

export function codecName(c) {
  return CODEC_NAME[c] || (c === undefined || c === null ? '—' : 'codec' + c);
}

/** 从播放器 mimeType / codecs 字符串推断 B 站 codecid（7=AVC / 12=HEVC / 13=AV1） */
export function inferCodecFromMime(raw) {
  const s = String(raw || '').toLowerCase();
  if (!s) return null;
  if (/\bav01|\bav1\b/.test(s)) return 13;
  if (/\b(hev|hvc|dvh|hevc|h265|h\.265)/.test(s)) return 12;
  if (/\b(avc|h264|h\.264)/.test(s)) return 7;
  return null;
}

function normalizeHost(rawHost) {
  const s = String(rawHost || '').trim();
  if (!s) return { host: '', score: null };
  const url = /^https?:\/\//i.test(s) ? s : 'https://' + s;
  try {
    const u = new URL(url);
    const full = u.hostname.toLowerCase();
    const score = scoreCdnUrl(url);
    const short = full
      .replace(/\.bilivideo\.(com|cn)$/i, '')
      .replace(/^upos-[a-z0-9]+-(mirror[a-z0-9-]+)$/i, 'upos-$1');
    return { host: short || full, score };
  } catch {
    return { host: s, score: null };
  }
}

/** 记录一次播放流信息；cache=true 表示来自缓存而非新请求 */
export function setCurrentMedia(epId, summary, cache) {
  const vids = (summary && summary.videoStreams) || [];
  if (stats.current && stats.current.videoStreams > 0 && vids.length === 0 && (!summary || !summary.durl)) {
    return;
  }
  const maxVidQuality = vids.reduce((m, v) => Math.max(m, v.id || 0), 0);
  const summaryQ = summary && summary.quality !== undefined ? summary.quality : null;
  const maxQuality = maxVidQuality > 0 ? Math.max(maxVidQuality, summaryQ || 0) : summaryQ;
  // 优先按服务端返回的默认档位取首条匹配流（保留用户编码偏好顺序），不再按最大带宽盲选（否则总偏选 AVC）
  const q = summaryQ && vids.some((v) => v.id === summaryQ) ? summaryQ : maxQuality;
  const primary = vids.find((v) => v.id === q) || vids[0] || null;
  const stdRes = (q !== null && STD_RESOLUTION[q]) || null;
  const width = (primary && primary.width) || (summary && summary.width) || (stdRes ? stdRes[0] : null);
  const height = (primary && primary.height) || (summary && summary.height) || (stdRes ? stdRes[1] : null);
  const codec = (primary && primary.codec) || (summary && summary.codec) || null;
  const kbps =
    primary && primary.bandwidth
      ? Math.round(primary.bandwidth / 1000)
      : summary && summary.kbps
        ? summary.kbps
        : null;
  stats.current = {
    at: Date.now(),
    endpoint: epId,
    quality: q,
    maxQuality,
    fromCache: !!cache,
    videoStreams: vids.length,
    tracks: vids.map((v) => ({
      id: v.id,
      codec: v.codec,
      bandwidth: v.bandwidth,
      width: v.width,
      height: v.height,
      cdnHost: v.cdnHost || '',
      cdnScore: v.cdnScore !== undefined ? v.cdnScore : null
    })),
    audioStreams: (summary && summary.audioStreams) || 0,
    audioLabel: (summary && summary.audioLabel) || '',
    cdnHost: (primary && primary.cdnHost) || (summary && summary.cdnHost) || '',
    cdnScore:
      primary && primary.cdnScore !== undefined && primary.cdnScore !== null
        ? primary.cdnScore
        : summary && summary.cdnScore !== undefined
          ? summary.cdnScore
          : null,
    width,
    height,
    codec,
    kbps,
    durl: (summary && summary.durl) || 0,
    formats: (summary && summary.formats) || []
  };
}

/**
 * 取第一个**数值上非零**的候选。
 *
 * 为什么不能直接 `a || b || c`：播放器字段可能是字符串 `"0"`，
 * 而 `"0"` 在 JS 里是真值 —— 会短路掉后面所有回退，整个读取退化成 0。
 * 实测 `{realQ:'0', nowQ:116}` 用 `||` 得到 0（应 116），
 * `{videoWidth:'0', width:1920}` 得到 0×0（应 1920×1080），
 * 正是这些字段名修正想解决的那个症状。
 */
function firstPositive(...cands) {
  for (const c of cands) {
    const n = Number(c);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return 0;
}

/** 读取页面播放器此刻真实播放状态（只读，不产生副作用） */
export function readPlayerSnapshot() {
  const out = { quality: 0, width: 0, height: 0, codec: null, kbps: 0, cdnHost: '', cdnScore: null };
  let win = null;
  try {
    if (typeof unsafeWindow !== 'undefined' && unsafeWindow) win = unsafeWindow;
  } catch {}
  if (!win && typeof window !== 'undefined') win = window;

  try {
    const p = win && win.player;
    if (p) {
      if (typeof p.getQuality === 'function') {
        const q = p.getQuality();
        // 实测 `getQuality()` 返回对象而非数字，真实档位在 **realQ**；nowQ 恒为 0。
        // realQ 必须排在 nowQ 前面：靠「0 是 falsy」才落到 realQ 太脆，
        // 一旦 nowQ 变成非 0 的中间态（如切换途中的目标档）就会读到错的值。
        const qVal = typeof q === 'number' ? q : q && firstPositive(q.realQ, q.nowQ, q.quality);
        if (qVal > 0) out.quality = qVal;
      }
      if (typeof p.getMediaInfo === 'function') {
        const mi = p.getMediaInfo();
        if (mi && typeof mi === 'object') {
          // 实测 getMediaInfo() 的字段名是 videoWidth / videoHeight，
          // 而旧代码读的是 width / height —— 于是编码、码率、节点全部读不到，
          // 面板只能退回去用接口清单里匹配的那条流，显示的是**标称带宽**而非实测值。
          const vi = mi.videoInfo && typeof mi.videoInfo === 'object' ? mi.videoInfo : {};
          // 别名链必须对称：外层与 videoInfo 两层都要覆盖同一组字段名，
          // 少一个就会在某种播放器形状下静默读到空（面板退回显示标称值）。
          const mime =
            mi.mimeType || mi.videoCodec || mi.codecs || vi.mimeType || vi.codecs || vi.codec || '';
          const inferred = inferCodecFromMime(mime);
          if (inferred) out.codec = inferred;
          const rate = Number(
            mi.videoDataRate || mi.videoBitrate || vi.videoDataRate || vi.videoBitrate || 0
          );
          if (rate > 0) out.kbps = rate >= 100000 ? Math.round(rate / 1000) : Math.round(rate);
          const vHost = mi.videoHost || vi.host || '';
          if (vHost) {
            const h = normalizeHost(vHost);
            out.cdnHost = h.host;
            out.cdnScore = h.score;
          }
          // 宽高必须取自**同一层**：外层有 videoWidth 而 height 只在 videoInfo 里时，
          // 混着读会得到一对来自不同来源的尺寸。
          const tierOuter =
            firstPositive(mi.videoWidth) > 0 && firstPositive(mi.videoHeight) > 0
              ? [firstPositive(mi.videoWidth), firstPositive(mi.videoHeight)]
              : null;
          const tierLegacy =
            firstPositive(mi.width) > 0 && firstPositive(mi.height) > 0
              ? [firstPositive(mi.width), firstPositive(mi.height)]
              : null;
          const tierInner =
            firstPositive(vi.width) > 0 && firstPositive(vi.height) > 0
              ? [firstPositive(vi.width), firstPositive(vi.height)]
              : null;
          const dim = tierOuter || tierLegacy || tierInner;
          const mw = dim ? dim[0] : 0;
          const mh = dim ? dim[1] : 0;
          if (mw > 0 && mh > 0) {
            out.width = mw;
            out.height = mh;
          }
        }
      }
    }
  } catch {}

  /*
   * <video> 兜底只在 getMediaInfo() **没给出**分辨率时使用。
   *
   * 早先这里无条件覆盖：querySelector 按文档顺序返回第一个匹配任一分支的元素，
   * 页头/推广位的 <video> 排在播放器之前时，裸 `video` 分支会赢，把刚刚读到的
   * videoWidth/videoHeight 实测值冲掉 —— 而 getMediaInfo() 才是权威来源。
   */
  if (out.width <= 0 || out.height <= 0) {
    try {
      if (typeof document !== 'undefined' && typeof document.querySelector === 'function') {
        const v =
          document.querySelector('.bpx-player-video-wrap video') ||
          document.querySelector('#bilibili-player video') ||
          document.querySelector('video');
        if (v && v.videoWidth > 0 && v.videoHeight > 0) {
          out.width = v.videoWidth;
          out.height = v.videoHeight;
        }
      }
    } catch {}
  }
  return out;
}

/** 融合接口捕获的流清单与播放器实时状态，得到与 B 站统计信息一致的当前播放快照 */
export function resolveLiveMedia(current = stats.current, snap = readPlayerSnapshot()) {
  if (!current) return null;
  const s = snap || {};
  const tracks = Array.isArray(current.tracks) ? current.tracks : [];
  const maxQuality = current.maxQuality || current.quality || null;

  let playingQ = s.quality > 0 ? s.quality : null;
  if (!playingQ && s.width > 0 && s.height > 0 && tracks.length) {
    const resMatches = tracks.filter((t) => t.width === s.width && t.height === s.height);
    if (resMatches.length) {
      const byCodec = s.codec ? resMatches.find((t) => t.codec === s.codec) : null;
      const byCurQ = resMatches.find((t) => t.id === current.quality);
      playingQ = (byCodec || byCurQ || resMatches[0]).id;
    }
  }
  if (!playingQ) playingQ = current.quality;

  let matched = null;
  if (tracks.length) {
    if (playingQ && s.codec) {
      matched = tracks.find((t) => t.id === playingQ && t.codec === s.codec) || null;
    }
    if (!matched && playingQ) {
      matched = tracks.find((t) => t.id === playingQ) || null;
    }
    if (!matched && s.width > 0 && s.height > 0) {
      matched =
        tracks.find(
          (t) => t.width === s.width && t.height === s.height && (!s.codec || t.codec === s.codec)
        ) ||
        tracks.find((t) => t.width === s.width && t.height === s.height) ||
        null;
    }
  }

  const stdRes = playingQ && STD_RESOLUTION[playingQ] ? STD_RESOLUTION[playingQ] : null;
  const width = s.width || (matched && matched.width) || (stdRes ? stdRes[0] : current.width);
  const height = s.height || (matched && matched.height) || (stdRes ? stdRes[1] : current.height);
  const codec = s.codec || (matched && matched.codec) || current.codec;
  const kbps =
    s.kbps > 0 ? s.kbps : matched && matched.bandwidth ? Math.round(matched.bandwidth / 1000) : current.kbps;
  const cdnHost = s.cdnHost || (matched && matched.cdnHost) || current.cdnHost;
  const cdnScore =
    s.cdnScore !== null && s.cdnScore !== undefined
      ? s.cdnScore
      : matched && matched.cdnScore !== null && matched.cdnScore !== undefined
        ? matched.cdnScore
        : current.cdnScore;

  return {
    ...current,
    quality: playingQ,
    maxQuality,
    width,
    height,
    codec,
    kbps,
    cdnHost,
    cdnScore
  };
}

function now() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

const BADGE_STYLES = {
  info: 'background:#00a396;color:#fff;border-radius:3px;padding:1px 5px;font-size:11px;font-weight:600;',
  warn: 'background:#e6a23c;color:#fff;border-radius:3px;padding:1px 5px;font-size:11px;font-weight:600;',
  error: 'background:#f56c6c;color:#fff;border-radius:3px;padding:1px 5px;font-size:11px;font-weight:600;',
  debug: 'background:#6c757d;color:#fff;border-radius:3px;padding:1px 5px;font-size:11px;font-weight:600;'
};

/** 打印类似 B 站前端包风格的脚本标识横幅 */
export function printBanner() {
  if (typeof console === 'undefined') return;
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const badge1 =
      'background:#00a396;color:#fff;padding:2px 7px;border-radius:3px 0 0 3px;font-weight:bold;font-size:11px;';
    const badge2 =
      'background:#00b4d8;color:#fff;padding:2px 7px;border-radius:0 3px 3px 0;font-weight:bold;font-size:11px;';
    if (NAME && NAME !== NS) {
      const titleStyle = 'color:#00a396;font-size:11px;font-weight:500;margin-left:4px;';
      console.info(`%c ${NS} %c v${VERSION} %c ${NAME}`, badge1, badge2, titleStyle);
    } else {
      console.info(`%c ${NS} %c v${VERSION}`, badge1, badge2);
    }
  } else {
    console.info(NAME && NAME !== NS ? `[${NS}] v${VERSION} · ${NAME}` : `[${NS}] v${VERSION}`);
  }
}

function push(level, args) {
  const line = { t: now(), level, msg: args.map(stringify).join(' ') };
  ring.push(line);
  if (ring.length > RING_MAX) ring.shift();
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const badgeStyle = BADGE_STYLES[level] || BADGE_STYLES.info;
    const method = level === 'warn' ? console.warn : level === 'error' ? console.error : console.info;
    method(`%c ${NS} %c`, badgeStyle, '', ...args);
  } else {
    const prefix = `[${NS}]`;
    if (level === 'warn') console.warn(prefix, ...args);
    else if (level === 'error') console.error(prefix, ...args);
    else console.info(prefix, ...args);
  }
}

function stringify(v) {
  if (typeof v === 'string') return v;
  if (v instanceof Error) return v.message;
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

let debugOn = false;
export function setDebug(on) {
  debugOn = !!on;
}
export function isDebug() {
  return debugOn;
}

export const log = {
  info: (...a) => push('info', a),
  warn: (...a) => push('warn', a),
  error: (...a) => push('error', a),
  debug: (...a) => {
    if (debugOn) push('debug', a);
  }
};

/** 一行描述当前播放流，供日志与面板复用 */
export function describeCurrent() {
  const c = resolveLiveMedia();
  if (!c) return '—';
  return [
    qualityName(c.quality),
    c.maxQuality && c.quality && c.maxQuality > c.quality ? `(可切${qualityName(c.maxQuality)})` : null,
    c.width ? c.width + 'x' + c.height : null,
    codecName(c.codec),
    c.kbps ? c.kbps + 'kbps' : null,
    c.fromCache ? '缓存' : '实时'
  ]
    .filter(Boolean)
    .join(' ');
}

/** 导出为纯文本，供「复制诊断信息」使用。绝不包含完整 SESSDATA。 */
export function exportLog() {
  const head = [
    `${NAME} · 诊断信息`,
    `统计：代理成功 ${stats.proxyOk} / 回退 ${stats.proxyFail} / 放行 ${stats.passthrough} / 缓存命中 ${stats.cacheServed}`,
    `最近播放流：${describeCurrent()}`,
    `最近端点：${stats.lastEndpoint || '-'}`,
    `最近错误：${stats.lastError || '无'}`,
    '-'.repeat(60)
  ].join('\n');
  const body = ring.map((l) => `[${l.t}] ${l.level.toUpperCase().padEnd(5)} ${l.msg}`).join('\n');
  return head + '\n' + body;
}
