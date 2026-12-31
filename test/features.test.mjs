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
    '.next-play .switch-button.on, .next-play .switch-btn.on, .auto-play .switch-btn.on',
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

  // list 模式在多P最后一P时自动切 handoff=2 并在播完时点击取消
  autoDoc.selectors.set('.video-pod__item', [
    { className: 'video-pod__item' },
    { className: 'video-pod__item active' }
  ]);
  check('isLastPart 识别多P最后一P', mod.isLastPart(autoDoc, autoDoc.location) === true);
  r2.checked = false;
  mod.syncPlayerUx({ autoNext: 'list' }, { doc: autoDoc, loc: autoDoc.location, storage: fakeStorage });
  check('list 模式最后一P时 DOM 切到 handoff=2', r2.checked === true);
  if (endVideo._ev.ended) endVideo._ev.ended();
  check('list 模式最后一P播完点击取消', cancelClicks === 3);

  // 反向同步：手动改 B 站 handoff 单选框同步回面板
  const syncEvents = [];
  const r0Listeners = [];
  const r2Listeners = [];
  r0.value = '0';
  r2.value = '2';
  r0.addEventListener = (t, fn) => t === 'change' && r0Listeners.push(fn);
  r2.addEventListener = (t, fn) => t === 'change' && r2Listeners.push(fn);
  autoDoc.selectors.set('.bpx-player-ctrl-setting-handoff-content input.bui-radio-input', [r0, r2]);
  autoDoc.selectors.set('.video-pod__item', [
    { className: 'video-pod__item active' },
    { className: 'video-pod__item' }
  ]);
  mod.syncPlayerUx(
    { autoNext: 'list' },
    { doc: autoDoc, loc: autoDoc.location, storage: fakeStorage, onSync: (k, v) => syncEvents.push([k, v]) }
  );
  check('程序主动切换不触发反向同步', syncEvents.length === 0);
  r2.checked = true;
  for (const fn of r2Listeners) fn();
  check(
    '手动切 B 站播完暂停同步回 store 与回调',
    gm.get('b.autoNext') === 'off' && syncEvents[0]?.[1] === 'off',
    [gm.get('b.autoNext'), syncEvents]
  );

  // 音量均衡：storage + DOM + 双向同步
  const volListeners = [];
  let volClicks = 0;
  const volInput = {
    tagName: 'INPUT',
    checked: true,
    click() {
      volClicks++;
      this.checked = !this.checked;
      for (const fn of volListeners) fn();
    },
    closest: () => null,
    addEventListener(t, fn) {
      if (t === 'change') volListeners.push(fn);
    }
  };
  autoDoc.selectors.set(
    '.bpx-player-ctrl-setting-volumebalance input, .bpx-player-ctrl-setting-volume-balance input, .bpx-player-ctrl-setting-loudness input',
    volInput
  );
  check(
    'applyVolumeBalanceStorage off 写入 bpx_player_profile.media.volumeBalance=false',
    mod.applyVolumeBalanceStorage('off', fakeStorage) === true &&
      JSON.parse(lsData.get('bpx_player_profile')).media.volumeBalance === false
  );
  mod.syncPlayerUx(
    { autoNext: 'off', volumeBalance: 'off' },
    { doc: autoDoc, loc: autoDoc.location, storage: fakeStorage, onSync: (k, v) => syncEvents.push([k, v]) }
  );
  check(
    '音量均衡 off 自动取消勾选且不触发反向回写',
    volClicks === 1 && volInput.checked === false && syncEvents.length === 1
  );
  volInput.checked = true;
  for (const fn of volListeners) fn();
  check(
    '手动开启 B 站音量均衡反向同步回面板',
    gm.get('b.volumeBalance') === 'on' &&
      syncEvents[syncEvents.length - 1]?.[0] === 'volumeBalance' &&
      syncEvents[syncEvents.length - 1]?.[1] === 'on',
    [gm.get('b.volumeBalance'), syncEvents]
  );

  mod.resetPlayerUxForTest();

  // [4b] Review 回归测试：unsafeWindow / 路由 / SPA 竞态 / 开关分离 / 零开销 / 委托 / 布局 / 临时倍速
  {
    const rxCode = await bundleCjs('src/features/player-ux.js');
    const rxGm = new Map();
    const fakeUnsafeWin = {
      __INITIAL_STATE__: {
        videoData: { bvid: 'BV1rx0000001', pages: [{ cid: 1 }, { cid: 2 }, { cid: 3 }] },
        ugc_season: {
          sections: [{ episodes: [{ bvid: 'BV1s00000001' }, { bvid: 'BV1s00000002' }] }]
        }
      }
    };
    const rx = loadInVm(rxCode, {
      unsafeWindow: fakeUnsafeWin,
      GM_getValue: (k, d) => (rxGm.has(k) ? rxGm.get(k) : d),
      GM_setValue: (k, v) => rxGm.set(k, v)
    });

    // 1. isLastPart：unsafeWindow / stale bvid / ?p=N / bangumi / list / active attrs / ugc_season
    const pDoc = makeFakeDoc({ hostname: 'www.bilibili.com', pathname: '/video/BV1rx0000001/', search: '' });
    check(
      'isLastPart 从 unsafeWindow 读取 pages（P1 非末P）',
      rx.isLastPart(pDoc, { pathname: '/video/BV1rx0000001/', search: '?p=1' }) === false
    );
    check(
      'isLastPart 从 unsafeWindow 读取 pages（P3 末P）',
      rx.isLastPart(pDoc, { pathname: '/video/BV1rx0000001/', search: '?p=3' }) === true
    );
    check(
      'isLastPart 拒绝不匹配的 stale bvid 状态',
      rx.isLastPart(pDoc, { pathname: '/video/BV1other00001/', search: '?p=1' }) === true
    );
    pDoc.selectors.set('.video-pod__item', [
      { className: 'video-pod__item is-active' },
      { className: 'video-pod__item' },
      { className: 'video-pod__item' }
    ]);
    check(
      'isLastPart ?p=N 优先于未更新的旧 DOM active',
      rx.isLastPart(pDoc, { pathname: '/video/BV1rx0000001/', search: '?p=3' }) === true
    );
    check(
      'isLastPart 在仅靠 DOM 时识别 is-active / aria-current=page / data-playing',
      rx.isLastPart(
        {
          querySelectorAll: (sel) =>
            sel === '.video-pod__item'
              ? [
                  { className: 'video-pod__item' },
                  {
                    className: 'video-pod__item',
                    getAttribute: (k) => (k === 'aria-current' ? 'page' : null)
                  }
                ]
              : []
        },
        { pathname: '/video/BV1other00001/', search: '' },
        null
      ) === true &&
        rx.isLastPart(
          {
            querySelectorAll: (sel) =>
              sel === '.video-pod__item'
                ? [
                    { className: 'video-pod__item' },
                    {
                      className: 'video-pod__item',
                      getAttribute: (k) => (k === 'data-playing' ? 'true' : null)
                    }
                  ]
                : []
          },
          { pathname: '/video/BV1other00001/', search: '' },
          null
        ) === true
    );
    const emptyDoc = makeFakeDoc({ hostname: 'www.bilibili.com', pathname: '/bangumi/play/ep123/' });
    check(
      'isLastPart 番剧页无列表时保守返回 false',
      rx.isLastPart(emptyDoc, { pathname: '/bangumi/play/ep123/', search: '' }, null) === false
    );
    const bgmDoc = makeFakeDoc({ hostname: 'www.bilibili.com', pathname: '/bangumi/play/ep123/' });
    bgmDoc.selectors.set('.ep-item, [class*="numberListItem"], [class*="episode-item"]', [
      { className: 'ep-item' },
      { className: 'ep-item active' }
    ]);
    check(
      'isLastPart 番剧页识别最后一集 .ep-item',
      rx.isLastPart(bgmDoc, { pathname: '/bangumi/play/ep123/', search: '' }, null) === true
    );
    check(
      'isLastPart /list/ 无列表时保守返回 false',
      rx.isLastPart(emptyDoc, { pathname: '/list/ml123/', search: '' }, null) === false
    );
    const seasonDoc = makeFakeDoc({ hostname: 'www.bilibili.com', pathname: '/video/BV1s00000001/' });
    check(
      'isLastPart 识别 ugc_season 非末集与末集',
      rx.isLastPart(seasonDoc, { pathname: '/video/BV1s00000001/', search: '' }) === false &&
        rx.isLastPart(seasonDoc, { pathname: '/video/BV1s00000002/', search: '' }) === true
    );

    // 2. .continuous-btn 不被 applyAutoNextDom('list') 误点
    let recSwClicks = 0;
    let podSwClicks = 0;
    const sepDoc = makeFakeDoc({ hostname: 'www.bilibili.com', pathname: '/video/BV1sep/', search: '' });
    sepDoc.selectors.set(
      '.next-play .switch-button.on, .next-play .switch-btn.on, .auto-play .switch-btn.on',
      {
        click: () => recSwClicks++
      }
    );
    sepDoc.selectors.set('.continuous-btn .switch-btn', {
      click: () => podSwClicks++
    });
    const sepR0 = {
      checked: false,
      click() {
        this.checked = true;
      },
      closest: () => null
    };
    sepDoc.selectors.set('.bpx-player-ctrl-setting-handoff-content input.bui-radio-input[value="0"]', sepR0);
    rx.applyAutoNextDom('list', sepDoc, sepDoc.location, null);
    check(
      'applyAutoNextDom list 仅点推荐连播开关不误点 .continuous-btn',
      recSwClicks === 1 && podSwClicks === 0
    );

    // 3. 默认态零开销、不劫持；handoff=1 释放到 default；isTrusted=false 被忽略
    const zDoc = makeFakeDoc({ hostname: 'www.bilibili.com', pathname: '/video/BV1zero/', search: '' });
    let zr1Listeners = [];
    const zr1 = {
      value: '1',
      checked: false,
      matches: (s) => s.includes('bui-radio-input'),
      addEventListener: (t, fn) => t === 'change' && zr1Listeners.push(fn)
    };
    let zVolListeners = [];
    const zVol = {
      tagName: 'INPUT',
      type: 'checkbox',
      checked: false,
      addEventListener: (t, fn) => t === 'change' && zVolListeners.push(fn)
    };
    zDoc.selectors.set('.bpx-player-ctrl-setting-handoff-content input.bui-radio-input', [zr1]);
    zDoc.selectors.set(
      '.bpx-player-ctrl-setting-volumebalance input, .bpx-player-ctrl-setting-volume-balance input, .bpx-player-ctrl-setting-loudness input',
      zVol
    );
    zDoc.selectors.set('video', {
      videoWidth: 1280,
      videoHeight: 720,
      duration: 60,
      currentTime: 0,
      playbackRate: 1,
      addEventListener() {}
    });
    rx.syncPlayerUx({ autoNext: 'default', volumeBalance: 'default' }, { doc: zDoc, loc: zDoc.location });
    check(
      '默认态不挂载全局 change/click 委托监听',
      !zDoc._listeners.get('change')?.size && !zDoc._listeners.get('click')?.size
    );
    zDoc.dispatch('change', { target: zr1, isTrusted: true });
    zDoc.dispatch('change', { target: zVol, isTrusted: true });
    check(
      '默认态手动改原生开关不劫持 store',
      rxGm.get('b.autoNext') === undefined && rxGm.get('b.volumeBalance') === undefined
    );

    const zEvents = [];
    rx.syncPlayerUx(
      { autoNext: 'list', volumeBalance: 'off' },
      { doc: zDoc, loc: zDoc.location, onSync: (k, v) => zEvents.push([k, v]) }
    );
    zr1.checked = true;
    for (const fn of zr1Listeners) fn({ target: zr1, isTrusted: false });
    check('isTrusted=false 合成事件不触发反向同步', rxGm.get('b.autoNext') === undefined);
    for (const fn of zr1Listeners) fn({ target: zr1, isTrusted: true });
    check('handoff=1 单集循环将 autoNext 释放回 default', rxGm.get('b.autoNext') === 'default');

    // 4. findVolumeBalanceInput 文本扫描（BUI label + parent 兄弟 input）与委托同步
    const sibInput = { tagName: 'INPUT', type: 'checkbox', checked: true };
    const buiLabel = {
      tagName: 'LABEL',
      textContent: '音量均衡',
      querySelector: () => null,
      parentElement: {
        querySelectorAll: (s) => (s === 'input' ? [sibInput] : []),
        querySelector: (s) => (s === 'input[type="checkbox"]' ? sibInput : null)
      }
    };
    const scanDoc = makeFakeDoc({ hostname: 'www.bilibili.com', pathname: '/video/BV1scan/', search: '' });
    scanDoc.selectors.set(
      '.bpx-player-ctrl-setting-more-content label, .bpx-player-ctrl-setting-others-content label, .bpx-player-ctrl-setting-box .bui-switch, .bpx-player-ctrl-setting-box .bui-checkbox, .bpx-player-ctrl-setting-more-content [class*="setting-"], .bpx-player-ctrl-setting-others-content [class*="setting-"]',
      [buiLabel]
    );
    check(
      'findVolumeBalanceInput 扫描定位 BUI 兄弟 checkbox',
      rx.findVolumeBalanceInput(scanDoc) === sibInput
    );
    rx.syncPlayerUx({ volumeBalance: 'off' }, { doc: scanDoc, loc: scanDoc.location });
    sibInput.checked = true;
    scanDoc.dispatch('change', { target: sibInput, isTrusted: true });
    check('文档委托 change 同步懒渲染音量均衡开关', rxGm.get('b.volumeBalance') === 'on');
    rx.resetPlayerUxForTest();

    // 5. forceLayoutSwitch：首屏尊重已有 web/full，运行期热切 wide→web，绝不打断 full/mini
    let curScreen = 'web';
    let lWebClicks = 0;
    let lWideClicks = 0;
    const layDoc = makeFakeDoc({ hostname: 'www.bilibili.com', pathname: '/video/BV1lay/', search: '' });
    layDoc.selectors.set('.bpx-player-container', { getAttribute: () => curScreen });
    layDoc.selectors.set('.bpx-player-ctrl-web', { click: () => lWebClicks++ });
    layDoc.selectors.set('.bpx-player-ctrl-wide', { click: () => lWideClicks++ });
    rx.syncPlayerUx({ playerLayout: 'wide' }, { doc: layDoc, loc: layDoc.location });
    check('首屏已有 web 时不强行切换', lWideClicks === 0 && lWebClicks === 0);
    rx.syncPlayerUx({ playerLayout: 'web' }, { doc: layDoc, loc: layDoc.location });
    check('运行期热切已在目标模式时不重复点击', lWebClicks === 0);
    curScreen = 'wide';
    rx.syncPlayerUx({ playerLayout: 'off' }, { doc: layDoc, loc: layDoc.location });
    rx.syncPlayerUx({ playerLayout: 'web' }, { doc: layDoc, loc: layDoc.location });
    check('运行期热切 wide→web 点击网页全屏按钮', lWebClicks === 1);
    curScreen = 'full';
    rx.syncPlayerUx({ playerLayout: 'wide' }, { doc: layDoc, loc: layDoc.location });
    curScreen = 'mini';
    rx.syncPlayerUx({ playerLayout: 'web' }, { doc: layDoc, loc: layDoc.location });
    check('运行期切换绝不打断 full / mini 状态', lWideClicks === 0 && lWebClicks === 1);
    rx.resetPlayerUxForTest();

    // 6. scheduleCancelEnding 跳过隐藏按钮并在 autoNext=default 时停止
    let hiddenCancelClicks = 0;
    const cDoc = makeFakeDoc({ hostname: 'www.bilibili.com', pathname: '/video/BV1can/', search: '' });
    const cVideo = {
      videoWidth: 1280,
      videoHeight: 720,
      duration: 10,
      currentTime: 10,
      ended: true,
      _ev: {},
      addEventListener(t, fn) {
        this._ev[t] = fn;
      }
    };
    cDoc.selectors.set('video', cVideo);
    cDoc.selectors.set('.bpx-player-ending-related-item-cancel', {
      style: { display: 'none' },
      click: () => hiddenCancelClicks++
    });
    rx.syncPlayerUx({ autoNext: 'off' }, { doc: cDoc, loc: cDoc.location });
    if (cVideo._ev.ended) cVideo._ev.ended();
    check('scheduleCancelEnding 不误点隐藏的取消按钮', hiddenCancelClicks === 0);
    rx.resetPlayerUxForTest();

    // 7. Shadow DOM composedPath() 可编辑检测拦截快捷键
    const shDoc = makeFakeDoc({ hostname: 'www.bilibili.com', pathname: '/video/BV1sh/', search: '' });
    const shVideo = {
      videoWidth: 1280,
      videoHeight: 720,
      duration: 100,
      currentTime: 10,
      playbackRate: 1,
      paused: true,
      addEventListener() {}
    };
    shDoc.selectors.set('video', shVideo);
    rx.syncPlayerUx({ playerHotkeys: true }, { doc: shDoc, loc: shDoc.location });
    shDoc.dispatch('keydown', {
      key: '.',
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      target: { tagName: 'BILI-COMMENTS' },
      composedPath: () => [{ tagName: 'TEXTAREA' }, { tagName: 'BILI-COMMENTS' }],
      preventDefault() {}
    });
    check('Shadow DOM 输入框打字不触发帧步进快捷键', shVideo.currentTime === 10);
    rx.resetPlayerUxForTest();

    // 8. 长按 ArrowRight 临时倍速不覆盖已存倍速
    rxGm.set('b.savedSpeed', 1.5);
    const spDoc = makeFakeDoc({ hostname: 'www.bilibili.com', pathname: '/video/BV1sp/', search: '' });
    const spVideo = {
      videoWidth: 1280,
      videoHeight: 720,
      duration: 100,
      currentTime: 10,
      playbackRate: 1,
      _ev: {},
      addEventListener(t, fn) {
        this._ev[t] = fn;
      }
    };
    spDoc.selectors.set('video', spVideo);
    rx.syncPlayerUx({ rememberSpeed: true }, { doc: spDoc, loc: spDoc.location });
    const origNow = Date.now;
    const baseNow = origNow();
    Date.now = () => baseNow + 5000;
    try {
      spDoc.dispatch('keydown', { key: 'ArrowRight', repeat: true, target: { tagName: 'DIV' } });
      spVideo.playbackRate = 2;
      if (spVideo._ev.ratechange) spVideo._ev.ratechange();
      spDoc.dispatch('keyup', { key: 'ArrowRight' });
      spVideo.playbackRate = 1;
      if (spVideo._ev.ratechange) spVideo._ev.ratechange();
    } finally {
      Date.now = origNow;
    }
    check(
      '长按 ArrowRight 临时倍速不覆盖 savedSpeed',
      rxGm.get('b.savedSpeed') === 1.5,
      rxGm.get('b.savedSpeed')
    );
    rx.resetPlayerUxForTest();
  }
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
  gm.set('b.volumeBalance', 'off');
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
      gm.get('b.volumeBalance') === 'off' &&
      gm.get('b.showIpLocation') === true &&
      gm.get('b.feedMode') === 'anon'
  );

  // 非法枚举值被拒绝
  const bakCode = await bundleCjs('src/core/backup.js');
  const bakMod = loadInVm(bakCode);
  const badEnc = await bakMod.encryptBackup(
    {
      accounts: [],
      settings: {
        playerLayout: 'bogus',
        savedSpeed: 99,
        autoNext: 'bad',
        volumeBalance: 'nope',
        feedMode: 'invalid'
      }
    },
    '1234'
  );
  gm.set('b.playerLayout', 'wide');
  gm.set('b.savedSpeed', 1.5);
  gm.set('b.autoNext', 'list');
  gm.set('b.volumeBalance', 'off');
  gm.set('b.feedMode', 'anon');
  await mod.importEncryptedBackup(badEnc, '1234', { applySettings: true });
  check(
    '备份导入拒绝非法 playerLayout / autoNext / volumeBalance / feedMode 与越界 savedSpeed',
    gm.get('b.playerLayout') === 'wide' &&
      gm.get('b.savedSpeed') === 1.5 &&
      gm.get('b.autoNext') === 'list' &&
      gm.get('b.volumeBalance') === 'off' &&
      gm.get('b.feedMode') === 'anon',
    [
      gm.get('b.playerLayout'),
      gm.get('b.savedSpeed'),
      gm.get('b.autoNext'),
      gm.get('b.volumeBalance'),
      gm.get('b.feedMode')
    ]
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
