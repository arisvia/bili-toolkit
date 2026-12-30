/** 只读内存流导出：DASH/durl 解析、页面分 P 识别与 FFmpeg/Aria2 命令生成（直链不落盘不进日志）。 */
import { STD_RESOLUTION, QUALITY_NAME, codecName, extractRouteIdentity } from './log.js';

const DEFAULT_REFERER = 'https://www.bilibili.com/';
const EMPTY_MEDIA = Object.freeze({
  bvid: '',
  cid: '',
  epId: '',
  title: '',
  pageIndex: 1,
  partTitle: '',
  quality: null,
  videoTracks: [],
  audioTracks: [],
  durlTracks: [],
  updatedAt: 0
});

let currentMedia = { ...EMPTY_MEDIA };
const pagesCache = new Map();
const listeners = new Set();

function getPageWindow() {
  try {
    if (typeof unsafeWindow !== 'undefined' && unsafeWindow) return unsafeWindow;
  } catch {
    /* ignore */
  }
  try {
    if (typeof window !== 'undefined' && window) return window;
  } catch {
    /* ignore */
  }
  return null;
}

/** 订阅当前播放流变化；回调参数不含任何持久副作用。 */
export function onMediaUpdate(fn) {
  if (typeof fn === 'function') listeners.add(fn);
  return () => listeners.delete(fn);
}

function notifyUpdate() {
  for (const fn of listeners) {
    try {
      fn(currentMedia);
    } catch {
      /* ignore */
    }
  }
}

export function getCurrentMedia() {
  return currentMedia;
}

/** 生成用于 UI 增量比对的指纹（不含直链 URL）。 */
export function streamSummaryKey(media = currentMedia) {
  if (!media) return '';
  const v = (media.videoTracks || []).map((t) => `${t.id}:${t.codec}:${t.bandwidth || 0}`).join(',');
  const a = (media.audioTracks || []).map((t) => `${t.id}:${t.bandwidth || 0}`).join(',');
  const d = (media.durlTracks || []).map((t) => `${t.quality || 0}:${t.size || 0}`).join(',');
  return `${media.bvid || ''}|${media.epId || ''}|${media.cid || ''}|${media.pageIndex || 1}|${media.title || ''}|${v}|${a}|${d}`;
}

/** 清洗文件名：去除路径分隔符、控制字符及尾随空白/点号。 */
export function sanitizeFilename(name) {
  const cleaned = String(name || '')
    .replace(/[\\/:*?"<>|\x00-\x1f\x7f]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/g, '')
    .trim()
    .slice(0, 120);
  return cleaned || 'bilibili_video';
}

/** 对双引号包裹的命令行参数进行转义，防止文件名/特殊字符破坏命令边界。 */
export function escapeShellArg(value) {
  return String(value || '')
    .replace(/[\r\n\x00]/g, '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\$/g, '\\$')
    .replace(/`/g, '\\`');
}

function cleanCommandUrl(url) {
  return String(url || '').replace(/[\r\n\x00"]/g, '');
}

/** 仅从页面已有 __INITIAL_STATE__ 或内存缓存获取当前视频的分 P 列表。 */
export function getKnownPages(bvid) {
  try {
    const win = getPageWindow();
    const state = win && win.__INITIAL_STATE__;
    if (state) {
      const stateBvid = (state.videoData && state.videoData.bvid) || state.bvid || '';
      if (!bvid || !stateBvid || stateBvid === bvid) {
        const rawPages = (state.videoData && state.videoData.pages) || state.pages;
        if (Array.isArray(rawPages) && rawPages.length > 0) {
          const list = rawPages.map((p, idx) => ({
            page: Number(p.page) || idx + 1,
            cid: String(p.cid || ''),
            part: String(p.part || '').trim()
          }));
          if (stateBvid) pagesCache.set(stateBvid, list);
          if (bvid) pagesCache.set(bvid, list);
          return list;
        }
        if (state.ugc_season && Array.isArray(state.ugc_season.sections)) {
          for (const sec of state.ugc_season.sections) {
            if (Array.isArray(sec.episodes) && sec.episodes.length > 0) {
              const list = sec.episodes.map((ep, idx) => ({
                page: idx + 1,
                cid: String(ep.cid || ''),
                bvid: String(ep.bvid || stateBvid || ''),
                part: String(ep.title || (ep.page && ep.page.part) || '').trim()
              }));
              if (stateBvid) pagesCache.set(stateBvid, list);
              if (bvid) pagesCache.set(bvid, list);
              return list;
            }
          }
        }
      }
    }
  } catch {
    /* ignore */
  }
  return (bvid && pagesCache.get(bvid)) || [];
}

function detectDomPageState() {
  let domPageIndex = 0;
  let domPartTitle = '';
  try {
    if (typeof document === 'undefined' || typeof document.querySelector !== 'function') {
      return { domPageIndex, domPartTitle };
    }
    const podContainers = document.querySelectorAll(
      '.video-pod, [class*="video-pod"], #multi_page, .multi-page-v1, .cur-list'
    );
    for (const pod of podContainers) {
      const hm = (pod.textContent || '').match(
        /(?:视频选集|选集|分集|列表)[^\d(（]*[（(]\s*(\d+)\s*\/\s*(\d+)\s*[)）]/
      );
      if (hm && hm[1]) {
        domPageIndex = parseInt(hm[1], 10);
        break;
      }
    }
    if (!domPageIndex) {
      const head = document.querySelector(
        '.video-pod__header, .video-pod .header, .cur-list-title, .multi-page-title, #multi_page .head-con'
      );
      const hm = head && head.textContent && head.textContent.match(/[（(]\s*(\d+)\s*\/\s*(\d+)\s*[)）]/);
      if (hm && hm[1]) domPageIndex = parseInt(hm[1], 10);
    }

    const items = Array.from(
      document.querySelectorAll(
        '.video-pod__item, [class*="video-pod__item"], .simple-base-item, ' +
          '.cur-list > li, .list-box > li, #multi_page li, .ep-item, [class*="episode-item"]'
      )
    );
    let activeEl = null;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!it) continue;
      const cls = String(it.className || '');
      const cl = it.classList;
      const isClassActive =
        (cl &&
          typeof cl.contains === 'function' &&
          (cl.contains('active') || cl.contains('is-active') || cl.contains('on') || cl.contains('cur'))) ||
        /\b(active|on|selected|current|playing)\b/i.test(cls);
      const hasAria =
        typeof it.getAttribute === 'function' &&
        (it.getAttribute('aria-selected') === 'true' ||
          it.getAttribute('data-state') === 'active' ||
          it.getAttribute('data-playing') === 'true');
      if (isClassActive || hasAria) {
        activeEl = it;
        if (!domPageIndex) domPageIndex = i + 1;
        break;
      }
    }
    if (!activeEl && domPageIndex && items[domPageIndex - 1]) {
      activeEl = items[domPageIndex - 1];
    }
    if (activeEl) {
      const titleEl =
        (typeof activeEl.querySelector === 'function' &&
          activeEl.querySelector('.title-txt, [class*="title-txt"], [class*="title"], .ep-title, .part')) ||
        activeEl;
      if (titleEl && titleEl.textContent && titleEl.textContent.trim()) {
        domPartTitle = titleEl.textContent
          .trim()
          .replace(/\s*\d{1,2}:\d{2}(?::\d{2})?\s*$/, '')
          .replace(/^P\d+\s+/i, '')
          .trim();
      }
    }
  } catch {
    /* ignore */
  }
  return { domPageIndex, domPartTitle };
}

/** 识别当前正在播放的视频与分 P（只读页面已有状态，不发额外接口）。 */
export function detectPlayingVideo() {
  let bvid = '';
  let cid = '';
  let epId = '';
  let partTitle = '';
  let pageIndex = 0;

  if (typeof location !== 'undefined') {
    const pathname = String(location.pathname || '');
    const m = pathname.match(/(BV[0-9a-zA-Z]{10})/i);
    if (m && m[1]) bvid = m[1];
    const epMatch = pathname.match(/\/ep(\d+)/i);
    if (epMatch && epMatch[1]) epId = epMatch[1];
    try {
      if (location.href) {
        const sp = new URL(location.href).searchParams;
        const p = sp.get('p');
        if (p && /^\d+$/.test(p)) pageIndex = parseInt(p, 10);
        if (!bvid) {
          const spBv = sp.get('bvid') || '';
          if (/^BV[0-9a-zA-Z]{10}$/i.test(spBv)) bvid = spBv;
        }
      }
    } catch {
      /* ignore */
    }
  }

  try {
    const win = getPageWindow();
    const vd =
      win && win.player && typeof win.player.getVideoData === 'function' && win.player.getVideoData();
    if (vd) {
      if (vd.bvid) bvid = vd.bvid;
      if (vd.cid) cid = String(vd.cid);
      if (vd.part) partTitle = String(vd.part).trim();
      if (vd.p) pageIndex = parseInt(vd.p, 10) || pageIndex;
    }
  } catch {
    /* ignore */
  }

  const knownPages = getKnownPages(bvid);
  const { domPageIndex, domPartTitle } = detectDomPageState();
  // 已知为单 P 视频（如合集里的单集）时，不采用侧栏选集/合集 DOM 序号，避免误标 _PN_ 或清空 cid
  if (knownPages.length === 1) {
    const only = knownPages[0];
    if (only.cid && !cid) cid = String(only.cid);
    if (only.part && !partTitle) partTitle = only.part;
    pageIndex = Number(only.page) || 1;
  } else if (knownPages.length > 1) {
    if (domPageIndex > 0 && domPageIndex <= knownPages.length) {
      if (domPageIndex !== pageIndex) cid = '';
      pageIndex = domPageIndex;
    }
    if (domPartTitle) partTitle = domPartTitle;
    let matched =
      (pageIndex > 0 &&
        (knownPages.find((p) => Number(p.page) === pageIndex) || knownPages[pageIndex - 1])) ||
      null;
    if (!matched && domPartTitle) {
      matched = knownPages.find(
        (p) => p.part === domPartTitle || domPartTitle.includes(p.part) || p.part.includes(domPartTitle)
      );
    }
    if (!matched && cid) matched = knownPages.find((p) => String(p.cid) === String(cid));
    if (!matched && !pageIndex && !domPartTitle && !cid) matched = knownPages[0];
    if (matched) {
      if (matched.cid) cid = String(matched.cid);
      if (matched.part) partTitle = matched.part;
      if (matched.page) pageIndex = Number(matched.page);
      if (matched.bvid) bvid = matched.bvid;
    }
  } else {
    if (domPageIndex > 0 && !epId) {
      if (pageIndex > 0 && domPageIndex !== pageIndex) cid = '';
      pageIndex = domPageIndex;
    }
    if (domPartTitle && !partTitle) partTitle = domPartTitle;
  }

  if (!pageIndex || pageIndex < 1) pageIndex = 1;
  return { bvid, cid, epId, partTitle, pageIndex };
}

/** 提取页面标题并附带当前分 P 名称。 */
export function getPageVideoTitle(customInfo) {
  let title = '';
  try {
    const el =
      typeof document !== 'undefined' &&
      (document.querySelector('h1.video-title') ||
        document.querySelector('.media-info-title-t') ||
        document.querySelector('.title-box .title') ||
        document.querySelector('.video-info-title .tit'));
    if (el && el.textContent && el.textContent.trim()) title = el.textContent.trim();
  } catch {
    /* ignore */
  }
  if (!title) {
    title = (typeof document !== 'undefined' ? document.title : '') || '';
  }
  title = title
    .replace(/-(?:番剧|电影|纪录片|国创|电视剧|综艺)-高清正版在线观看.*$/i, '')
    .replace(/[-_]bilibili[-_]哔哩哔哩.*$/i, '')
    .replace(/_哔哩哔哩_bilibili.*$/i, '')
    .replace(/_哔哩哔哩.*$/i, '')
    .replace(/\s*-\s*哔哩哔哩.*$/i, '')
    .replace(/ - 视频在线观看.*$/i, '')
    .trim();

  const info = customInfo || detectPlayingVideo();
  if (!title && info && info.bvid) title = info.bvid;
  if (info && (info.partTitle || (info.pageIndex && info.pageIndex > 1))) {
    const pTag = info.pageIndex ? `P${info.pageIndex}` : '';
    const part = info.partTitle || '';
    const suffix = [pTag, part].filter(Boolean).join('_');
    if (suffix && !title.includes(suffix) && (!part || !title.includes(part))) {
      title = title ? `${title}_${suffix}` : suffix;
    }
  }
  return sanitizeFilename(title);
}

function firstUrl(item) {
  if (!item) return '';
  return (
    item.baseUrl ||
    item.base_url ||
    (Array.isArray(item.backupUrl) && item.backupUrl[0]) ||
    (Array.isArray(item.backup_url) && item.backup_url[0]) ||
    ''
  );
}

function inferCodecId(v) {
  const codecid = Number(v.codecid);
  if (codecid) return codecid;
  const codecs = String(v.codecs || '');
  if (/^(hev|hvc|dvh)/i.test(codecs)) return 12;
  if (/^av01/i.test(codecs)) return 13;
  if (/^avc/i.test(codecs)) return 7;
  return 0;
}

function parseDashTracks(dash) {
  const videoTracks = [];
  const audioTracks = [];
  if (!dash || typeof dash !== 'object') return { videoTracks, audioTracks };

  if (Array.isArray(dash.video)) {
    for (const v of dash.video) {
      const url = firstUrl(v);
      if (!url) continue;
      const q = Number(v.id);
      const codec = inferCodecId(v);
      videoTracks.push({
        id: q,
        quality: q,
        qualityName: QUALITY_NAME[q] || `Q${q}`,
        codec,
        codecName: codecName(codec),
        codecs: v.codecs || '',
        bandwidth: Number(v.bandwidth) || 0,
        width: Number(v.width) || (STD_RESOLUTION[q] ? STD_RESOLUTION[q][0] : 0),
        height: Number(v.height) || (STD_RESOLUTION[q] ? STD_RESOLUTION[q][1] : 0),
        url
      });
    }
  }

  if (Array.isArray(dash.audio)) {
    for (const a of dash.audio) {
      const url = firstUrl(a);
      if (!url) continue;
      const id = Number(a.id) || 0;
      let name = `音频 ${Math.round((Number(a.bandwidth) || 0) / 1000)}k`;
      if (id === 30280) name = '192K 高品质';
      else if (id === 30232) name = '132K 标准';
      else if (id === 30216) name = '64K 压缩';
      audioTracks.push({
        id,
        name,
        priority: 1,
        bandwidth: Number(a.bandwidth) || 0,
        codecs: a.codecs || 'mp4a',
        url
      });
    }
  }

  if (dash.dolby && Array.isArray(dash.dolby.audio)) {
    for (const da of dash.dolby.audio) {
      const url = firstUrl(da);
      if (!url) continue;
      audioTracks.push({
        id: Number(da.id) || 30250,
        name: '杜比全景声 (Dolby)',
        priority: 2,
        bandwidth: Number(da.bandwidth) || 0,
        codecs: da.codecs || 'ec-3',
        url
      });
    }
  }

  if (dash.flac && dash.flac.audio) {
    const fa = dash.flac.audio;
    const url = firstUrl(fa);
    if (url) {
      audioTracks.push({
        id: Number(fa.id) || 30251,
        name: 'Hi-Res 无损音质',
        priority: 3,
        bandwidth: Number(fa.bandwidth) || 0,
        codecs: fa.codecs || 'flac',
        url
      });
    }
  }

  // 仅按画质档位降序稳定排序，保留 patchJsonText 已按用户编码偏好重排好的同档位顺序
  videoTracks.sort((a, b) => b.id - a.id);
  audioTracks.sort((a, b) => b.priority - a.priority || b.bandwidth - a.bandwidth);
  return { videoTracks, audioTracks };
}

/** 记录代理已捕获并完成修补的播放响应（仅保存于内存）。 */
export function recordMediaStreams(endpointId, jsonTextOrObj, requestUrl) {
  if (String(endpointId || '').startsWith('live')) return null;
  try {
    const o = typeof jsonTextOrObj === 'string' ? JSON.parse(jsonTextOrObj) : jsonTextOrObj;
    const d = (o && (o.data || o.result)) || null;
    if (!d || typeof d !== 'object') return null;

    const pu = d.playurl && typeof d.playurl === 'object' ? d.playurl : null;
    const src = pu || (d.video_info && typeof d.video_info === 'object' ? d.video_info : d);
    if (!src || typeof src !== 'object') return null;

    let bvid = '';
    let cid = '';
    let epId = '';
    try {
      if (requestUrl) {
        const u = new URL(requestUrl, 'https://api.bilibili.com');
        bvid = u.searchParams.get('bvid') || '';
        cid = u.searchParams.get('cid') || '';
        epId = u.searchParams.get('ep_id') || '';
      }
    } catch {
      /* ignore */
    }

    const playing = detectPlayingVideo();
    const crossBvid = !!(bvid && playing.bvid && bvid.toLowerCase() !== playing.bvid.toLowerCase());
    const crossEp = !!(epId && playing.epId && String(epId) !== String(playing.epId));
    const crossVideo = crossBvid || crossEp;

    if (!crossVideo) {
      if (!epId && playing.epId) epId = playing.epId;
      if (!bvid && !epId && playing.bvid) bvid = playing.bvid;
    }
    let pageIndex = crossVideo ? 1 : playing.pageIndex || 1;
    let partTitle = crossVideo ? '' : playing.partTitle || '';

    const knownPages = getKnownPages(bvid);
    if (cid && knownPages.length > 0) {
      const matched = knownPages.find((p) => String(p.cid) === String(cid));
      if (matched) {
        pageIndex = Number(matched.page) || pageIndex;
        partTitle = matched.part || partTitle;
      }
    }

    // 防止高分集切换期间，第 1 集迟到预热包覆盖当前分 P 的流列表
    if (
      !crossVideo &&
      playing.pageIndex > 1 &&
      pageIndex === 1 &&
      bvid &&
      currentMedia.bvid === bvid &&
      currentMedia.pageIndex === playing.pageIndex &&
      (currentMedia.videoTracks.length > 0 || currentMedia.durlTracks.length > 0)
    ) {
      return currentMedia;
    }

    if (!crossVideo && !cid && playing.cid && (!epId || epId === playing.epId)) cid = playing.cid;
    const { videoTracks, audioTracks } = parseDashTracks(src.dash);
    const durlTracks = [];
    if (Array.isArray(src.durl)) {
      for (const item of src.durl) {
        if (item && item.url) {
          durlTracks.push({
            url: item.url,
            size: Number(item.size) || 0,
            length: Number(item.length) || 0,
            quality: Number(src.quality) || 0
          });
        }
      }
    }
    if (!videoTracks.length && !audioTracks.length && !durlTracks.length) return null;

    // 避免跨视频/切番剧页时把上一个视频的 bvid 或 cid 残留到新流上
    const sameIdentity =
      !crossVideo &&
      ((bvid && bvid === currentMedia.bvid) ||
        (epId && epId === currentMedia.epId) ||
        (!bvid && !epId && cid && cid === currentMedia.cid));
    const nextBvid = bvid || (sameIdentity ? currentMedia.bvid : '');
    const nextCid = cid || (sameIdentity ? currentMedia.cid : '');
    const nextEpId = epId || (sameIdentity ? currentMedia.epId : '');
    const title = crossVideo
      ? sanitizeFilename(bvid || (epId ? 'ep' + epId : 'bilibili_video'))
      : getPageVideoTitle({ bvid: nextBvid, cid: nextCid, epId: nextEpId, pageIndex, partTitle });

    currentMedia = {
      bvid: nextBvid,
      cid: nextCid,
      epId: nextEpId,
      title: title || 'bilibili_video',
      pageIndex,
      partTitle,
      quality: Number(src.quality) || (videoTracks[0] ? videoTracks[0].id : null),
      videoTracks,
      audioTracks,
      durlTracks,
      updatedAt: Date.now()
    };
    notifyUpdate();
    return currentMedia;
  } catch {
    return null;
  }
}

/** 按当前选中音视频轨道生成安全且可复现的输出文件名。 */
export function buildTrackFilenames(media, videoTrack, audioTrack, durlTrack) {
  const base = sanitizeFilename((media && media.title) || 'bilibili_video');
  const qTag = sanitizeFilename((videoTrack && videoTrack.qualityName) || 'video');
  const cTag = sanitizeFilename((videoTrack && videoTrack.codecName) || 'stream');
  const aTag = sanitizeFilename((audioTrack && audioTrack.name) || 'audio');
  const dExt = durlTrack && /\.flv(?:\?|$)/i.test(String(durlTrack.url || '')) ? '.flv' : '.mp4';
  return {
    videoFilename: sanitizeFilename(`${base}_${qTag}_${cTag}`) + '.m4s',
    audioFilename: sanitizeFilename(`${base}_${aTag}`) + '.m4s',
    outputFilename: sanitizeFilename(`${base}_${qTag}`) + '.mp4',
    durlFilename: base + dExt
  };
}

/** 构造 FFmpeg 音视频无损合并命令（带文件名安全转义）。 */
export function getFfmpegCommand({ videoFilename, audioFilename, outputFilename }) {
  return (
    `ffmpeg -i "${escapeShellArg(videoFilename)}" ` +
    `-i "${escapeShellArg(audioFilename)}" -c copy "${escapeShellArg(outputFilename)}"`
  );
}

/** 构造 Aria2 下载命令（带 Referer 与参数安全转义）。 */
export function getAria2Command({
  videoUrl,
  videoFilename,
  audioUrl,
  audioFilename,
  outputFilename,
  durlUrl,
  durlFilename,
  referer = DEFAULT_REFERER
}) {
  const ref = escapeShellArg(cleanCommandUrl(referer) || DEFAULT_REFERER);
  const vUrl = escapeShellArg(cleanCommandUrl(videoUrl));
  const aUrl = escapeShellArg(cleanCommandUrl(audioUrl));
  const dUrl = escapeShellArg(cleanCommandUrl(durlUrl));
  if (vUrl && aUrl) {
    return [
      `aria2c -c -s16 -x16 --referer="${ref}" -o "${escapeShellArg(videoFilename)}" "${vUrl}"`,
      `aria2c -c -s16 -x16 --referer="${ref}" -o "${escapeShellArg(audioFilename)}" "${aUrl}"`,
      getFfmpegCommand({ videoFilename, audioFilename, outputFilename })
    ].join('\n');
  }
  if (vUrl) {
    return `aria2c -c -s16 -x16 --referer="${ref}" -o "${escapeShellArg(videoFilename)}" "${vUrl}"`;
  }
  if (aUrl) {
    return `aria2c -c -s16 -x16 --referer="${ref}" -o "${escapeShellArg(audioFilename)}" "${aUrl}"`;
  }
  if (dUrl) {
    return `aria2c -c -s16 -x16 --referer="${ref}" -o "${escapeShellArg(durlFilename)}" "${dUrl}"`;
  }
  return '';
}

/** 在 pushState 完成且新页面标题就绪后，刷新 pre-pushState 阶段暂存的 BV/ep 标题 */
export function refreshCurrentMediaTitle() {
  if (!currentMedia || (!currentMedia.videoTracks.length && !currentMedia.durlTracks.length)) return false;
  if (typeof location === 'undefined') return false;
  const route = extractRouteIdentity(location.pathname, location.search);
  const bvidMatched = !!(
    route.bvid &&
    currentMedia.bvid &&
    route.bvid.toLowerCase() === currentMedia.bvid.toLowerCase()
  );
  const epMatched = !!(route.epId && currentMedia.epId && String(route.epId) === String(currentMedia.epId));
  if (!bvidMatched && !epMatched) return false;
  const playing = detectPlayingVideo();
  const samePlayingBv =
    playing.bvid && currentMedia.bvid && playing.bvid.toLowerCase() === currentMedia.bvid.toLowerCase();
  const nextTitle = getPageVideoTitle({
    bvid: currentMedia.bvid,
    cid: currentMedia.cid,
    epId: currentMedia.epId,
    pageIndex: currentMedia.pageIndex,
    partTitle: currentMedia.partTitle || (samePlayingBv ? playing.partTitle : '')
  });
  if (nextTitle && nextTitle !== currentMedia.title) {
    currentMedia = { ...currentMedia, title: nextTitle };
    notifyUpdate();
    return true;
  }
  return false;
}

/** 仅在当前流快照与目标路由不匹配时重置（避免 pre-pushState playurl 被后到 routeChange 误清） */
export function resetStreamExportIfMismatch(route = {}) {
  if (
    !currentMedia.videoTracks.length &&
    !currentMedia.audioTracks.length &&
    !currentMedia.durlTracks.length
  ) {
    return false;
  }
  const { bvid: targetBvid, epId: targetEpId } = extractRouteIdentity(route.path, route.search);
  const targetCid = String(route.cid || '');
  if (!targetBvid && !targetEpId) {
    resetStreamExport();
    return true;
  }
  if (targetBvid) {
    if (currentMedia.bvid && currentMedia.bvid.toLowerCase() === targetBvid.toLowerCase()) {
      if (targetCid && currentMedia.cid && String(currentMedia.cid) !== targetCid) {
        resetStreamExport();
        return true;
      }
      return false;
    }
    if (!currentMedia.bvid && targetCid && currentMedia.cid && String(currentMedia.cid) === targetCid) {
      return false;
    }
    resetStreamExport();
    return true;
  }
  if (targetEpId) {
    if (currentMedia.epId && String(currentMedia.epId) === String(targetEpId)) return false;
    resetStreamExport();
    return true;
  }
  return false;
}

/** 重置仅内存的当前流快照（主要供测试使用）。 */
export function resetStreamExport() {
  currentMedia = { ...EMPTY_MEDIA, videoTracks: [], audioTracks: [], durlTracks: [] };
  pagesCache.clear();
  notifyUpdate();
}
