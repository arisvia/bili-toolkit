/** 液态玻璃悬浮面板（4-Tab：播放 / 账号 / 增强 / 设置），自适应明暗主题。 */
import {
  NS,
  QUALITY_PRESETS,
  LIVE_QN_PRESETS,
  BORROW_SCOPES,
  PLAYER_LAYOUTS,
  AUTO_NEXT_MODES,
  VOLUME_BALANCE_MODES,
  FEED_MODES,
  AUDIO_PREFS,
  CDN_MODES
} from '../config.js';
import { syncFeatures, refreshHomeFeed } from '../features/index.js';
import { NAME, VERSION } from '../meta.js';
import { store } from '../core/store.js';
import { parseCookieText, pickFields, joinCookie, sortFields, tierOf } from '../core/cookie-parse.js';
import { TEXT } from '../core/text.js';
import { strategyLabel, invalidateMixinKey, hasCookie, cookieProblem } from '../core/session.js';
import {
  overview,
  overviewAsync,
  readCookieIdentitySig,
  invalidateBrowserWho,
  syncActiveFromCookie,
  syncBrowserSessionToPool,
  saveAccount,
  testAccount,
  reprobe,
  reprobeAll,
  useAsBorrowSource,
  useAutoBorrowSource,
  switchLoginTo,
  forgetAccount,
  renamePoolAccount,
  importBrowserAccount,
  saveAndApplyScannedAccount,
  exportEncryptedBackup,
  importEncryptedBackup
} from '../core/switcher.js';
import { fetchQrCode, pollQrCode } from '../core/qr-login.js';
import { REGION_MODES } from '../core/region.js';
import {
  stats,
  qualityName,
  codecName,
  exportLog,
  setDebug,
  isDebug,
  resolveLiveMedia
} from '../core/log.js';
import { resetCache, cacheStats } from '../core/proxy.js';
import { pushConfig, isHookAlive, getHookSelfCheck, pingHook, reloadPlayer } from '../core/bus.js';
import { liveConfig } from '../core/inject.js';
import { ensureStyle } from './styles.js';
import { el, section, segmented, row, details, mkBtn, TAG_KIND } from './dom.js';
import { createDockRenderer } from './dock.js';
import { createStreamExportDrawer } from './export-drawer.js';

const ID = NS + '-panel';
const TITLE = NAME;
const DAY_MS = 24 * 60 * 60 * 1000;

let root = null;
let open = false;
let tickTimer = null;
let activeTab = 'play';
let needsReload = false;
/** 全局监听与定时器只装一次：root 被页面摘掉后重新挂载时不能重复叠加 */
let globalListenersBound = false;
let lastSeenCookieSig = '';

/** 账号池重绘与头部同步回调 */
let rerenderPool = null;
let syncHeaderPower = null;
let syncReloadBanner = null;
let syncControls = null;
let switchTabFn = null;
let stopQrGlobal = null;

function state() {
  if (!store.isEnabled()) return { ok: false, dot: '#9aa0a6', note: TEXT.badge.off };
  if (!hasCookie()) return { ok: false, dot: '#fb7299', note: TEXT.badge.needSetup };
  if (!isHookAlive()) return { ok: false, dot: '#e6a23c', note: TEXT.badge.notReady };
  const o = overview();
  const borrowAcc = o.rows.find((r) => r.isBorrow);
  if (borrowAcc && borrowAcc.invalid) return { ok: false, dot: '#f56c6c', note: TEXT.badge.invalid };
  // 锁定的借用源没有权益时借用静默无效；dock 是唯一始终可见的表面，必须给信号
  if (o.borrowMode === 'manual' && o.borrowReason) return { ok: false, dot: '#e6a23c', note: o.borrowReason };
  if (stats.proxyFail > 0 && stats.proxyOk === 0)
    return { ok: false, dot: '#f56c6c', note: TEXT.badge.failing };
  return { ok: true, dot: '', note: '' };
}

function afterChange(markReload = true) {
  resetCache();
  invalidateMixinKey();
  pushConfig(liveConfig());
  if (markReload) {
    needsReload = true;
    if (syncReloadBanner) syncReloadBanner();
  }
  if (syncHeaderPower) syncHeaderPower();
  renderLive();
}

/** 供菜单命令复用：改完设置后必须走同一套失效，不能只刷界面。 */
export function invalidateAfterSettingsChange() {
  afterChange(true);
  refreshPanel();
}

const dock = createDockRenderer({
  getRoot: () => root,
  getState: state,
  onToggleBorrow: () => invalidateAfterSettingsChange(),
  onBorrowChanged: () => invalidateAfterSettingsChange()
});

function formatBitrate(kbps) {
  if (!kbps) return '';
  if (kbps >= 1000) return (kbps / 1000).toFixed(1) + 'M';
  return kbps + 'k';
}

function formatVipDue(dueMs) {
  if (!dueMs || dueMs <= 0) return { text: '', warn: false };
  const diff = dueMs - Date.now();
  if (diff <= 0) return { text: TEXT.pool.dueExpired, warn: true };
  const days = Math.ceil(diff / DAY_MS);
  if (days <= 7) return { text: TEXT.pool.dueSoon(days), warn: true };
  return { text: TEXT.pool.dueDays(days), warn: false };
}

function makeChip(label, initial, onToggle, title) {
  let on = !!initial;
  const btn = el('button', 'chip' + (on ? ' on' : ''));
  btn.type = 'button';
  if (title) btn.title = title;
  btn.appendChild(el('span', '', label));
  btn.appendChild(el('span', 'dot-sm'));
  btn.addEventListener('click', () => {
    on = !on;
    btn.classList.toggle('on', on);
    onToggle(on);
  });
  btn.update = (val) => {
    on = !!val;
    btn.classList.toggle('on', on);
  };
  return btn;
}

/* ---------------- 面板内容 ---------------- */

function buildPanel(panel) {
  /* --- Sticky 头部 + 3-Tab 导航 --- */
  const headWrap = el('div', 'head-wrap');
  const head = el('div', 'head');
  head.appendChild(el('div', 'title', TITLE));
  head.appendChild(el('div', 'ver', 'v' + VERSION));
  const powerBtn = el('button', 'power-btn');
  powerBtn.type = 'button';
  const updatePower = () => {
    const on = store.isEnabled();
    powerBtn.classList.toggle('on', on);
    powerBtn.textContent = TEXT.switches.borrowShort + ' ' + (on ? TEXT.switches.on : TEXT.switches.off);
  };
  syncHeaderPower = updatePower;
  updatePower();
  powerBtn.addEventListener('click', () => {
    store.setEnabled(!store.isEnabled());
    afterChange(true);
    dock.renderDot();
  });
  head.appendChild(powerBtn);
  const closeBtn = el('div', 'x', '✕');
  closeBtn.title = TEXT.qr.cancel;
  closeBtn.addEventListener('click', () => toggle(false));
  head.appendChild(closeBtn);
  headWrap.appendChild(head);

  const tabsBar = el('div', 'tabs');
  const tabBtns = {};
  const poolBadge = el('span', 'tab-badge', String(overview().rows.length));
  for (const key of ['play', 'pool', 'enhance', 'settings']) {
    const b = el('button', key === activeTab ? 'on' : '');
    b.type = 'button';
    b.appendChild(el('span', '', TEXT.tabs[key]));
    if (key === 'pool') b.appendChild(poolBadge);
    b.addEventListener('click', () => switchTab(key));
    tabBtns[key] = b;
    tabsBar.appendChild(b);
  }
  headWrap.appendChild(tabsBar);
  panel.appendChild(headWrap);

  const panes = {
    play: el('div', 'tab-pane'),
    pool: el('div', 'tab-pane'),
    enhance: el('div', 'tab-pane'),
    settings: el('div', 'tab-pane')
  };

  function switchTab(name) {
    activeTab = name;
    for (const k of Object.keys(panes)) {
      panes[k].style.display = k === name ? '' : 'none';
      tabBtns[k].classList.toggle('on', k === name);
    }
    if (name === 'play') renderLive();
    if (name === 'pool' && rerenderPool) rerenderPool();
    if (name === 'settings') renderDiag();
  }
  switchTabFn = switchTab;

  /* TAB 1：播放 */
  const playSec = section();
  const reloadBanner = el('div', 'banner');
  reloadBanner.style.display = 'none';
  reloadBanner.appendChild(el('span', '', TEXT.live.reloadBanner));
  const reloadNowBtn = mkBtn(
    TEXT.live.reloadNow,
    () => {
      needsReload = false;
      reloadBanner.style.display = 'none';
      reloadPlayer();
    },
    { className: 'act pri xs' }
  );
  reloadBanner.appendChild(reloadNowBtn);
  syncReloadBanner = () => {
    reloadBanner.style.display = needsReload ? 'flex' : 'none';
  };
  playSec.appendChild(reloadBanner);

  const live = el('div');
  live.id = ID + '-live';
  playSec.appendChild(live);
  panes.play.appendChild(playSec);

  /* --- 当前播放流导出（独立于 renderLive 定时重绘，默认收起） --- */
  const streamExport = createStreamExportDrawer(ID);
  panes.play.appendChild(streamExport.root);

  /* --- 取流策略 --- */
  const strat = section(TEXT.strategyTitle);
  const scopeSeg = segmented(
    BORROW_SCOPES.map((k) => ({ value: k, label: TEXT.scope.presets[k] })),
    store.getBorrowScope(),
    (v) => {
      store.setBorrowScope(v);
      afterChange(true);
    }
  );
  strat.appendChild(row(TEXT.scope.label, scopeSeg, TEXT.scope.tip));

  const qOpts = Object.entries(QUALITY_PRESETS).map(([k, v]) => ({
    value: k,
    label: { max: '最高', uhd: '4K', hd60: '1080P60', hd: '1080P' }[k] || k,
    title: `${v.label}（qn=${v.qn}）`
  }));
  const qualitySeg = segmented(qOpts, store.getQuality(), (v) => {
    store.setQuality(v);
    afterChange(true);
  });
  strat.appendChild(row(TEXT.quality.video, qualitySeg));

  const cOpts = Object.entries(TEXT.codec.presets).map(([k, label]) => ({
    value: k,
    label,
    title: TEXT.codec.titles[k] || label
  }));
  const codecSeg = segmented(cOpts, store.getCodec(), (v) => {
    store.setCodec(v);
    afterChange(true);
  });
  strat.appendChild(row(TEXT.codec.label, codecSeg));

  const audioSeg = segmented(
    AUDIO_PREFS.map((k) => ({ value: k, label: TEXT.audio.presets[k] })),
    store.getAudioPref(),
    (v) => {
      store.setAudioPref(v);
      afterChange(true);
    }
  );
  strat.appendChild(row(TEXT.audio.label, audioSeg, TEXT.audio.tip));

  const cdnSeg = segmented(
    CDN_MODES.map((k) => ({ value: k, label: TEXT.cdn.presets[k] })),
    store.getCdnMode(),
    (v) => {
      store.setCdnMode(v);
      afterChange(true);
    }
  );
  strat.appendChild(row(TEXT.cdn.label, cdnSeg, TEXT.cdn.tip));

  const lOpts = Object.entries(LIVE_QN_PRESETS).map(([k]) => ({
    value: k,
    label: { max: '原画', blue: '蓝光', super: '超清' }[k] || k
  }));
  const liveSeg = segmented(lOpts, store.getLiveQn(), (v) => {
    store.setLiveQn(v);
    afterChange(true);
  });
  strat.appendChild(row(TEXT.quality.live, liveSeg));
  panes.play.appendChild(strat);

  /* TAB 2：账号 */
  const poolSec = section();
  const poolHead = el('div', 'lbl-row');
  poolHead.appendChild(el('div', 'lbl', TEXT.pool.title));
  const poolHeadBtns = el('div');
  poolHeadBtns.style.cssText = 'display:flex;gap:5px;align-items:center';

  let addOpen = overview().rows.length === 0;
  const addToggleBtn = el('button', 'act pri xs', addOpen ? TEXT.pool.addClose : TEXT.pool.addToggle);
  addToggleBtn.type = 'button';

  const recheckAllBtn = mkBtn(
    TEXT.pool.actions.recheckAll,
    async () => {
      recheckAllBtn.disabled = true;
      say(TEXT.pool.states.recheckingAll, 'var(--fg)');
      const res = await reprobeAll(({ index, total }) => {
        say(`${TEXT.pool.states.recheckingAll} (${index}/${total})`, 'var(--fg)');
      });
      recheckAllBtn.disabled = false;
      renderPool();
      dock.renderDot();
      say(
        `${TEXT.pool.states.recheckAllDone}${res.okCount}/${res.total}` +
          (res.driftedCount ? TEXT.pool.states.recheckAllDrifted : ''),
        res.failCount || res.driftedCount ? '#e6a23c' : '#00a396'
      );
    },
    { className: 'act xs', title: TEXT.pool.states.recheckAllTip }
  );
  recheckAllBtn.style.display = 'none';
  poolHeadBtns.append(addToggleBtn, recheckAllBtn);
  poolHead.appendChild(poolHeadBtns);
  poolSec.appendChild(poolHead);

  /* ---- 折叠式添加账号区（空池自动展开，有号默认隐藏） ---- */
  let stopQr = null;
  const addBox = el('div', 'add-box');
  addBox.style.display = addOpen ? '' : 'none';
  const setAddOpen = (v) => {
    addOpen = !!v;
    addBox.style.display = addOpen ? '' : 'none';
    addToggleBtn.textContent = addOpen ? TEXT.pool.addClose : TEXT.pool.addToggle;
    if (!addOpen && typeof stopQr === 'function') stopQr();
  };
  addToggleBtn.addEventListener('click', () => setAddOpen(!addOpen));

  const taWrap = el('div', 'ta-wrap');
  const ta = el('textarea', 'txt');
  ta.spellcheck = false;
  ta.placeholder = TEXT.account.placeholder;

  const taAction = el('button', 'ta-action', '📋');
  taAction.type = 'button';
  taAction.title = TEXT.account.actions.paste;
  taWrap.append(ta, taAction);
  addBox.appendChild(taWrap);

  const st = el('div', 'msg');
  addBox.appendChild(st);

  const parseBox = el('div');
  parseBox.style.cssText = 'margin-top:6px;display:none';
  const fmtLine = el('div', 'hint');
  fmtLine.style.marginBottom = '5px';
  parseBox.appendChild(fmtLine);

  const presetRow = el('div', 'seg');
  presetRow.style.marginBottom = '6px';
  const fieldList = el('div');
  fieldList.style.cssText =
    'max-height:150px;overflow:auto;border:1px solid var(--sep);border-radius:9px;padding:6px 8px;' +
    'scrollbar-width:thin;scrollbar-color:var(--sb) transparent;background:var(--hov)';
  parseBox.appendChild(presetRow);
  parseBox.appendChild(fieldList);
  addBox.appendChild(parseBox);

  const addBtns = el('div', 'btns');
  const qrBtn = el('button', 'act xs', TEXT.account.actions.qr);
  const saveBtn = el('button', 'act pri xs', TEXT.account.actions.save);
  const testBtn = el('button', 'act xs', TEXT.account.actions.test);
  addBtns.append(qrBtn, saveBtn, testBtn);
  addBox.appendChild(addBtns);

  const qrBox = el('div');
  qrBox.style.cssText =
    'display:none;margin-top:8px;padding:10px;border:1px solid var(--sep);border-radius:11px;' +
    'background:var(--hov);text-align:center';
  const qrImgWrap = el('div');
  qrImgWrap.style.cssText =
    'width:146px;height:146px;margin:0 auto 8px;padding:6px;border-radius:10px;' +
    'background:#fff;display:flex;align-items:center;justify-content:center;position:relative;cursor:pointer';
  const qrHint = el('div', 'hint');
  qrHint.style.marginBottom = '6px';
  qrHint.textContent = TEXT.qr.hint;
  const qrCloseBtn = el('button', 'act xs', TEXT.qr.cancel);
  qrBox.append(qrImgWrap, qrHint, qrCloseBtn);
  addBox.appendChild(qrBox);
  addBox.appendChild(el('div', 'hint', TEXT.account.hint));
  poolSec.appendChild(addBox);

  const poolMsg = el('div', 'msg');
  poolSec.appendChild(poolMsg);

  const poolList = el('div');
  poolList.style.cssText = 'display:flex;flex-direction:column;gap:6px;margin-top:6px';
  poolSec.appendChild(poolList);
  panes.pool.appendChild(poolSec);

  /* ---- 折叠式加密备份与迁移 ---- */
  const bakSec = section();
  bakSec.classList.add('dashed-sec');
  const bakDet = el('details');
  bakDet.appendChild(el('summary', '', TEXT.backup.title));
  const bakBtns = el('div', 'btns');
  const runBackupImport = async (raw) => {
    if (!raw || !raw.trim()) return;
    const pwd = prompt(TEXT.backup.pwdPromptImport);
    if (pwd === null) return;
    const applySettings = confirm(TEXT.backup.importApplySettings);
    try {
      const res = await importEncryptedBackup(raw, pwd, { applySettings });
      if (applySettings) {
        syncFeatures();
        if (syncControls) syncControls();
      }
      if (syncHeaderPower) syncHeaderPower();
      renderPool();
      dock.renderDot();
      renderLive();
      say(`✅ ${TEXT.backup.importedOk}+${res.added} / ↻${res.updated}`, '#00a396');
    } catch (e) {
      say('❌ ' + TEXT.backup.failed + ((e && e.message) || e), '#f56c6c');
    }
  };
  const bakFileInput = el('input');
  bakFileInput.type = 'file';
  bakFileInput.accept = '.json,application/json';
  bakFileInput.style.display = 'none';
  bakFileInput.addEventListener('change', async () => {
    const file = bakFileInput.files && bakFileInput.files[0];
    bakFileInput.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      await runBackupImport(text);
    } catch {
      say('❌ ' + TEXT.backup.importReadFail, '#f56c6c');
    }
  });
  bakBtns.append(
    mkBtn(
      TEXT.backup.exportBtn,
      async () => {
        if (!overview().rows.length) {
          say('⚠ ' + TEXT.backup.emptyPool, '#e6a23c');
          return;
        }
        const pwd = prompt(TEXT.backup.pwdPromptExport);
        if (pwd === null) return;
        try {
          const res = await exportEncryptedBackup(pwd);
          let copied = false;
          try {
            await navigator.clipboard.writeText(res.text);
            copied = true;
          } catch {}
          try {
            const blob = new Blob([res.text], { type: 'application/json;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `bili-toolkit-backup-${new Date().toISOString().slice(0, 10)}.json`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          } catch {}
          say('✅ ' + (copied ? TEXT.backup.exportedOk : TEXT.backup.exportedDownloaded), '#00a396');
        } catch (e) {
          say('❌ ' + TEXT.backup.failed + ((e && e.message) || e), '#f56c6c');
        }
      },
      { className: 'act xs' }
    ),
    mkBtn(TEXT.backup.importBtn, () => bakFileInput.click(), { className: 'act xs' }),
    mkBtn(
      TEXT.backup.importPasteBtn,
      async () => {
        const raw = prompt(TEXT.backup.importPasteAsk);
        await runBackupImport(raw);
      },
      { className: 'act xs' }
    ),
    bakFileInput
  );
  bakDet.append(bakBtns, el('div', 'hint', TEXT.backup.hint));
  bakSec.appendChild(bakDet);
  panes.pool.appendChild(bakSec);

  /* TAB 3：增强 */
  const enhChip = (label, initial, setter, tip) =>
    makeChip(
      label,
      initial,
      (v) => {
        setter(v);
        syncFeatures();
      },
      tip
    );

  const enhPlayerSec = section(TEXT.enhance.playerTitle);
  const layoutSeg = segmented(
    PLAYER_LAYOUTS.map((k) => ({ value: k, label: TEXT.enhance.layouts[k] })),
    store.getPlayerLayout(),
    (v) => {
      store.setPlayerLayout(v);
      syncFeatures();
    }
  );
  enhPlayerSec.appendChild(row(TEXT.enhance.layoutLabel, layoutSeg, TEXT.enhance.layoutTip));

  const autoNextSeg = segmented(
    AUTO_NEXT_MODES.map((k) => ({ value: k, label: TEXT.enhance.autoNextModes[k] })),
    store.getAutoNext(),
    (v) => {
      store.setAutoNext(v);
      syncFeatures();
    }
  );
  enhPlayerSec.appendChild(row(TEXT.enhance.autoNextLabel, autoNextSeg, TEXT.enhance.autoNextTip));

  const volumeBalanceSeg = segmented(
    VOLUME_BALANCE_MODES.map((k) => ({ value: k, label: TEXT.enhance.volumeBalanceModes[k] })),
    store.getVolumeBalance(),
    (v) => {
      store.setVolumeBalance(v);
      syncFeatures();
    }
  );
  enhPlayerSec.appendChild(
    row(TEXT.enhance.volumeBalanceLabel, volumeBalanceSeg, TEXT.enhance.volumeBalanceTip)
  );

  const enhPlayerGrid = el('div', 'chip-grid');
  enhPlayerGrid.style.marginTop = '8px';
  const rememberSpeedChip = enhChip(
    TEXT.enhance.rememberSpeed,
    store.isRememberSpeed(),
    (v) => store.setRememberSpeed(v),
    TEXT.enhance.rememberSpeedTip
  );
  const hotkeysChip = enhChip(
    TEXT.enhance.hotkeys,
    store.isPlayerHotkeys(),
    (v) => store.setPlayerHotkeys(v),
    TEXT.enhance.hotkeysTip
  );
  const noMiniChip = enhChip(
    TEXT.enhance.noMini,
    store.isNoMiniPlayer(),
    (v) => store.setNoMiniPlayer(v),
    TEXT.enhance.noMiniTip
  );
  const skipChargeChip = enhChip(
    TEXT.enhance.skipCharge,
    store.isSkipCharge(),
    (v) => store.setSkipCharge(v),
    TEXT.enhance.skipChargeTip
  );
  enhPlayerGrid.append(rememberSpeedChip, hotkeysChip, noMiniChip, skipChargeChip);
  enhPlayerSec.appendChild(enhPlayerGrid);
  panes.enhance.appendChild(enhPlayerSec);

  const enhCleanSec = section(TEXT.enhance.cleanTitle);
  const feedSeg = segmented(
    FEED_MODES.map((k) => ({ value: k, label: TEXT.enhance.feedModes[k] })),
    store.getFeedMode(),
    (v) => {
      store.setFeedMode(v);
      pushConfig(liveConfig());
      syncFeatures();
      setTimeout(() => refreshHomeFeed(), 80);
    }
  );
  enhCleanSec.appendChild(row(TEXT.enhance.feedLabel, feedSeg, TEXT.enhance.feedTip));

  const enhCleanGrid = el('div', 'chip-grid');
  enhCleanGrid.style.marginTop = '8px';
  const cleanLiveChip = enhChip(
    TEXT.enhance.cleanLive,
    store.isCleanLive(),
    (v) => store.setCleanLive(v),
    TEXT.enhance.cleanLiveTip
  );
  const cleanVideoChip = enhChip(
    TEXT.enhance.cleanVideo,
    store.isCleanVideo(),
    (v) => store.setCleanVideo(v),
    TEXT.enhance.cleanVideoTip
  );
  const ipChip = enhChip(
    TEXT.enhance.showIpLocation,
    store.isShowIpLocation(),
    (v) => store.setShowIpLocation(v),
    TEXT.enhance.showIpLocationTip
  );
  const cleanUrlChip = enhChip(
    TEXT.enhance.cleanUrl,
    store.isCleanUrl(),
    (v) => store.setCleanUrl(v),
    TEXT.enhance.cleanUrlTip
  );
  enhCleanGrid.append(cleanLiveChip, cleanVideoChip, ipChip, cleanUrlChip);
  enhCleanSec.appendChild(enhCleanGrid);
  enhCleanSec.appendChild(el('div', 'hint', TEXT.enhance.hint));
  panes.enhance.appendChild(enhCleanSec);

  /* TAB 4：设置 */
  const swSec = section(TEXT.switches.title);
  const chipGrid = el('div', 'chip-grid');
  const uiChip = makeChip(TEXT.switches.ui, store.isPatchUi(), (v) => {
    store.setPatchUi(v);
    afterChange(true);
  });
  const prefetchChip = makeChip(TEXT.switches.prefetch, store.isPrefetch(), (v) => {
    store.setPrefetch(v);
    afterChange(false);
  });
  const softLogoutChip = makeChip(TEXT.switches.softLogout, store.isSoftLogout(), (v) => {
    store.setSoftLogout(v);
    afterChange(false);
  });
  const quickSwitchChip = makeChip(
    TEXT.switches.quickSwitch,
    store.isQuickSwitch(),
    (v) => {
      store.setQuickSwitch(v);
      dock.renderDot();
    },
    TEXT.switches.quickSwitchTip
  );
  chipGrid.append(uiChip, prefetchChip, softLogoutChip, quickSwitchChip);
  swSec.appendChild(chipGrid);
  panes.settings.appendChild(swSec);

  const regSec = section(TEXT.region.title);
  const rOpts = Object.entries(REGION_MODES).map(([k, v]) => ({ value: k, label: v.label, title: v.hint }));
  const regionSeg = segmented(rOpts, store.getRegion(), (v) => {
    store.setRegion(v);
    afterChange(true);
  });
  regSec.appendChild(row(TEXT.region.label, regionSeg));
  regSec.appendChild(el('div', 'hint', TEXT.region.brief));
  panes.settings.appendChild(regSec);

  const diagSec = section();
  const diagHead = el('div', 'lbl-row');
  diagHead.appendChild(el('div', 'lbl', TEXT.diag.title));
  const diagHookTag = el('span', 'tag muted', TEXT.diag.selfDead);
  diagHookTag.id = ID + '-diag-hook';
  diagHead.appendChild(diagHookTag);
  diagSec.appendChild(diagHead);

  const diagGrid = el('div', 'stat-grid');
  diagGrid.id = ID + '-diag';
  diagSec.appendChild(diagGrid);

  const diagMsg = el('div', 'msg');
  const diagBtns = el('div', 'diag-actions');
  const debugBtn = el('button', 'act xs' + (isDebug() ? ' pri' : ''));
  debugBtn.type = 'button';
  debugBtn.title = TEXT.diag.debugTip;
  const syncDebugBtn = () => {
    const on = isDebug();
    debugBtn.classList.toggle('pri', on);
    debugBtn.textContent = on ? TEXT.diag.actions.debugOn : TEXT.diag.actions.debugOff;
  };
  syncDebugBtn();
  syncControls = () => {
    scopeSeg.update(store.getBorrowScope());
    qualitySeg.update(store.getQuality());
    codecSeg.update(store.getCodec());
    audioSeg.update(store.getAudioPref());
    cdnSeg.update(store.getCdnMode());
    liveSeg.update(store.getLiveQn());
    regionSeg.update(store.getRegion());
    uiChip.update(store.isPatchUi());
    prefetchChip.update(store.isPrefetch());
    softLogoutChip.update(store.isSoftLogout());
    quickSwitchChip.update(store.isQuickSwitch());
    layoutSeg.update(store.getPlayerLayout());
    autoNextSeg.update(store.getAutoNext());
    volumeBalanceSeg.update(store.getVolumeBalance());
    rememberSpeedChip.update(store.isRememberSpeed());
    hotkeysChip.update(store.isPlayerHotkeys());
    noMiniChip.update(store.isNoMiniPlayer());
    skipChargeChip.update(store.isSkipCharge());
    cleanLiveChip.update(store.isCleanLive());
    cleanVideoChip.update(store.isCleanVideo());
    ipChip.update(store.isShowIpLocation());
    feedSeg.update(store.getFeedMode());
    cleanUrlChip.update(store.isCleanUrl());
    syncDebugBtn();
  };
  debugBtn.addEventListener('click', () => {
    const next = !isDebug();
    store.setDebug(next);
    setDebug(next);
    syncDebugBtn();
  });

  diagBtns.append(
    mkBtn(
      TEXT.diag.actions.copyLog,
      async () => {
        try {
          await navigator.clipboard.writeText(exportLog());
          diagMsg.textContent = TEXT.account.states.copiedLog;
          diagMsg.style.color = '#00a396';
        } catch {
          diagMsg.textContent = TEXT.account.states.copyFailed;
          diagMsg.style.color = '#f56c6c';
        }
      },
      { className: 'act xs' }
    ),
    mkBtn(
      TEXT.diag.actions.clearCache,
      () => {
        resetCache();
        renderLive();
        renderDiag();
      },
      { className: 'act xs' }
    ),
    mkBtn(
      TEXT.diag.actions.reprobe,
      async () => {
        diagMsg.textContent = TEXT.diag.retrying;
        diagMsg.style.color = 'var(--fg)';
        store.setStrategy(-1);
        const r = await reprobe();
        invalidateAfterSettingsChange();
        renderPool();
        diagMsg.textContent = r.ok ? '✅ ' + strategyLabel(r.strategy) : '❌ ' + r.reason;
        diagMsg.style.color = r.ok ? '#00a396' : '#f56c6c';
      },
      { className: 'act xs', title: TEXT.diag.reprobeTip }
    ),
    debugBtn
  );
  diagSec.append(diagBtns, diagMsg);

  const diagWarn = el('div', 'hint');
  diagWarn.id = ID + '-diag-warn';
  diagWarn.style.color = '#e6a23c';
  diagSec.appendChild(diagWarn);
  panes.settings.appendChild(diagSec);

  const usageSec = section();
  usageSec.classList.add('dashed-sec');
  usageSec.appendChild(details(TEXT.usage.title, TEXT.usage.body));
  panes.settings.appendChild(usageSec);

  panel.append(panes.play, panes.pool, panes.enhance, panes.settings);

  /* ---------------- 账号池逻辑与交互 ---------------- */
  const say = (text, color) => {
    poolMsg.textContent = text;
    poolMsg.style.color = color;
  };
  const sayInput = (text, color) => {
    st.textContent = text;
    st.style.color = color;
  };

  let poolMismatchNodes = [];
  let currentTagNode = null;
  let renderSeq = 0;
  let autoImportBtn = null;

  function poolFingerprint(o) {
    const rows = (o && o.rows) || [];
    return (
      [
        o.activeId || '',
        o.borrowId || '',
        o.borrowMode || '',
        o.borrowReason || '',
        o.browserMid || '',
        o.borrowedFromOther ? '1' : '0'
      ].join('|') +
      '#' +
      rows
        .map(
          (r) =>
            `${r.id}:${r.isActive}:${r.isBorrow}:${r.vip}:${r.invalid}:${r.stale}:${!!r.checkedAt}:${r.uname}:${r.face}:${r.label}`
        )
        .join('|')
    );
  }

  function renderPoolCards(o) {
    poolBadge.textContent = String(o.rows.length);
    recheckAllBtn.style.display = o.rows.length > 1 ? '' : 'none';
    if (!o.rows.length && !addOpen) setAddOpen(true);

    poolList.textContent = '';
    poolMismatchNodes = [];
    currentTagNode = null;

    if (!o.rows.length) {
      const empty = el('div', 'hint', TEXT.pool.emptyHint);
      empty.style.textAlign = 'center';
      poolList.appendChild(empty);
      return;
    }

    if (o.borrowedFromOther) {
      const donor = o.rows.find((r) => r.id === o.borrowId);
      const name = donor ? donor.label || donor.uname || 'mid ' + donor.mid : '';
      const tip = el('div', 'banner', '✨ ' + TEXT.pool.borrowOther + name);
      poolList.appendChild(tip);
    } else if (o.borrowMode === 'manual') {
      const tip = el('div', 'banner warn', '📌 ' + TEXT.pool.manualBorrow);
      poolList.appendChild(tip);
    }
    // 锁定没权益 / 已失效的借用源时必须说出来，否则借用静默无效、用户毫无线索
    if (o.borrowMode === 'manual' && o.borrowReason) {
      const warn = el('div', 'banner warn', '⚠ ' + o.borrowReason);
      poolList.appendChild(warn);
    }

    for (const r of o.rows) {
      poolList.appendChild(poolRow(r, o));
    }
  }

  function renderPool() {
    const o = overview();
    const initialFp = poolFingerprint(o);
    renderPoolCards(o);

    const token = ++renderSeq;
    overviewAsync()
      .then((full) => {
        if (token !== renderSeq) return;
        if (poolFingerprint(full) !== initialFp) {
          renderPoolCards(full);
          dock.renderDot();
        }
        renderBrowserWho(full);
      })
      .catch(() => {});

    return o;
  }

  async function doAutoImport() {
    if (autoImportBtn) autoImportBtn.disabled = true;
    say(TEXT.pool.states.importing, 'var(--fg)');
    const r = await importBrowserAccount();
    if (autoImportBtn) autoImportBtn.disabled = false;
    if (!r.ok) {
      say(TEXT.pool.states.importNeedCopy, '#e6a23c');
      renderPool();
      return;
    }
    setAddOpen(false);
    renderPool();
    dock.renderDot();
    highlightNew(r.id);
    say(TEXT.pool.states.imported, '#00a396');
  }

  function renderBrowserWho(full) {
    for (const node of poolMismatchNodes) node.remove();
    poolMismatchNodes = [];

    for (const card of poolList.querySelectorAll('[data-acc]')) {
      const id = card.dataset.acc;
      const item = full.rows.find((r) => r.id === id);
      if (!item) continue;
      const isCur = full.browserMid && full.browserMid === item.mid;
      const btn = card.querySelector('[data-role="switch"]');
      if (isCur && btn) btn.remove();
      else if (!isCur && btn) {
        btn.textContent = full.browserMid ? TEXT.pool.actions.switchTo : TEXT.pool.actions.loginToBrowser;
      }
    }

    if (!full.browserMid) {
      if (full.rows && full.rows.length) {
        const tip = el('div', 'hint', TEXT.pool.notLoggedInTip);
        tip.style.color = '#e6a23c';
        poolList.appendChild(tip);
        poolMismatchNodes.push(tip);
        if (currentTagNode) {
          currentTagNode.textContent = TEXT.pool.labels.currentMismatch;
          currentTagNode.className = 'tag muted';
        }
      }
      return;
    }

    if (full.credDrifted) {
      const driftWarn = el('div', 'hint', TEXT.pool.states.credDrifted);
      driftWarn.style.color = '#e6a23c';
      poolList.appendChild(driftWarn);
      poolMismatchNodes.push(driftWarn);
    }

    if (full.browserMismatch) {
      const warn = el('div', 'hint', TEXT.pool.states.browserMismatch);
      warn.style.color = '#e6a23c';
      poolList.appendChild(warn);
      poolMismatchNodes.push(warn);
      if (currentTagNode) {
        currentTagNode.textContent = TEXT.pool.labels.currentMismatch;
        currentTagNode.className = 'tag muted';
      }
    }

    if (!full.inPool) {
      if (full.canAutoImport) {
        const tip = el(
          'div',
          'hint',
          TEXT.pool.autoImportTip + (full.browserUname || 'mid=' + full.browserMid)
        );
        tip.style.color = '#00a396';
        poolList.appendChild(tip);
        poolMismatchNodes.push(tip);
        const b = el('button', 'act pri xs', TEXT.pool.actions.autoImport);
        b.style.marginTop = '4px';
        b.addEventListener('click', doAutoImport);
        poolList.appendChild(b);
        autoImportBtn = b;
        poolMismatchNodes.push(b);
      } else {
        const tip = el('div', 'hint', TEXT.pool.notInPoolTip);
        tip.style.color = '#e6a23c';
        poolList.appendChild(tip);
        poolMismatchNodes.push(tip);
      }
    }
  }

  function poolRow(r, o) {
    const card = el('div');
    card.dataset.acc = r.id;
    let borderCss = 'border:1px solid var(--sep);background:var(--hov);';
    if (r.isBorrow && o.borrowedFromOther) {
      borderCss = 'border:1px solid rgba(0,163,150,.45);background:rgba(0,163,150,.05);';
    } else if (r.isActive) {
      borderCss = 'border:1px solid rgba(0,180,216,.3);background:var(--hov);';
    }
    card.style.cssText = borderCss + 'border-radius:11px;padding:8px 9px;';

    const top = el('div');
    top.style.cssText = 'display:flex;align-items:center;gap:7px';

    if (r.face) {
      const img = el('img', 'avatar');
      img.src = r.face;
      img.referrerPolicy = 'no-referrer';
      img.alt = '';
      top.appendChild(img);
    } else {
      const init = (r.label || r.uname || (r.mid ? String(r.mid) : '?'))[0] || '?';
      top.appendChild(el('div', 'avatar avatar-initial', init));
    }

    const infoCol = el('div');
    infoCol.style.cssText = 'flex:1;min-width:0';
    const name = el('div', '', r.label || r.uname || 'mid ' + (r.mid || '?'));
    name.style.cssText =
      'font-size:12px;font-weight:600;line-height:1.25;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
    infoCol.appendChild(name);

    const due = r.vip ? formatVipDue(r.vipDueDate) : { text: '', warn: false };
    const meta = el('div');
    meta.style.cssText =
      'font-size:11px;line-height:1.25;margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' +
      (due.warn ? 'color:#e6a23c;opacity:.92' : 'opacity:.52');
    meta.textContent = [r.uname && r.label ? r.uname : '', r.mid ? 'mid=' + r.mid : '', due.text]
      .filter(Boolean)
      .join(' · ');
    infoCol.appendChild(meta);
    top.appendChild(infoCol);

    const tags = el('div');
    tags.style.cssText = 'display:flex;align-items:center;gap:4px;flex-shrink:0';
    if (r.isActive) {
      currentTagNode = el('span', 'tag on', TEXT.pool.labels.current);
      tags.appendChild(currentTagNode);
    }
    if (r.isBorrow) {
      tags.appendChild(el('span', 'tag borrow', TEXT.pool.labels.borrowed));
    }
    if (r.invalid) {
      const t = el('span', 'tag warn', TEXT.pool.labels.invalid);
      t.title = TEXT.pool.states.invalidTip;
      tags.appendChild(t);
    } else if (r.stale && r.checkedAt) {
      const t = el('span', 'tag muted', TEXT.pool.states.stale);
      t.title = TEXT.pool.states.staleTip;
      tags.appendChild(t);
    }
    tags.appendChild(
      el(
        'span',
        'tag ' + (r.vip ? 'vip' : r.invalid ? 'muted' : r.checkedAt ? 'plain' : 'muted'),
        r.vip
          ? TEXT.pool.labels.vip
          : r.invalid
            ? TEXT.pool.labels.plain
            : r.checkedAt
              ? TEXT.pool.labels.plain
              : TEXT.pool.labels.unknown
      )
    );
    top.appendChild(tags);
    card.appendChild(top);

    const acts = el('div');
    acts.style.cssText = 'display:flex;gap:4px;margin-top:7px;flex-wrap:wrap;align-items:center';

    const isBrowserCurrent = o.browserMid && o.browserMid === r.mid;
    if (!isBrowserCurrent) {
      const switchText = o.browserMid ? TEXT.pool.actions.switchTo : TEXT.pool.actions.loginToBrowser;
      const b = el('button', 'act xs' + (o.canWrite ? ' pri' : ''), switchText);
      b.dataset.role = 'switch';
      b.disabled = !o.canWrite;
      if (!o.canWrite) b.title = TEXT.pool.states.switchUnsupported;
      b.addEventListener('click', () => doSwitch(r.id));
      acts.appendChild(b);
    }
    if (r.vip && !r.isBorrow) {
      const b = el('button', 'act xs', TEXT.pool.actions.useAsBorrow);
      b.addEventListener('click', () => doBorrow(r.id));
      acts.appendChild(b);
    }
    if (o.borrowMode === 'manual' && r.isBorrow) {
      const b = el('button', 'act xs', TEXT.pool.actions.autoBorrow);
      b.title = TEXT.pool.states.autoBorrowTip;
      b.addEventListener('click', () => doAutoBorrow());
      acts.appendChild(b);
    }

    const mgmt = el('div');
    mgmt.style.cssText = 'display:flex;gap:4px;margin-left:auto';
    mgmt.append(
      mkBtn(TEXT.pool.actions.recheck, () => doRecheck(r.id), {
        className: 'act xs',
        title: TEXT.pool.states.recheckTip
      }),
      mkBtn(TEXT.pool.actions.rename, () => doRename(r.id), { className: 'act xs' }),
      mkBtn(TEXT.pool.actions.remove, () => doForget(r.id), { className: 'act xs' })
    );
    acts.appendChild(mgmt);
    card.appendChild(acts);
    return card;
  }

  const doRecheck = async (id) => {
    const before = overview();
    const beforeRow = before.rows.find((x) => x.id === id);
    say(TEXT.pool.states.rechecking, 'var(--fg)');
    const r = await reprobe(id);
    const after = overview();
    const afterRow = after.rows.find((x) => x.id === (r.id || id));
    if (
      r.ok &&
      (r.synced ||
        after.borrowId !== before.borrowId ||
        (beforeRow && afterRow && (beforeRow.vip !== afterRow.vip || beforeRow.invalid !== afterRow.invalid)))
    ) {
      afterChange(true);
    }
    renderPool();
    dock.renderDot();
    if (r.ok) {
      const label = r.account.vipStatus === 1 ? TEXT.pool.labels.vip : TEXT.pool.labels.plain;
      if (r.drifted) {
        say('⚠ ' + (r.account.uname || '?') + ' · ' + label + TEXT.pool.states.recheckDrifted, '#e6a23c');
      } else {
        say(
          '✅ ' + (r.account.uname || '?') + ' · ' + label,
          r.account.vipStatus === 1 ? '#00a396' : '#e6a23c'
        );
      }
    } else say('❌ ' + r.reason + (r.drifted ? TEXT.pool.states.recheckDrifted : ''), '#f56c6c');
  };

  const doBorrow = (id) => {
    useAsBorrowSource(id);
    afterChange(true);
    renderPool();
    dock.renderDot();
    say(TEXT.pool.states.borrowSet, '#00a396');
  };

  const doAutoBorrow = () => {
    useAutoBorrowSource();
    afterChange(true);
    renderPool();
    dock.renderDot();
    say(TEXT.pool.states.borrowAuto, '#00a396');
  };

  const doRename = (id) => {
    const cur = overview().rows.find((r) => r.id === id);
    const name = prompt(TEXT.pool.actions.renameAsk, (cur && cur.label) || (cur && cur.uname) || '');
    if (name === null) return;
    renamePoolAccount(id, name);
    renderPool();
    dock.renderDot();
    say(TEXT.pool.states.renamed, 'var(--fg)');
  };

  const doForget = (id) => {
    if (!confirm(TEXT.pool.confirms.remove)) return;
    const r = forgetAccount(id);
    if (r.ok && r.wasBorrow) {
      needsReload = true;
      if (syncReloadBanner) syncReloadBanner();
    }
    renderPool();
    dock.renderDot();
    renderLive();
    say(r.ok ? TEXT.pool.states.removed : r.reason, r.ok ? '#00a396' : '#f56c6c');
  };

  const doSwitch = async (id) => {
    const curO = overview();
    const isLogin = !curO.browserMid;
    if (curO.credDrifted && curO.browserMid) {
      if (!confirm(TEXT.pool.confirms.switchDrifted)) return;
    } else if (!store.isQuickSwitch()) {
      const confirmMsg = isLogin ? TEXT.pool.confirms.loginToBrowser : TEXT.pool.confirms.switch;
      if (!confirm(confirmMsg)) return;
    }
    say(TEXT.pool.states.switching, 'var(--fg)');
    const r = await switchLoginTo(id);
    if (!r.ok) {
      say(r.reason === 'unsupported' ? TEXT.pool.states.switchUnsupported : '❌ ' + r.reason, '#f56c6c');
      return;
    }
    renderPool();
    const warn = r.reason ? ' · ⚠ ' + TEXT.pool.states.switchPartial : '';
    if (r.needReload) {
      say(
        TEXT.pool.states.switched + (r.stale.length ? ' · ' + TEXT.pool.states.switchDeleted : '') + warn,
        '#00a396'
      );
      setTimeout(() => location.reload(), 900);
    } else {
      say(
        (r.reason ? '⚠ ' + r.reason : TEXT.pool.states.switchSelf) + warn,
        r.reason ? '#e6a23c' : 'var(--fg)'
      );
    }
  };

  rerenderPool = renderPool;

  /* ---- Cookie 解析逻辑 ---- */
  let parsedFields = null;
  let chosen = new Set();

  function renderFields() {
    fieldList.textContent = '';
    if (!parsedFields) return;
    let inAuto = false;
    for (const k of sortFields(Object.keys(parsedFields))) {
      const t = tierOf(k);
      const isAuto = t.tier === 'auto';
      if (isAuto && !inAuto) {
        inAuto = true;
        const sep = el('div', 'hint', TEXT.account.presetsHint);
        sep.style.cssText = 'margin:5px 0 2px;opacity:.55';
        fieldList.appendChild(sep);
      }
      const lab = el('label');
      lab.style.cssText =
        'display:flex;align-items:center;gap:6px;font-size:12px;padding:2px 0;' +
        (isAuto ? 'opacity:.5;cursor:default' : 'cursor:pointer');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.checked = chosen.has(k);
      if (isAuto) cb.style.cursor = 'pointer';
      cb.addEventListener('change', () => {
        cb.checked ? chosen.add(k) : chosen.delete(k);
        updateTaFromChoice();
      });
      const name = el('span', '', k);
      name.style.cssText =
        'font-family:var(--mono);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis';
      if (!chosen.has(k)) name.style.opacity = '.4';
      const badge = el('span', 'tag ' + (TAG_KIND[t.tier] || 'plain'), t.label);
      lab.append(cb, name, badge);
      fieldList.appendChild(lab);
    }
  }

  function updateTaFromChoice() {
    if (!parsedFields) return;
    const picked = joinCookie(parsedFields, sortFields([...chosen]));
    if (picked) ta.value = picked;
    renderFields();
    updateTaAction();
  }

  function doParse() {
    updateTaAction();
    const text = ta.value.trim();
    if (!text) {
      parsedFields = null;
      parseBox.style.display = 'none';
      return;
    }
    const { fields, format } = parseCookieText(text);
    const n = Object.keys(fields).length;
    if (!n) {
      parsedFields = null;
      parseBox.style.display = 'none';
      sayInput('⚠ ' + TEXT.account.states.parseFail, '#e6a23c');
      return;
    }
    parsedFields = fields;
    chosen = new Set(pickFields(fields, 'essential'));
    parseBox.style.display = '';
    fmtLine.textContent =
      TEXT.account.parsed(format, n) + (fields.SESSDATA ? '' : ' · ⚠ ' + TEXT.account.missing);
    presetRow.textContent = '';
    for (const p of [
      { v: 'essential', label: TEXT.account.presets.essential },
      { v: 'all', label: TEXT.account.presets.all }
    ]) {
      const b = el('button', p.v === 'essential' ? 'on' : '', p.label);
      b.addEventListener('click', () => {
        chosen = new Set(pickFields(fields, p.v));
        for (const x of presetRow.children) x.className = '';
        b.className = 'on';
        updateTaFromChoice();
      });
      presetRow.appendChild(b);
    }
    updateTaFromChoice();
    if (!fields.SESSDATA) sayInput('⚠ ' + TEXT.account.states.noSessdata, '#f56c6c');
    else sayInput(TEXT.account.states.ready, 'var(--fg)');
  }

  const updateTaAction = () => {
    if (ta.value.trim()) {
      taAction.textContent = '✕';
      taAction.title = TEXT.account.actions.clear;
    } else {
      taAction.textContent = '📋';
      taAction.title = TEXT.account.actions.paste;
    }
  };

  ta.addEventListener('input', () => {
    updateTaAction();
    clearTimeout(ta._t);
    ta._t = setTimeout(doParse, 260);
  });
  ta.addEventListener('paste', () =>
    setTimeout(() => {
      updateTaAction();
      doParse();
    }, 0)
  );

  taAction.addEventListener('click', async () => {
    if (ta.value.trim()) {
      ta.value = '';
      parsedFields = null;
      chosen = new Set();
      parseBox.style.display = 'none';
      sayInput(TEXT.account.states.cleared, 'var(--fg)');
      updateTaAction();
      ta.focus();
    } else {
      try {
        const t = await navigator.clipboard.readText();
        if (t) {
          ta.value = t;
          updateTaAction();
          doParse();
        } else sayInput(TEXT.account.states.clipboardEmpty, '#f56c6c');
      } catch {
        sayInput(TEXT.account.states.clipboardDenied, '#f56c6c');
      }
    }
  });

  const runProbe = async (cookie, save) => {
    const msg = save ? say : sayInput;
    msg(TEXT.account.states.verifying, 'var(--fg)');
    saveBtn.disabled = testBtn.disabled = true;
    const r = save ? await saveAccount(cookie) : await testAccount(cookie);
    saveBtn.disabled = testBtn.disabled = false;

    if (r.reason === 'empty') {
      msg(TEXT.account.states.empty, '#f56c6c');
      return;
    }
    if (r.reason === 'incomplete') {
      msg('❌ ' + ((r.problems && r.problems.join('；')) || TEXT.account.states.noSessdata), '#f56c6c');
      return;
    }
    if (r.ok) {
      const vip = r.account.vipStatus === 1 ? TEXT.pool.labels.vip : TEXT.pool.labels.plain;
      msg(
        '✅ ' +
          (r.account.uname || '?') +
          ' · ' +
          vip +
          '\n' +
          (save
            ? r.isNew
              ? !overview().browserMid
                ? TEXT.account.states.savedNotLoggedIn
                : TEXT.account.states.savedNote
              : TEXT.account.states.savedTwice
            : strategyLabel(r.strategy)),
        r.account.vipStatus === 1 ? '#00a396' : '#e6a23c'
      );
      if (save) {
        ta.value = '';
        parsedFields = null;
        chosen = new Set();
        parseBox.style.display = 'none';
        updateTaAction();
        setAddOpen(false);
        renderPool();
        dock.renderDot();
        highlightNew(r.id);
      }
    } else {
      if (save && r.saved) {
        renderPool();
        dock.renderDot();
      }
      msg('❌ ' + r.reason, '#f56c6c');
    }
  };

  function highlightNew(id) {
    const card = poolList.querySelector('[data-acc="' + id + '"]');
    if (!card) return;
    card.scrollIntoView({ block: 'nearest' });
    card.style.transition = 'box-shadow .2s';
    card.style.boxShadow = '0 0 0 2px var(--ring)';
    setTimeout(() => {
      card.style.boxShadow = '';
    }, 1400);
  }

  saveBtn.addEventListener('click', () => runProbe(ta.value, true));
  testBtn.addEventListener('click', () => runProbe(ta.value || '', false));

  /* ---- 扫码流程 ---- */
  let qrPollTimer = null;
  let currentQrKey = '';
  let qrPolling = false;

  stopQr = function () {
    if (qrPollTimer) {
      clearInterval(qrPollTimer);
      qrPollTimer = null;
    }
    currentQrKey = '';
    qrPolling = false;
    qrBox.style.display = 'none';
  };

  function renderQrSvg(svgMarkup) {
    qrImgWrap.textContent = '';
    if (!svgMarkup) return;
    try {
      if (typeof DOMParser !== 'undefined') {
        const doc = new DOMParser().parseFromString(svgMarkup, 'image/svg+xml');
        const svgNode = doc && doc.documentElement;
        if (svgNode && String(svgNode.tagName || '').toLowerCase() === 'svg') {
          const imported = document.importNode ? document.importNode(svgNode, true) : svgNode;
          imported.style.width = '100%';
          imported.style.height = '100%';
          qrImgWrap.appendChild(imported);
          return;
        }
      }
    } catch {}
    qrImgWrap.innerHTML = svgMarkup;
    const svgEl = qrImgWrap.querySelector('svg');
    if (svgEl) {
      svgEl.style.width = '100%';
      svgEl.style.height = '100%';
    }
  }

  async function startQr() {
    stopQr();
    qrBox.style.display = '';
    qrImgWrap.textContent = '';
    qrImgWrap.appendChild(el('div', 'hint', TEXT.qr.loading));
    qrHint.textContent = TEXT.qr.hint;
    qrHint.style.color = 'var(--fg)';

    const res = await fetchQrCode();
    if (!res.ok) {
      qrImgWrap.textContent = '';
      const errEl = el('div', 'hint', res.error || TEXT.qr.refresh);
      errEl.style.color = '#f56c6c';
      qrImgWrap.appendChild(errEl);
      qrHint.textContent = TEXT.qr.refresh;
      qrHint.style.color = '#f56c6c';
      return;
    }

    const myKey = res.qrcodeKey;
    currentQrKey = myKey;
    renderQrSvg(res.svg || '');

    qrPollTimer = setInterval(async () => {
      if (!currentQrKey || currentQrKey !== myKey || qrPolling) return;
      qrPolling = true;
      let p;
      try {
        p = await pollQrCode(myKey);
      } finally {
        qrPolling = false;
      }
      if (currentQrKey !== myKey) return;
      if (!p.ok) {
        qrHint.textContent = p.message;
        qrHint.style.color = '#f56c6c';
        return;
      }
      if (p.state === 'waiting') {
        qrHint.textContent = TEXT.qr.hint;
        qrHint.style.color = 'var(--fg)';
      } else if (p.state === 'scanned') {
        qrHint.textContent = TEXT.qr.scanned;
        qrHint.style.color = '#00a396';
      } else if (p.state === 'expired') {
        stopQr();
        qrBox.style.display = '';
        qrImgWrap.textContent = '';
        const exp = el('div', 'hint', TEXT.qr.expiredBox);
        exp.style.cssText = 'color:#e6a23c;line-height:1.5;white-space:pre-line';
        qrImgWrap.appendChild(exp);
        qrHint.textContent = TEXT.qr.expired;
        qrHint.style.color = '#e6a23c';
      } else if (p.state === 'confirmed') {
        stopQr();
        say(TEXT.qr.confirmed, '#00a396');
        const saved = await saveAndApplyScannedAccount(p.cookie);
        setAddOpen(false);
        renderPool();
        dock.renderDot();
        if (saved.ok) {
          highlightNew(saved.id);
          const whoTag = saved.account ? ' (' + (saved.account.uname || saved.account.mid) + ')' : '';
          if (saved.switch && !saved.switch.ok) {
            say('⚠ ' + TEXT.qr.switchWarnToast + (saved.switch.reason || '') + whoTag, '#e6a23c');
          } else {
            say('✅ ' + TEXT.qr.successToast + whoTag, '#00a396');
            if (saved.switch && saved.switch.needReload) {
              setTimeout(() => location.reload(), 1200);
            }
          }
        } else {
          say('❌ ' + TEXT.qr.failedToast + saved.reason, '#f56c6c');
        }
      }
    }, 1500);
  }

  qrBtn.addEventListener('click', () => {
    if (qrBox.style.display === 'none') startQr();
    else stopQr();
  });
  qrImgWrap.addEventListener('click', () => {
    if (!qrPollTimer) startQr();
  });
  qrCloseBtn.addEventListener('click', stopQr);
  stopQrGlobal = stopQr;

  // 初始化 Tab 与各区内容（空池首次打开直达账号页）
  switchTab(overview().rows.length ? 'play' : 'pool');
  renderLive();
  if (activeTab !== 'pool') renderPool();
  renderDiag();
}

/* ---------------- 实时刷新 ---------------- */

function renderLive() {
  const box = document.getElementById(ID + '-live');
  if (!box) return;
  box.textContent = '';
  const c = resolveLiveMedia();
  const s = state();

  const hero = el('div', 'hero');
  const q = el('div', 'q', c ? qualityName(c.quality) : '—');
  if (c && c.quality >= 120) q.style.color = '#fb7299';
  hero.appendChild(q);
  hero.appendChild(
    el('div', 'sub', c ? (c.fromCache ? TEXT.live.cache : TEXT.live.live) : s.note || TEXT.live.idle)
  );
  if (c) {
    const right = el('div', 'hero-right');
    if (c.maxQuality && c.quality && c.maxQuality > c.quality) {
      right.appendChild(el('span', 'tag vip', TEXT.live.maxAvailable(qualityName(c.maxQuality))));
    }
    if (c.cdnScore !== null && c.cdnScore !== undefined) {
      if (c.cdnScore <= 0) {
        right.appendChild(el('span', 'tag on', TEXT.live.officialCdn));
      } else if (c.cdnScore >= 2) {
        right.appendChild(el('span', 'tag borrow', TEXT.live.pcdn));
      }
    }
    if (right.children.length) hero.appendChild(right);
  }
  box.appendChild(hero);

  const g = el('div', 'live-grid');
  const put = (k, v, full = false) => {
    const item = el('div', 'kv' + (full ? ' full' : ''));
    item.appendChild(el('span', 'k', k));
    const val = el('span', 'v', v);
    val.title = v;
    item.appendChild(val);
    g.appendChild(item);
  };
  const codecText = c
    ? [codecName(c.codec), formatBitrate(c.kbps)].filter((x) => x && x !== '—').join(' · ') || '—'
    : '—';
  put(TEXT.live.resolution, c && c.width ? c.width + '×' + c.height : '—');
  put(TEXT.live.codec, codecText);
  put(TEXT.live.audio, (c && c.audioLabel) || '—');
  put(TEXT.live.cdn, (c && c.cdnHost) || '—');
  put(
    TEXT.live.options,
    c && c.formats && c.formats.length ? c.formats.map(qualityName).join(' / ') : '—',
    true
  );
  box.appendChild(g);
}

function renderDiag() {
  const box = document.getElementById(ID + '-diag');
  if (!box) return;
  box.textContent = '';
  const c = cacheStats();
  const put = (k, v) => {
    const cell = el('div', 'stat-box');
    cell.appendChild(el('div', 'n', String(v)));
    cell.appendChild(el('div', 'l', k));
    box.appendChild(cell);
  };
  put(TEXT.diag.ok, stats.proxyOk);
  put(TEXT.diag.fallback, stats.proxyFail);
  put(TEXT.diag.cacheHit, stats.cacheServed);
  put(TEXT.diag.coalesced, c.coalesced);

  pingHook();
  const hookTag = document.getElementById(ID + '-diag-hook');
  if (hookTag) {
    const sc = getHookSelfCheck();
    const hits = stats.proxyOk + stats.cacheServed;
    let txt = TEXT.diag.selfDead;
    let cls = 'tag warn';
    if (sc) {
      const borrowActive = sc.canBorrow !== undefined ? sc.canBorrow : sc.hidePlayinfo;
      if (!sc.playinfoHooked) {
        txt = TEXT.diag.selfNoPlayinfo;
        cls = 'tag warn';
      } else if (!borrowActive) {
        txt = (hits ? TEXT.diag.selfPlayinfoNotNeeded : TEXT.diag.selfNoBorrow).replace('{n}', hits);
        cls = 'tag plain';
      } else if (!hits) {
        txt = TEXT.diag.selfNoIntercept;
        cls = 'tag plain';
      } else if (sc.playinfoHidden) {
        txt = TEXT.diag.selfOk.replace('{n}', hits);
        cls = 'tag on';
      } else {
        txt = TEXT.diag.selfPlayinfoOff.replace('{n}', hits);
        cls = 'tag borrow';
      }
    }
    hookTag.className = cls;
    hookTag.textContent = txt;
    hookTag.title = sc
      ? TEXT.diag.selfCheckTip + TEXT.diag.selfHookForward.replace('{n}', sc.intercepted)
      : TEXT.diag.selfCheckTip;
  }

  const warnNode = document.getElementById(ID + '-diag-warn');
  if (warnNode) {
    const msg = stats.lastError || cookieProblem();
    warnNode.textContent = msg || '';
    warnNode.style.display = msg ? '' : 'none';
  }
}

/* ---------------- 挂载与开关 ---------------- */

function toggle(force) {
  if (!root || !root.isConnected) return;
  open = force === undefined ? !open : force;
  const p = root.querySelector('.panel');
  if (!p) return;
  p.classList.toggle('show', open);
  if (open) {
    if (syncHeaderPower) syncHeaderPower();
    if (syncControls) syncControls();
    if (syncReloadBanner) syncReloadBanner();
    if (rerenderPool) rerenderPool();
    renderLive();
    renderDiag();
    if (!tickTimer) {
      tickTimer = setInterval(() => {
        if (activeTab === 'play') renderLive();
        if (activeTab === 'settings') renderDiag();
      }, 1000);
    }
  } else {
    if (stopQrGlobal) stopQrGlobal();
    if (tickTimer) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
  }
  dock.renderDot();
}

function isEditableNode(elNode) {
  if (!elNode) return false;
  const tag = String(elNode.tagName || '').toUpperCase();
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    !!elNode.isContentEditable ||
    (typeof elNode.getAttribute === 'function' && elNode.getAttribute('role') === 'textbox')
  );
}

function isEditableEvent(e) {
  if (!e) return false;
  if (typeof e.composedPath === 'function') {
    const path = e.composedPath();
    if (Array.isArray(path)) {
      for (const n of path) {
        if (isEditableNode(n)) return true;
      }
    }
  }
  return isEditableNode(e.target);
}

export function mountPanel() {
  if (root && root.isConnected) {
    dock.renderDot();
    return true;
  }
  // document-start 时挂载点可能尚不存在，返回 false 交给调用方重试
  const host = document.body || document.documentElement;
  if (!host) return false;
  ensureStyle(ID);
  root = document.createElement('div');
  root.id = ID;
  const panelEl = el('div', 'panel glass');
  const dockWrapEl = el('div', 'dock-wrap');
  const dockTrayEl = el('div', 'dock-tray glass');
  const dotEl = el('div', 'dot glass');
  dotEl.setAttribute('role', 'button');
  dotEl.tabIndex = 0;
  dotEl.appendChild(el('div', 'face'));
  dockWrapEl.append(dockTrayEl, dotEl);
  root.append(panelEl, dockWrapEl);
  host.appendChild(root);

  const panel = panelEl;
  buildPanel(panel);

  const dot = dotEl;
  dot.addEventListener('click', () => toggle());
  dot.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggle();
    }
  });
  const wrap = root.querySelector('.dock-wrap');
  if (wrap) {
    wrap.addEventListener('mouseenter', () => dock.renderDockTray());
  }

  if (!globalListenersBound) {
    globalListenersBound = true;
    lastSeenCookieSig = readCookieIdentitySig();
    const syncIfCookieChanged = () => {
      const curSig = readCookieIdentitySig();
      if (curSig === lastSeenCookieSig) return;
      const prevMid = lastSeenCookieSig.split('|')[0];
      const curMid = curSig.split('|')[0];
      lastSeenCookieSig = curSig;
      if (curMid !== prevMid) {
        invalidateBrowserWho();
        resetCache();
        syncActiveFromCookie();
        dock.renderDot();
      }
      syncBrowserSessionToPool()
        .catch(() => {})
        .finally(() => {
          overviewAsync()
            .then(() => {
              dock.renderDot();
              if (open && rerenderPool) rerenderPool();
            })
            .catch(() => {});
        });
    };
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && open) {
        toggle(false);
        return;
      }
      if (
        e.altKey &&
        e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        String(e.key || '').toLowerCase() === 'b' &&
        !isEditableEvent(e)
      ) {
        e.preventDefault();
        toggle();
      }
    });
    document.addEventListener('DOMContentLoaded', () => dock.renderDot());
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) syncIfCookieChanged();
    });
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('focus', syncIfCookieChanged);
    }
    // root 被摘掉后重挂会再进本函数，必须只装一次，否则监听与 interval 会叠加
    setInterval(() => {
      syncIfCookieChanged();
      dock.renderDot();
    }, 2000);
  }
  dock.renderDot();
  return true;
}

/** 菜单命令统一走这里，避免出现第二份配置界面 */
export function openPanel() {
  if (!mountPanel()) return;
  if (switchTabFn && !overview().rows.length) switchTabFn('pool');
  toggle(true);
}

/** 外部（如代理完成或跨标签页同步）要求刷新徽标与面板时调用 */
export function refreshPanel() {
  // root 可能被 SPA 摘掉，globalListenersBound 确保重挂不叠加监听
  if ((!root || !root.isConnected) && !mountPanel()) return;
  dock.renderDot();
  if (syncHeaderPower) syncHeaderPower();
  if (syncControls) syncControls();
  if (open) {
    if (rerenderPool) rerenderPool();
    renderLive();
    renderDiag();
  }
}
