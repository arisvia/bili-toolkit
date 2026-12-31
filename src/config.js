/**
 * 全局常量与默认设置。HOSTS / 端点表会被序列化内联进主世界钩子，必须保持纯 JSON 可序列化。
 */

export const NS = '__BILI_VIP__';
export const CFG_PLACEHOLDER = '__BILI_VIP_CFG__';
export const HOSTS = ['api.bilibili.com', 'api.live.bilibili.com'];

/** 默认设置 */
export const DEFAULTS = {
  enabled: true,
  borrowScope: 'all',
  patchUi: true,
  softLogout: true,
  prefetch: true,
  quickSwitch: false,
  region: 'off',
  cacheTtlMs: 120000,
  timeoutMs: 15000,
  strategy: -1,
  debug: false,
  codec: 'auto',
  audioPref: 'hi',
  cdnMode: 'off',
  preferCdn: false,
  cleanUrl: false,
  cleanVideo: false,
  cleanLive: false,
  playerLayout: 'off',
  rememberSpeed: false,
  savedSpeed: 1,
  playerHotkeys: false,
  noMiniPlayer: false,
  skipCharge: false,
  autoNext: 'default',
  volumeBalance: 'default',
  showIpLocation: false,
  feedMode: 'off'
};

export const BORROW_SCOPES = ['all', 'ogv', 'video'];
export const PLAYER_LAYOUTS = ['off', 'wide', 'web'];
export const AUTO_NEXT_MODES = ['default', 'list', 'off'];
export const VOLUME_BALANCE_MODES = ['default', 'off', 'on'];
export const FEED_MODES = ['off', 'anon'];
export const AUDIO_PREFS = ['hi', 'auto', 'nodolby'];
export const CDN_MODES = ['off', 'auto', 'ali', 'cos', 'hw'];

export const CODEC_PRESETS = {
  auto: { id: 'auto', label: '默认', priority: [] },
  av1: { id: 'av1', label: '优先 AV1', priority: [13, 12, 7] },
  hevc: { id: 'hevc', label: '优先 HEVC', priority: [12, 13, 7] },
  avc: { id: 'avc', label: '兼容 AVC', priority: [7, 12, 13] }
};
export const DEFAULT_CODEC = 'auto';

/** 画质档位（需显式抬高 qn 才能拿到借用号上限） */
export const QUALITY_PRESETS = {
  max: { label: '自动最高（B 能拿多高就多高）', qn: 127, fnval: 4048, fourk: 1 },
  uhd: { label: '4K / HDR / 杜比', qn: 120, fnval: 4048, fourk: 1 },
  hd60: { label: '1080P 高帧率', qn: 116, fnval: 4048, fourk: 0 },
  hd: { label: '1080P 高码率', qn: 80, fnval: 4048, fourk: 0 }
};
export const DEFAULT_QUALITY = 'max';

export const LIVE_QN_PRESETS = {
  max: 10000,
  blue: 400,
  super: 250
};
export const DEFAULT_LIVE_QN = 'max';

/** 缺设备级 Cookie 时从当前页面补齐；刻意不含 sid / bili_jct 等身份字段 */
export const DEVICE_COOKIE_BACKFILL = [
  'buvid3',
  'buvid4',
  'buvid_fp',
  '_uuid',
  'bili_ticket',
  'bili_ticket_expires',
  'b_nut',
  'b_lsid'
];

export const STRATEGIES = [
  { anonymous: true, useOption: true, useHeader: true, label: '排除浏览器 Cookie + cookie 选项 + Cookie 头' },
  { anonymous: true, useOption: true, useHeader: false, label: '排除浏览器 Cookie + 仅 cookie 选项' },
  { anonymous: true, useOption: false, useHeader: true, label: '排除浏览器 Cookie + 仅 Cookie 头' }
];

export const PROBE_TTL_MS = 24 * 60 * 60 * 1000;

/** 切号仅读写身份字段（不碰设备指纹）；sid 由服务端自动下发，不入池存储 */
export const IDENTITY_COOKIE_KEYS = ['SESSDATA', 'bili_jct', 'DedeUserID', 'DedeUserID__ckMd5'];

/** 切号与软登出时顺带清理、但不入池存储的服务端会话 Cookie */
export const SESSION_CLEAR_COOKIE_KEYS = ['sid'];

/** 仅 SESSDATA 设为 HttpOnly；bili_jct 需保留给站点前端读取作 CSRF，否则 POST 全报 -111 */
export const HTTP_ONLY_COOKIE_KEYS = new Set(['SESSDATA']);
