/**
 * Unit tests for src/features/* and enhancement settings backup roundtrip.
 *   node test/features.test.mjs
 */
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failed = 0;

function check(name, cond, extra) {
  if (cond) {
    console.log(`  \x1b[32m✔\x1b[0m ${name}`);
  } else {
    failed++;
    console.error(`  \x1b[31m✖\x1b[0m ${name}${extra !== undefined ? '  → ' + JSON.stringify(extra) : ''}`);
  }
}

async function bundleCjs(rel) {
  const res = await esbuild.build({
    entryPoints: [path.join(ROOT, rel)],
    bundle: true,
    format: 'cjs',
    platform: 'neutral',
    target: 'es2022',
    write: false,
    logLevel: 'silent'
  });
  return res.outputFiles[0].text;
}

function loadInVm(code, globals = {}) {
  const ctx = {
    URL,
    URLSearchParams,
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    Set,
    Map,
    WeakMap,
    Promise,
    JSON,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    atob,
    btoa,
    crypto: globalThis.crypto,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    console,
    ...globals
  };
  vm.createContext(ctx);
  return vm.runInContext(
    `(function(){ const module = { exports: {} }; const exports = module.exports;\n${code}\nreturn module.exports; })()`,
    ctx
  );
}

function makeFakeDoc({ hostname = 'www.bilibili.com', pathname = '/', search = '' } = {}) {
  const styles = new Map();
  const listeners = new Map();
  const head = {
    appendChild(el) {
      el.parentElement = head;
      if (el.id) styles.set(el.id, el);
      return el;
    }
  };
  const doc = {
    location: { hostname, pathname, search, href: `https://${hostname}${pathname}${search}` },
    head,
    documentElement: { appendChild: (el) => head.appendChild(el) },
    body: null,
    iframes: [],
    selectors: new Map(),
    createElement(tag) {
      const attrs = new Map();
      const cls = new Set();
      return {
        tagName: String(tag).toUpperCase(),
        id: '',
        textContent: '',
        style: { cssText: '', opacity: '' },
        className: '',
        parentElement: null,
        classList: {
          add: (c) => cls.add(c),
          remove: (c) => cls.delete(c),
          toggle: (c, f) =>
            f === undefined ? (cls.has(c) ? cls.delete(c) : cls.add(c)) : f ? cls.add(c) : cls.delete(c),
          contains: (c) => cls.has(c)
        },
        setAttribute: (k, v) => attrs.set(k, String(v)),
        getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
        addEventListener() {},
        prepend() {},
        insertBefore() {},
        appendChild() {},
        remove() {
          if (this.id) styles.delete(this.id);
        }
      };
    },
    getElementById: (id) => styles.get(id) || null,
    getElementsByTagName: (tag) => (tag === 'iframe' ? doc.iframes : []),
    querySelector: (sel) => doc.selectors.get(sel) || null,
    querySelectorAll: (sel) => {
      const v = doc.selectors.get(sel);
      if (!v) return [];
      return Array.isArray(v) ? v : [v];
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (listeners.has(type)) listeners.get(type).delete(fn);
    },
    dispatch(type, event) {
      const set = listeners.get(type);
      if (!set) return;
      for (const fn of set) fn(event);
    },
    _styles: styles,
    _listeners: listeners
  };
  return doc;
}

console.log('\n[1] url-clean');
{
  const code = await bundleCjs('src/features/url-clean.js');
  const historyCalls = [];
  const winListeners = new Map();
  const loc = {
    href: 'https://www.bilibili.com/video/BV1abc/?p=2&vd_source=xyz&spm_id_from=333.1007&from=search&t=35#reply',
    origin: 'https://www.bilibili.com',
    pathname: '/video/BV1abc/',
    search: '?p=2&vd_source=xyz&spm_id_from=333.1007&from=search&t=35',
    hash: '#reply'
  };
  const fakeHistory = {
    state: { s: 1 },
    replaceState(s, t, u) {
      historyCalls.push(['replace', u]);
      if (typeof u === 'string') {
        const parsed = new URL(u, loc.href);
        loc.href = parsed.href;
        loc.pathname = parsed.pathname;
        loc.search = parsed.search;
        loc.hash = parsed.hash;
      }
    },
    pushState(s, t, u) {
      historyCalls.push(['push', u]);
    }
  };
  const fakeWin = {
    history: fakeHistory,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    }
  };
  const mod = loadInVm(code, { window: fakeWin, location: loc, unsafeWindow: fakeWin });

  const cleaned = mod.cleanBiliUrl(
    'https://www.bilibili.com/video/BV1abc/?p=2&t=12&vd_source=aaa&spm_id_from=333&share_source=copy&from=web&hotRank=1&mid=42#h'
  );
  check(
    '移除视频页追踪参数并保留 p/t/hash',
    cleaned === 'https://www.bilibili.com/video/BV1abc/?p=2&t=12#h',
    cleaned
  );

  const searchCleaned = mod.cleanBiliUrl(
    'https://search.bilibili.com/all?keyword=test&from=web&source=home&spm_id_from=333&page=2'
  );
  check(
    '搜索页保留 from/source/keyword/page，移除 spm_id_from',
    searchCleaned.includes('keyword=test') &&
      searchCleaned.includes('from=web') &&
      searchCleaned.includes('source=home') &&
      searchCleaned.includes('page=2') &&
      !searchCleaned.includes('spm_id_from'),
    searchCleaned
  );

  const liveCleaned = mod.cleanBiliUrl(
    'https://live.bilibili.com/blanc/24158116?liteVersion=true&live_from=71001&visit_id=abc&from=nav'
  );
  check(
    '直播间保留 liteVersion，移除 live_from/visit_id/from',
    liveCleaned === 'https://live.bilibili.com/blanc/24158116?liteVersion=true',
    liveCleaned
  );

  const passportUrl = 'https://passport.bilibili.com/login?vd_source=keep&from=home';
  check('passport 域名跳过净化', mod.cleanBiliUrl(passportUrl) === passportUrl);

  const shareWithTime = mod.buildCleanShareUrl(
    'https://www.bilibili.com/video/BV1abc/?p=2&vd_source=x',
    125.9
  );
  check(
    'buildCleanShareUrl 附带整数时间戳 t',
    shareWithTime === 'https://www.bilibili.com/video/BV1abc/?p=2&t=125',
    shareWithTime
  );

  const sharePlain = mod.buildCleanShareUrl('https://live.bilibili.com/24158116?live_from=1', 50);
  check('非点播页不附加时间戳 t', sharePlain === 'https://live.bilibili.com/24158116', sharePlain);

  // 关闭时零操作
  mod.syncUrlClean(false);
  check('关闭时不修改 history', historyCalls.length === 0);

  // 开启后立即净化 + 拦截 pushState
  mod.syncUrlClean(true);
  check(
    '开启后立即清理地址栏',
    loc.href === 'https://www.bilibili.com/video/BV1abc/?p=2&t=35#reply',
    loc.href
  );
  fakeHistory.pushState({}, '', '/video/BV1xyz/?vd_source=drop&p=3');
  check(
    '开启时 pushState 自动净化 URL',
    historyCalls[historyCalls.length - 1][1] === '/video/BV1xyz/?p=3',
    historyCalls[historyCalls.length - 1]
  );

  // 再次关闭后放行原 URL
  mod.syncUrlClean(false);
  fakeHistory.pushState({}, '', '/video/BV1xyz/?vd_source=keep&p=4');
  check(
    '关闭后 pushState 原样放行',
    historyCalls[historyCalls.length - 1][1] === '/video/BV1xyz/?vd_source=keep&p=4',
    historyCalls[historyCalls.length - 1]
  );
}

console.log('\n[2] media-assets');
{
  const code = await bundleCjs('src/features/media-assets.js');
  const mod = loadInVm(code, {
    GM_getValue: (k, d) => d,
    GM_setValue() {},
    GM_xmlhttpRequest() {},
    window: {},
    document: { querySelector: () => null }
  });

  check(
    '升级 http:// 并移除 @ 缩略图后缀',
    mod.normalizeCoverUrl('http://i1.hdslb.com/bfs/archive/abc.jpg@1200w_630h.webp') ===
      'https://i1.hdslb.com/bfs/archive/abc.jpg'
  );
  check(
    '升级协议相对 // URL',
    mod.normalizeCoverUrl('//i0.hdslb.com/bfs/archive/xyz.png@100w') ===
      'https://i0.hdslb.com/bfs/archive/xyz.png'
  );
  check(
    '非法封面返回空串',
    mod.normalizeCoverUrl('javascript:alert(1)') === '' && mod.normalizeCoverUrl('') === ''
  );

  check('SRT 时间 0', mod.formatSrtTime(0) === '00:00:00,000');
  check(
    'SRT 时间 NaN/负数',
    mod.formatSrtTime(NaN) === '00:00:00,000' && mod.formatSrtTime(-3) === '00:00:00,000'
  );
  check('SRT 时间常规 1.234', mod.formatSrtTime(1.234) === '00:00:01,234');
  check('SRT 时间长视频 3661.5', mod.formatSrtTime(3661.5) === '01:01:01,500');
  check('SRT 时间毫秒进位 59.9999 -> 00:01:00,000', mod.formatSrtTime(59.9999) === '00:01:00,000');

  const conv = mod.biliSubtitleToSrt({
    body: [
      { from: 0.5, to: 2.1, content: '第一句' },
      { from: 2.5, to: 3, content: '   ' },
      { from: 59.9999, to: 62, content: '第二句' }
    ]
  });
  check(
    'biliSubtitleToSrt 跳过空行并编号',
    conv.count === 2 &&
      conv.srt.includes('1\n00:00:00,500 --> 00:00:02,100\n第一句') &&
      conv.srt.includes('2\n00:01:00,000 --> 00:01:02,000\n第二句'),
    conv
  );

  const picked = mod.pickPreferredSubtitle([
    { lan: 'ai-zh', subtitle_url: '//s/ai.json' },
    { lan: 'en-US', subtitle_url: '//s/en.json' },
    { lan: 'zh-CN', subtitle_url: '' },
    { lan: 'zh-Hant', subtitle_url: '//s/hant.json' }
  ]);
  check('字幕优先级跳过空 URL 并选中 zh-Hant > ai-zh > en-US', picked && picked.lan === 'zh-Hant', picked);
}

console.log('\n[3] clean-css');
{
  const code = await bundleCjs('src/features/clean-css.js');
  let disconnected = 0;
  class FakeMO {
    constructor(cb) {
      this.cb = cb;
    }
    observe() {}
    disconnect() {
      disconnected++;
    }
  }
  const mod = loadInVm(code, { MutationObserver: FakeMO });

  const wwwDoc = makeFakeDoc({ hostname: 'www.bilibili.com', pathname: '/video/BV1x/' });
  mod.syncCleanCss(
    { cleanVideo: false, cleanLive: false, noMiniPlayer: false },
    { doc: wwwDoc, host: 'www.bilibili.com' }
  );
  check('全部关闭时不注入任何 style', wwwDoc._styles.size === 0);

  mod.syncCleanCss(
    { cleanVideo: true, cleanLive: true, noMiniPlayer: true },
    { doc: wwwDoc, host: 'www.bilibili.com' }
  );
  const vCss = wwwDoc._styles.get('__BILI_VIP__-clean-video')?.textContent || '';
  check(
    'www 下只注入 video 与 no-mini，不注入 live，且包含去横幅与首页/动态去广告规则',
    wwwDoc._styles.has('__BILI_VIP__-clean-video') &&
      wwwDoc._styles.has('__BILI_VIP__-no-mini') &&
      !wwwDoc._styles.has('__BILI_VIP__-clean-live') &&
      vCss.includes('.adblock-tips') &&
      vCss.includes('.floor-single-card') &&
      vCss.includes('.video-page-game-card-small') &&
      vCss.includes(':is(.feed-card,.bili-feed-card,.bili-video-card,.video-list-item):has(') &&
      vCss.includes('.bili-dyn-card-goods'),
    [...wwwDoc._styles.keys()]
  );

  for (const subHost of ['t.bilibili.com', 'search.bilibili.com']) {
    const subDoc = makeFakeDoc({ hostname: subHost, pathname: '/' });
    mod.syncCleanCss({ cleanVideo: true }, { doc: subDoc, host: subHost });
    check(`${subHost} 同样注入站点去广告样式`, subDoc._styles.has('__BILI_VIP__-clean-video'));
  }

  mod.syncCleanCss(
    { cleanVideo: false, cleanLive: false, noMiniPlayer: false },
    { doc: wwwDoc, host: 'www.bilibili.com' }
  );
  check('关闭后移除全部 www style', wwwDoc._styles.size === 0);

  // 直播间 + 同源 /blanc/ iframe + 跨域 iframe
  const liveDoc = makeFakeDoc({ hostname: 'live.bilibili.com', pathname: '/24158116' });
  const blancDoc = makeFakeDoc({ hostname: 'live.bilibili.com', pathname: '/blanc/24158116' });
  liveDoc.iframes.push(
    { contentDocument: blancDoc, addEventListener() {} },
    {
      get contentDocument() {
        throw new Error('cross-origin');
      }
    }
  );
  mod.syncCleanCss({ cleanLive: true, cleanVideo: true }, { doc: liveDoc, host: 'live.bilibili.com' });
  check(
    'live 下同时注入顶层与 /blanc/ 同源 iframe，安全跳过跨域 iframe',
    liveDoc._styles.has('__BILI_VIP__-clean-live') &&
      blancDoc._styles.has('__BILI_VIP__-clean-live') &&
      !liveDoc._styles.has('__BILI_VIP__-clean-video'),
    [[...liveDoc._styles.keys()], [...blancDoc._styles.keys()]]
  );

  mod.syncCleanCss({ cleanLive: false }, { doc: liveDoc, host: 'live.bilibili.com' });
  check(
    '关闭直播间清爽后移除顶层与 iframe 样式并断开 MutationObserver',
    liveDoc._styles.size === 0 && blancDoc._styles.size === 0 && disconnected >= 1,
    { top: liveDoc._styles.size, frame: blancDoc._styles.size, disconnected }
  );
}

console.log('\n[4] player-ux');
{
  const gm = new Map();
  const code = await bundleCjs('src/features/player-ux.js');
  const mod = loadInVm(code, {
    GM_getValue: (k, d) => (gm.has(k) ? gm.get(k) : d),
    GM_setValue: (k, v) => gm.set(k, v)
  });

  check(
    'clampSpeed 边界与取整',
    mod.clampSpeed(5) === 4 && mod.clampSpeed(0.1) === 0.25 && mod.clampSpeed(1.336) === 1.34
  );
  check(
    'stepSpeed 步进',
    mod.stepSpeed(1.5, 0.25) === 1.75 && mod.stepSpeed(4, 0.25) === 4 && mod.stepSpeed(0.25, -0.25) === 0.25
  );

  let paused = false;
  const fakeVideo = {
    videoWidth: 1920,
    videoHeight: 1080,
    duration: 10,
    currentTime: 0.01,
    playbackRate: 1,
    get paused() {
      return paused;
    },
    pause() {
      paused = true;
    },
    _ev: {},
    addEventListener(t, fn) {
      this._ev[t] = fn;
    }
  };
  mod.stepFrame(fakeVideo, -1);
  check(
    'stepFrame 暂停并下限钳制到 0',
    paused === true && fakeVideo.currentTime === 0,
    fakeVideo.currentTime
  );
  mod.stepFrame(fakeVideo, 1);
  check('stepFrame 正向步进 1/30 秒', Math.abs(fakeVideo.currentTime - 1 / 30) < 1e-6, fakeVideo.currentTime);

  // 默认布局只点一次
  const doc = makeFakeDoc({ hostname: 'www.bilibili.com', pathname: '/video/BV1test/', search: '' });
  let wideClicks = 0;
  const container = { getAttribute: () => 'normal' };
  const wideBtn = {
    click() {
      wideClicks++;
    }
  };
  doc.selectors.set('.bpx-player-container', container);
  doc.selectors.set('.bpx-player-ctrl-wide', wideBtn);
  doc.selectors.set('video', fakeVideo);

  gm.set('b.savedSpeed', 2.5);
  const env = { doc, loc: doc.location };
  mod.syncPlayerUx(
    { playerLayout: 'wide', rememberSpeed: true, playerHotkeys: true, skipCharge: false },
    env
  );
  check('默认布局在 normal 状态自动点击宽屏一次', wideClicks === 1, wideClicks);
  mod.syncPlayerUx(
    { playerLayout: 'wide', rememberSpeed: true, playerHotkeys: true, skipCharge: false },
    env
  );
  check('同一路由不重复强行点击宽屏', wideClicks === 1, wideClicks);

  check('记忆倍速初始化恢复为 2.5x', fakeVideo.playbackRate === 2.5, fakeVideo.playbackRate);
  // 模拟播放器初始化瞬间把 rate 刷回 1，防覆盖守卫应阻止覆盖 savedSpeed
  fakeVideo.playbackRate = 1;
  if (fakeVideo._ev.ratechange) fakeVideo._ev.ratechange();
  check(
    'initGuard 窗口内 ratechange=1 不覆盖已存倍速',
    gm.get('b.savedSpeed') === 2.5,
    gm.get('b.savedSpeed')
  );
  fakeVideo.playbackRate = 2.5;

  // 快捷键忽略输入框与修饰键
  const prevTime = fakeVideo.currentTime;
  doc.dispatch('keydown', {
    key: '.',
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    target: { tagName: 'INPUT' },
    preventDefault() {}
  });
  check('输入框聚焦时忽略快捷键', fakeVideo.currentTime === prevTime);
  doc.dispatch('keydown', {
    key: '.',
    shiftKey: false,
    ctrlKey: true,
    metaKey: false,
    altKey: false,
    target: { tagName: 'DIV' },
    preventDefault() {}
  });
  check('按住 Ctrl 时忽略快捷键', fakeVideo.currentTime === prevTime);
  doc.dispatch('keydown', {
    key: '.',
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    target: { tagName: 'DIV' },
    preventDefault() {}
  });
  check('常规 . 键执行帧步进', fakeVideo.currentTime > prevTime, fakeVideo.currentTime);
  doc.dispatch('keydown', {
    key: ']',
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    target: { tagName: 'DIV' },
    preventDefault() {}
  });
  check(
    '] 键提升倍速并持久化',
    fakeVideo.playbackRate === 2.75 && gm.get('b.savedSpeed') === 2.75,
    fakeVideo.playbackRate
  );

  mod.syncPlayerUx(
    { playerLayout: 'off', rememberSpeed: false, playerHotkeys: false, skipCharge: false },
    env
  );
  const afterOffTime = fakeVideo.currentTime;
  doc.dispatch('keydown', {
    key: '.',
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    target: { tagName: 'DIV' },
    preventDefault() {}
  });
  check('关闭快捷键后已卸载监听', fakeVideo.currentTime === afterOffTime);

  // 自动连播 3 档：localStorage / DOM / ended 取消
  const lsData = new Map([
    ['bpx_player_profile', JSON.stringify({ media: { volume: 0.7, handoff: 0 }, dmSetting: { on: true } })]
  ]);
  const fakeStorage = {
    getItem: (k) => (lsData.has(k) ? lsData.get(k) : null),
    setItem: (k, v) => lsData.set(k, String(v))
  };
  check(
    'applyAutoNextStorage default 不改写存储',
    mod.applyAutoNextStorage('default', fakeStorage) === false && !lsData.has('recommend_auto_play')
  );
  check(
    'applyAutoNextStorage list 写 close 并保持 handoff=0',
    mod.applyAutoNextStorage('list', fakeStorage) === true &&
      lsData.get('recommend_auto_play') === 'close' &&
      JSON.parse(lsData.get('bpx_player_profile')).media.handoff === 0 &&
      JSON.parse(lsData.get('bpx_player_profile')).media.volume === 0.7 &&
      JSON.parse(lsData.get('bpx_player_profile')).dmSetting.on === true
  );
  check(
    'applyAutoNextStorage off 写 handoff=2 并保留其他字段',
    mod.applyAutoNextStorage('off', fakeStorage) === true &&
      lsData.get('recommend_auto_play') === 'close' &&
      JSON.parse(lsData.get('bpx_player_profile')).media.handoff === 2 &&
      JSON.parse(lsData.get('bpx_player_profile')).media.volume === 0.7
  );

  const autoDoc = makeFakeDoc({ hostname: 'www.bilibili.com', pathname: '/video/BV1auto/', search: '' });
  let swClicks = 0;
  let r0Clicks = 0;
  let r2Clicks = 0;
  let cancelClicks = 0;
  const r0 = {
    checked: false,
    click() {
      r0Clicks++;
      this.checked = true;
      r2.checked = false;
    },
    closest: () => null
  };
  const r2 = {
    checked: false,
    click() {
      r2Clicks++;
      this.checked = true;
      r0.checked = false;
    },
    closest: () => null
  };
  autoDoc.selectors.set(
    '.next-play .switch-button.on, .next-play .switch-btn.on, .auto-play .switch-btn.on, .continuous-btn .switch-btn.on',
    {
      click() {
        swClicks++;
      }
    }
  );
  autoDoc.selectors.set('.bpx-player-ctrl-setting-handoff-content input.bui-radio-input[value="0"]', r0);
  autoDoc.selectors.set('.bpx-player-ctrl-setting-handoff-content input.bui-radio-input[value="2"]', r2);
  autoDoc.selectors.set('.bpx-player-ending-related-item-cancel', {
    click() {
      cancelClicks++;
    }
  });
  const endVideo = {
    videoWidth: 1280,
    videoHeight: 720,
    duration: 10,
    currentTime: 9,
    playbackRate: 1,
    _ev: {},
    addEventListener(t, fn) {
      this._ev[t] = fn;
    }
  };
  autoDoc.selectors.set('video', endVideo);
  autoDoc.selectors.set('.video-pod__item', [{}, {}]);

  check(
    'applyAutoNextDom default 不点击',
    mod.applyAutoNextDom('default', autoDoc) === false && swClicks === 0 && r0Clicks === 0 && r2Clicks === 0
  );
  mod.syncPlayerUx({ autoNext: 'list' }, { doc: autoDoc, loc: autoDoc.location, storage: fakeStorage });
  check('list 模式关闭侧栏开关并选中 handoff=0', swClicks === 1 && r0Clicks === 1 && r0.checked === true);
  if (endVideo._ev.ended) endVideo._ev.ended();
  check('list 模式多分P时播完不点取消', cancelClicks === 0);
  autoDoc.selectors.set('.video-pod__item', [{}]);
  if (endVideo._ev.ended) endVideo._ev.ended();
  check('list 模式单P时播完点击取消', cancelClicks === 1);
  mod.syncPlayerUx({ autoNext: 'off' }, { doc: autoDoc, loc: autoDoc.location, storage: fakeStorage });
  check('off 模式选中 handoff=2', r2Clicks === 1 && r2.checked === true);
  if (endVideo._ev.ended) endVideo._ev.ended();
  check('off 模式播完点击取消', cancelClicks === 2);

  mod.resetPlayerUxForTest();
}

console.log('\n[5] 加密备份 roundtrip（增强设置）');
{
  const gm = new Map();
  const code = await bundleCjs('src/core/switcher.js');
  const mod = loadInVm(code, {
    GM_getValue: (k, d) => (gm.has(k) ? gm.get(k) : d),
    GM_setValue: (k, v) => gm.set(k, v),
    GM_deleteValue: (k) => gm.delete(k),
    GM_xmlhttpRequest() {},
    window: {
      postMessage() {},
      location: { href: 'https://www.bilibili.com/', origin: 'https://www.bilibili.com' }
    },
    document: { cookie: '' },
    location: { href: 'https://www.bilibili.com/', origin: 'https://www.bilibili.com' }
  });
  gm.set('b.cleanUrl', true);
  gm.set('b.cleanVideo', true);
  gm.set('b.cleanLive', true);
  gm.set('b.playerLayout', 'web');
  gm.set('b.rememberSpeed', true);
  gm.set('b.savedSpeed', 2.5);
  gm.set('b.playerHotkeys', true);
  gm.set('b.noMiniPlayer', true);
  gm.set('b.skipCharge', true);
  gm.set('b.autoNext', 'list');
  gm.set('b.showIpLocation', true);
  gm.set('b.feedMode', 'anon');

  const exp = await mod.exportEncryptedBackup('1234');
  gm.clear();
  await mod.importEncryptedBackup(exp.text, '1234', { applySettings: true });
  check(
    '导入后完整恢复全部增强设置',
    gm.get('b.cleanUrl') === true &&
      gm.get('b.cleanVideo') === true &&
      gm.get('b.cleanLive') === true &&
      gm.get('b.playerLayout') === 'web' &&
      gm.get('b.rememberSpeed') === true &&
      gm.get('b.savedSpeed') === 2.5 &&
      gm.get('b.playerHotkeys') === true &&
      gm.get('b.noMiniPlayer') === true &&
      gm.get('b.skipCharge') === true &&
      gm.get('b.autoNext') === 'list' &&
      gm.get('b.showIpLocation') === true &&
      gm.get('b.feedMode') === 'anon'
  );

  // 非法枚举值被拒绝
  const bakCode = await bundleCjs('src/core/backup.js');
  const bakMod = loadInVm(bakCode);
  const badEnc = await bakMod.encryptBackup(
    {
      accounts: [],
      settings: { playerLayout: 'bogus', savedSpeed: 99, autoNext: 'bad', feedMode: 'invalid' }
    },
    '1234'
  );
  gm.set('b.playerLayout', 'wide');
  gm.set('b.savedSpeed', 1.5);
  gm.set('b.autoNext', 'list');
  gm.set('b.feedMode', 'anon');
  await mod.importEncryptedBackup(badEnc, '1234', { applySettings: true });
  check(
    '备份导入拒绝非法 playerLayout / autoNext / feedMode 与越界 savedSpeed',
    gm.get('b.playerLayout') === 'wide' &&
      gm.get('b.savedSpeed') === 1.5 &&
      gm.get('b.autoNext') === 'list' &&
      gm.get('b.feedMode') === 'anon',
    [gm.get('b.playerLayout'), gm.get('b.savedSpeed'), gm.get('b.autoNext'), gm.get('b.feedMode')]
  );
}

console.log('\n[6] comment-ip');
{
  const code = await bundleCjs('src/features/comment-ip.js');
  let disconnected = 0;
  class FakeMO {
    observe() {}
    disconnect() {
      disconnected++;
    }
  }
  const makeNode = (tag, attrs = {}) => {
    const attrMap = new Map(Object.entries(attrs));
    return {
      tagName: tag.toUpperCase(),
      textContent: '',
      style: { cssText: '' },
      parentNode: null,
      nextSibling: null,
      setAttribute: (k, v) => attrMap.set(k, String(v)),
      getAttribute: (k) => (attrMap.has(k) ? attrMap.get(k) : null),
      remove() {
        if (this.parentNode && this.parentNode._badge === this) this.parentNode._badge = null;
      }
    };
  };
  const makeRenderer = (tag, locationText, usePrivateData = false) => {
    const pub = {
      textContent: '2026-12-28 09:00',
      _badge: null,
      insertAdjacentElement(pos, el) {
        if (pos === 'afterend') {
          this._badge = el;
          el.parentNode = this;
        }
      }
    };
    const actShadow = {
      querySelector: (sel) => (sel === '#pubdate' ? pub : sel === '[data-bili-ip]' ? pub._badge : null)
    };
    const act = { shadowRoot: actShadow };
    const rendererShadow = {
      querySelector: (sel) => (sel === 'bili-comment-action-buttons-renderer' ? act : null)
    };
    const r = {
      tagName: tag.toUpperCase(),
      shadowRoot: rendererShadow,
      ownerDocument: doc,
      _pub: pub
    };
    const payload = { reply_control: locationText ? { location: locationText } : {} };
    if (usePrivateData) r.__data = payload;
    else r.data = payload;
    return r;
  };
  const doc = {
    documentElement: {},
    createElement: (tag) => makeNode(tag),
    querySelectorAll: () => []
  };
  const mainCr = makeRenderer('bili-comment-renderer', 'IP属地：江苏', false);
  const subCr = makeRenderer('bili-comment-reply-renderer', 'IP属地：湖北', true);
  const repliesNode = {
    shadowRoot: { querySelectorAll: (sel) => (sel === 'bili-comment-reply-renderer' ? [subCr] : []) }
  };
  const threadNode = {
    shadowRoot: {
      querySelector: (sel) =>
        sel === 'bili-comment-renderer'
          ? mainCr
          : sel === 'bili-comment-replies-renderer'
            ? repliesNode
            : null
    }
  };
  const commentsNode = {
    shadowRoot: { querySelectorAll: (sel) => (sel === 'bili-comment-thread-renderer' ? [threadNode] : []) }
  };
  doc.querySelectorAll = (sel) => (sel === 'bili-comments' ? [commentsNode] : []);

  const mod = loadInVm(code, { MutationObserver: FakeMO, document: doc });
  check(
    'extractLocationText 读取 data.reply_control.location',
    mod.extractLocationText(mainCr) === 'IP属地：江苏'
  );
  check(
    'extractLocationText 读取 __data.reply_control.location',
    mod.extractLocationText(subCr) === 'IP属地：湖北'
  );
  check('extractLocationText 空值返回空串', mod.extractLocationText({ data: {} }) === '');

  mod.syncCommentIp(true, { doc });
  check(
    '主评论渲染兄弟节点 [data-bili-ip] 且不改 #pubdate',
    mainCr._pub.textContent === '2026-12-28 09:00' &&
      mainCr._pub._badge &&
      mainCr._pub._badge.textContent === 'IP属地：江苏'
  );
  check(
    '楼中楼同样渲染 [data-bili-ip]',
    subCr._pub.textContent === '2026-12-28 09:00' &&
      subCr._pub._badge &&
      subCr._pub._badge.textContent === 'IP属地：湖北'
  );

  mainCr.data.reply_control.location = 'IP属地：北京';
  mod.renderIpOnRenderer(mainCr);
  check(
    'Lit 复用更新时原地刷新 IP 文案',
    mainCr._pub._badge && mainCr._pub._badge.textContent === 'IP属地：北京'
  );

  mainCr.data.reply_control.location = '';
  mod.renderIpOnRenderer(mainCr);
  check('无 location 时移除旧徽标', mainCr._pub._badge === null);

  mod.syncCommentIp(false, { doc });
  check(
    '关闭评论 IP 后移除全部徽标并断开 MutationObserver',
    subCr._pub._badge === null && disconnected >= 1,
    { badge: subCr._pub._badge, disconnected }
  );
}

console.log('');
if (failed) {
  console.error(`\x1b[31m${failed} 项失败\x1b[0m`);
  process.exit(1);
}
console.log('\x1b[32m全部通过\x1b[0m');
