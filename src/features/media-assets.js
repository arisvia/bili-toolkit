/**
 * On-demand media assets: high-res cover extraction and CC / AI subtitle SRT export.
 */
import { ensureMixinKey } from '../core/session.js';
import { signUrl } from '../core/wbi.js';
import {
  detectPlayingVideo,
  getCurrentMedia,
  getPageVideoTitle,
  sanitizeFilename
} from '../core/stream-export.js';

const SUB_PRIORITY = ['zh-CN', 'zh-Hans', 'zh-Hant', 'zh-HK', 'zh-TW', 'ai-zh', 'en-US', 'en', 'ai-en'];

function toHttpsUrl(raw, stripAt) {
  if (!raw || typeof raw !== 'string') return '';
  let s = raw.trim();
  if (s.startsWith('//')) s = 'https:' + s;
  else if (s.startsWith('http://')) s = 'https://' + s.slice(7);
  if (!/^https:\/\//i.test(s)) return '';
  if (!stripAt) return s;
  try {
    const u = new URL(s);
    if (u.hostname.endsWith('hdslb.com')) {
      const i = u.pathname.indexOf('@');
      if (i !== -1) u.pathname = u.pathname.slice(0, i);
    }
    return u.toString();
  } catch {
    return '';
  }
}

/** Upgrade cover URL to https and strip hdslb resize/format suffixes (`@1200w_630h...`). */
export const normalizeCoverUrl = (rawUrl) => toHttpsUrl(rawUrl, true);

/** Extract the current page cover URL from page state or meta tags. */
export function getPageCoverUrl(env) {
  let win = env && env.win;
  if (!win) {
    try {
      win = typeof unsafeWindow !== 'undefined' && unsafeWindow ? unsafeWindow : window;
    } catch {}
  }
  const doc = (env && env.doc) || (typeof document !== 'undefined' ? document : null);
  const st = win && win.__INITIAL_STATE__;
  const ri = st && st.roomInfoRes && st.roomInfoRes.data && st.roomInfoRes.data.room_info;
  const list = [
    st && st.videoData && st.videoData.pic,
    st && st.epInfo && st.epInfo.cover,
    st && st.mediaInfo && st.mediaInfo.cover,
    st && st.season && st.season.cover,
    ri && ri.user_cover,
    ri && ri.keyframe
  ];
  if (doc && doc.querySelector) {
    const og = doc.querySelector('meta[property="og:image"]');
    const it = doc.querySelector('meta[itemprop="image"]');
    list.push(og && og.content, it && it.content);
  }
  for (const c of list) {
    const n = normalizeCoverUrl(c);
    if (n) return n;
  }
  return '';
}

/** Format seconds into SRT timestamp `HH:MM:SS,mmm` with millisecond carry-over. */
export function formatSrtTime(seconds) {
  const n = Number(seconds);
  const totalMs = Number.isFinite(n) && n > 0 ? Math.round(n * 1000) : 0;
  const s = Math.floor(totalMs / 1000);
  const p = (v, len = 2) => String(v).padStart(len, '0');
  return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)},${p(totalMs % 1000, 3)}`;
}

/** Convert Bilibili subtitle JSON payload into standard SRT text. */
export function biliSubtitleToSrt(payload) {
  const body = (payload && Array.isArray(payload.body) && payload.body) || [];
  const blocks = [];
  for (const item of body) {
    const content = item && typeof item.content === 'string' ? item.content.trim() : '';
    if (!content) continue;
    blocks.push(
      `${blocks.length + 1}\n${formatSrtTime(item.from)} --> ${formatSrtTime(item.to)}\n${content}`
    );
  }
  return { srt: blocks.length ? blocks.join('\n\n') + '\n' : '', count: blocks.length };
}

/** Pick the best available subtitle track with non-empty `subtitle_url`. */
export function pickPreferredSubtitle(list) {
  const valid = Array.isArray(list)
    ? list.filter((x) => x && typeof x.subtitle_url === 'string' && x.subtitle_url.trim())
    : [];
  if (!valid.length) return null;
  for (const lan of SUB_PRIORITY) {
    const hit = valid.find((x) => String(x.lan || '').toLowerCase() === lan.toLowerCase());
    if (hit) return hit;
  }
  return valid[0];
}

/** Trigger a browser download for a Blob and revoke its object URL shortly after. */
export function downloadBlob(blob, filename) {
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
}

/** Fetch current video's preferred CC/AI subtitle and trigger an SRT download. */
export async function downloadSubtitleSrt() {
  const media = getCurrentMedia();
  const playing = detectPlayingVideo();
  const bvid = (media && media.bvid) || playing.bvid;
  const cid = (media && media.cid) || playing.cid;
  if (!bvid || !cid) return { ok: false, reason: 'noVideo' };
  try {
    let url = new URL('https://api.bilibili.com/x/player/wbi/v2');
    url.searchParams.set('bvid', bvid);
    url.searchParams.set('cid', cid);
    try {
      const key = await ensureMixinKey();
      if (key) url = signUrl(url, key);
    } catch {}
    let resp = await fetch(url.href, { credentials: 'include' });
    if (!resp.ok) {
      resp = await fetch(
        `https://api.bilibili.com/x/player/v2?bvid=${encodeURIComponent(bvid)}&cid=${encodeURIComponent(cid)}`,
        { credentials: 'include' }
      );
    }
    if (!resp.ok) return { ok: false, reason: 'failed' };
    const info = await resp.json();
    const track = pickPreferredSubtitle(info?.data?.subtitle?.subtitles);
    if (!track) return { ok: false, reason: 'empty' };
    const subUrl = toHttpsUrl(track.subtitle_url, false);
    if (!subUrl) return { ok: false, reason: 'failed' };
    const subResp = await fetch(subUrl);
    if (!subResp.ok) return { ok: false, reason: 'failed' };
    const { srt, count } = biliSubtitleToSrt(await subResp.json());
    if (!count) return { ok: false, reason: 'empty' };
    downloadBlob(
      new Blob([srt], { type: 'application/x-subrip;charset=utf-8' }),
      `${sanitizeFilename(getPageVideoTitle())}_${sanitizeFilename(track.lan || 'sub')}.srt`
    );
    return { ok: true, lanDoc: track.lan_doc || track.lan || 'SRT', count };
  } catch {
    return { ok: false, reason: 'failed' };
  }
}
