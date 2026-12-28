/**
 * 端点白名单（唯一事实源）。沙箱侧独立复检 host + method + path，仅允许代理模式携带借用 Cookie。
 */

export const ENDPOINTS = [
  {
    id: 'video-playurl',
    host: 'api.bilibili.com',
    method: 'GET',
    path: '/x/player/wbi/playurl',
    mode: 'proxy',
    kind: 'video',
    wbi: 'required'
  },
  {
    id: 'video-playurl-legacy',
    host: 'api.bilibili.com',
    method: 'GET',
    path: '/x/player/playurl',
    mode: 'proxy',
    kind: 'video',
    wbi: 'if-present'
  },
  {
    id: 'pgc-playurl',
    host: 'api.bilibili.com',
    method: 'GET',
    path: '/pgc/player/web/playurl',
    mode: 'proxy',
    kind: 'video',
    wbi: 'if-present'
  },
  {
    id: 'pgc-playurl-v2',
    host: 'api.bilibili.com',
    method: 'GET',
    path: '/pgc/player/web/v2/playurl',
    mode: 'proxy',
    kind: 'video',
    wbi: 'if-present'
  },
  {
    id: 'pgc-playurl-v2-post',
    host: 'api.bilibili.com',
    method: 'POST',
    path: '/pgc/player/web/v2/playurl',
    mode: 'proxy',
    kind: 'ogv',
    csrf: true,
    wbi: 'if-present'
  },
  {
    id: 'pugv-playurl',
    host: 'api.bilibili.com',
    method: 'GET',
    path: '/pugv/player/web/playurl',
    mode: 'proxy',
    kind: 'video',
    wbi: 'if-present'
  },
  {
    id: 'ogv-playview-get',
    host: 'api.bilibili.com',
    method: 'GET',
    path: '/ogv/player/playview',
    mode: 'proxy',
    kind: 'ogv',
    wbi: 'if-present'
  },
  {
    id: 'ogv-playview-post',
    host: 'api.bilibili.com',
    method: 'POST',
    path: '/ogv/player/playview',
    mode: 'proxy',
    kind: 'ogv',
    csrf: true,
    wbi: 'if-present'
  },
  {
    id: 'ogv-playurl-post',
    host: 'api.bilibili.com',
    method: 'POST',
    path: '/ogv/player/playurl',
    mode: 'proxy',
    kind: 'ogv',
    csrf: true,
    wbi: 'if-present'
  },
  {
    id: 'live-playinfo',
    host: 'api.live.bilibili.com',
    method: 'GET',
    path: '/xlive/web-room/v2/index/getRoomPlayInfo',
    mode: 'proxy',
    kind: 'live'
  },
  {
    id: 'live-playurl-legacy',
    host: 'api.live.bilibili.com',
    method: 'GET',
    path: '/room/v1/Room/playUrl',
    mode: 'proxy',
    kind: 'live'
  }
];

/** 仅本地改写 VIP/区域展示字段，不携带借用 Cookie */
export const LOCAL_PATCH_PATHS = [
  { host: 'api.bilibili.com', path: '/x/player/wbi/v2' },
  { host: 'api.bilibili.com', path: '/x/player/v2' },
  { host: 'api.bilibili.com', path: '/x/web-interface/nav' },
  { host: 'api.bilibili.com', path: '/pgc/view/web/season' },
  { host: 'api.bilibili.com', path: '/pgc/view/web/ep/page' },
  { host: 'api.bilibili.com', path: '/pgc/season/episode/web/info' },
  { host: 'api.bilibili.com', path: '/pgc/season/player/ogv/cards' }
];

const BY_KEY = new Map();
for (const ep of ENDPOINTS) {
  BY_KEY.set(ep.host + '|' + ep.method + '|' + ep.path, ep);
}

/** 解析一个 URL + method 是否命中端点表；命中返回端点描述，否则 null */
export function resolveEndpoint(url, method) {
  let u;
  try {
    u = url instanceof URL ? url : new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:') return null;
  const m = String(method || 'GET').toUpperCase();
  return BY_KEY.get(u.hostname + '|' + m + '|' + u.pathname) || null;
}
