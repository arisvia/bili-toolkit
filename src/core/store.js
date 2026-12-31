/**
 * GM_* 存储封装：扁平设置键 + 单个嵌套账号池键 `b.accounts`（旧版单账号键仅作迁移与镜像）。
 */
import { DEFAULTS, PLAYER_LAYOUTS, AUTO_NEXT_MODES, VOLUME_BALANCE_MODES, FEED_MODES } from '../config.js';

const KEYS = {
  enabled: 'b.enabled',
  borrowScope: 'b.borrowScope',
  patchUi: 'b.patchUi',
  softLogout: 'b.softLogout',
  prefetch: 'b.prefetch',
  quickSwitch: 'b.quickSwitch',
  quality: 'b.quality',
  liveQn: 'b.liveQn',
  region: 'b.region',
  codec: 'b.codec',
  audioPref: 'b.audioPref',
  cdnMode: 'b.cdnMode',
  preferCdn: 'b.preferCdn',
  cleanUrl: 'b.cleanUrl',
  cleanVideo: 'b.cleanVideo',
  cleanLive: 'b.cleanLive',
  playerLayout: 'b.playerLayout',
  rememberSpeed: 'b.rememberSpeed',
  savedSpeed: 'b.savedSpeed',
  playerHotkeys: 'b.playerHotkeys',
  noMiniPlayer: 'b.noMiniPlayer',
  skipCharge: 'b.skipCharge',
  autoNext: 'b.autoNext',
  volumeBalance: 'b.volumeBalance',
  showIpLocation: 'b.showIpLocation',
  feedMode: 'b.feedMode',
  cacheTtlMs: 'b.cacheTtlMs',
  debug: 'b.debug',
  strategy: 'b.strategy',
  mixinKey: 'b.mixinKey',
  pool: 'b.accounts',
  legacyCookie: 'b.cookie',
  legacyAccount: 'b.lastAccount'
};

function read(key, fallback) {
  try {
    const v = GM_getValue(key, undefined);
    return v === undefined || v === null ? fallback : v;
  } catch {
    return fallback;
  }
}

function write(key, value) {
  try {
    GM_setValue(key, value);
  } catch {
    /* 忽略：隐私模式等 */
  }
}

function readBool(key, fallback) {
  const v = read(key, fallback);
  return v !== false && v !== 0 && v !== 'false';
}

/** 仅影响增强模块的同步键集合（变更时无需清空 playurl 缓存） */
export const FEATURE_SYNC_KEYS = [
  KEYS.cleanUrl,
  KEYS.cleanVideo,
  KEYS.cleanLive,
  KEYS.playerLayout,
  KEYS.rememberSpeed,
  KEYS.savedSpeed,
  KEYS.playerHotkeys,
  KEYS.noMiniPlayer,
  KEYS.skipCharge,
  KEYS.autoNext,
  KEYS.volumeBalance,
  KEYS.showIpLocation,
  KEYS.feedMode
];

/** 跨标签页同步需要监听的存储键集合 */
export const SYNC_KEYS = [
  KEYS.enabled,
  KEYS.borrowScope,
  KEYS.patchUi,
  KEYS.softLogout,
  KEYS.prefetch,
  KEYS.quickSwitch,
  KEYS.quality,
  KEYS.liveQn,
  KEYS.region,
  KEYS.codec,
  KEYS.audioPref,
  KEYS.cdnMode,
  KEYS.preferCdn,
  ...FEATURE_SYNC_KEYS,
  KEYS.pool
];

export const store = {
  /* --- 设置项 --- */
  isEnabled: () => readBool(KEYS.enabled, DEFAULTS.enabled),
  setEnabled: (v) => write(KEYS.enabled, !!v),

  getBorrowScope: () => String(read(KEYS.borrowScope, DEFAULTS.borrowScope) || 'all'),
  setBorrowScope: (v) => write(KEYS.borrowScope, String(v || 'all')),

  isPatchUi: () => readBool(KEYS.patchUi, DEFAULTS.patchUi),
  setPatchUi: (v) => write(KEYS.patchUi, !!v),

  isPrefetch: () => readBool(KEYS.prefetch, DEFAULTS.prefetch),
  setPrefetch: (v) => write(KEYS.prefetch, !!v),

  isSoftLogout: () => readBool(KEYS.softLogout, DEFAULTS.softLogout),
  setSoftLogout: (v) => write(KEYS.softLogout, !!v),

  isQuickSwitch: () => readBool(KEYS.quickSwitch, DEFAULTS.quickSwitch),
  setQuickSwitch: (v) => write(KEYS.quickSwitch, !!v),

  getQuality: () => String(read(KEYS.quality, 'max')),
  setQuality: (v) => write(KEYS.quality, String(v)),

  getLiveQn: () => String(read(KEYS.liveQn, 'max')),
  setLiveQn: (v) => write(KEYS.liveQn, String(v)),

  getRegion: () => String(read(KEYS.region, DEFAULTS.region)),
  setRegion: (v) => write(KEYS.region, String(v)),

  getCodec: () => String(read(KEYS.codec, DEFAULTS.codec || 'auto')),
  setCodec: (v) => write(KEYS.codec, String(v)),

  getAudioPref: () => String(read(KEYS.audioPref, DEFAULTS.audioPref || 'hi')),
  setAudioPref: (v) => write(KEYS.audioPref, String(v || 'hi')),

  getCdnMode: () => {
    const mode = read(KEYS.cdnMode, null);
    if (mode) return String(mode);
    return readBool(KEYS.preferCdn, DEFAULTS.preferCdn) ? 'auto' : 'off';
  },
  setCdnMode: (v) => {
    const mode = String(v || 'off');
    write(KEYS.cdnMode, mode);
    write(KEYS.preferCdn, mode !== 'off');
  },

  isPreferCdn: () => store.getCdnMode() !== 'off',
  setPreferCdn: (v) => store.setCdnMode(v ? 'auto' : 'off'),

  /* --- 增强功能（全部默认关闭） --- */
  isCleanUrl: () => readBool(KEYS.cleanUrl, DEFAULTS.cleanUrl),
  setCleanUrl: (v) => write(KEYS.cleanUrl, !!v),

  isCleanVideo: () => readBool(KEYS.cleanVideo, DEFAULTS.cleanVideo),
  setCleanVideo: (v) => write(KEYS.cleanVideo, !!v),

  isCleanLive: () => readBool(KEYS.cleanLive, DEFAULTS.cleanLive),
  setCleanLive: (v) => write(KEYS.cleanLive, !!v),

  getPlayerLayout: () => {
    const v = String(read(KEYS.playerLayout, DEFAULTS.playerLayout) || 'off');
    return PLAYER_LAYOUTS.includes(v) ? v : 'off';
  },
  setPlayerLayout: (v) => {
    const next = String(v || 'off');
    write(KEYS.playerLayout, PLAYER_LAYOUTS.includes(next) ? next : 'off');
  },

  isRememberSpeed: () => readBool(KEYS.rememberSpeed, DEFAULTS.rememberSpeed),
  setRememberSpeed: (v) => write(KEYS.rememberSpeed, !!v),

  getSavedSpeed: () => {
    const n = Number(read(KEYS.savedSpeed, DEFAULTS.savedSpeed));
    return Number.isFinite(n) && n >= 0.25 && n <= 4 ? n : 1;
  },
  setSavedSpeed: (v) => {
    const n = Number(v);
    const clamped = Number.isFinite(n) ? Math.min(4, Math.max(0.25, Math.round(n * 100) / 100)) : 1;
    write(KEYS.savedSpeed, clamped);
  },

  isPlayerHotkeys: () => readBool(KEYS.playerHotkeys, DEFAULTS.playerHotkeys),
  setPlayerHotkeys: (v) => write(KEYS.playerHotkeys, !!v),

  isNoMiniPlayer: () => readBool(KEYS.noMiniPlayer, DEFAULTS.noMiniPlayer),
  setNoMiniPlayer: (v) => write(KEYS.noMiniPlayer, !!v),

  isSkipCharge: () => readBool(KEYS.skipCharge, DEFAULTS.skipCharge),
  setSkipCharge: (v) => write(KEYS.skipCharge, !!v),

  getAutoNext: () => {
    const v = String(read(KEYS.autoNext, DEFAULTS.autoNext) || 'default');
    return AUTO_NEXT_MODES.includes(v) ? v : 'default';
  },
  setAutoNext: (v) => {
    const next = String(v || 'default');
    write(KEYS.autoNext, AUTO_NEXT_MODES.includes(next) ? next : 'default');
  },

  getVolumeBalance: () => {
    const v = String(read(KEYS.volumeBalance, DEFAULTS.volumeBalance) || 'default');
    return VOLUME_BALANCE_MODES.includes(v) ? v : 'default';
  },
  setVolumeBalance: (v) => {
    const next = String(v || 'default');
    write(KEYS.volumeBalance, VOLUME_BALANCE_MODES.includes(next) ? next : 'default');
  },

  isShowIpLocation: () => readBool(KEYS.showIpLocation, DEFAULTS.showIpLocation),
  setShowIpLocation: (v) => write(KEYS.showIpLocation, !!v),

  getFeedMode: () => {
    const v = String(read(KEYS.feedMode, DEFAULTS.feedMode) || 'off');
    return FEED_MODES.includes(v) ? v : 'off';
  },
  setFeedMode: (v) => {
    const next = String(v || 'off');
    write(KEYS.feedMode, FEED_MODES.includes(next) ? next : 'off');
  },

  getCacheTtl: () => Number(read(KEYS.cacheTtlMs, DEFAULTS.cacheTtlMs)) || DEFAULTS.cacheTtlMs,

  isDebug: () => read(KEYS.debug, DEFAULTS.debug) === true,
  setDebug: (v) => write(KEYS.debug, !!v),

  getStrategy: () => {
    const v = Number(read(KEYS.strategy, DEFAULTS.strategy));
    return Number.isFinite(v) ? v : DEFAULTS.strategy;
  },
  setStrategy: (v) => write(KEYS.strategy, Number(v)),

  getMixinKey: () => read(KEYS.mixinKey, null),
  setMixinKey: (v) => write(KEYS.mixinKey, v),

  getPool: () => read(KEYS.pool, null),
  setPool: (v) => write(KEYS.pool, v),

  getLegacyCookie: () => String(read(KEYS.legacyCookie, '') || ''),
  setLegacyCookie: (v) => write(KEYS.legacyCookie, String(v || '')),
  getLegacyAccount: () => read(KEYS.legacyAccount, null),
  setLegacyAccount: (v) => write(KEYS.legacyAccount, v),

  onChange(keys, handler) {
    if (typeof GM_addValueChangeListener !== 'function') return () => {};
    const ids = [];
    for (const key of keys) {
      try {
        const id = GM_addValueChangeListener(key, (name, oldVal, newVal, remote) => {
          try {
            handler(name, oldVal, newVal, !!remote);
          } catch {}
        });
        if (id !== undefined) ids.push(id);
      } catch {}
    }
    return () => {
      if (typeof GM_removeValueChangeListener !== 'function') return;
      for (const id of ids) {
        try {
          GM_removeValueChangeListener(id);
        } catch {}
      }
    };
  }
};
