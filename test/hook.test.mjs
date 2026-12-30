/**
 * 主世界钩子集成测试：在 vm 里跑真实的 src/injected/hook.js。
 *   node test/hook.test.mjs
 */
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOK = (
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/injected/hook.js')],
    bundle: true,
    format: 'iife',
    target: ['chrome110', 'firefox110', 'safari16'],
    charset: 'utf8',
    write: false
  })
).outputFiles[0].text;

let failed = 0;
function check(name, cond, extra) {
  if (cond) console.log(`  \x1b[32m✔\x1b[0m ${name}`);
  else {
    failed++;
    console.error(`  \x1b[31m✖\x1b[0m ${name}${extra !== undefined ? '  → ' + JSON.stringify(extra) : ''}`);
  }
}

const TOKEN = 'test-token-1234';
const allTeardowns = [];

function makeEnv(cfgOverrides = {}, responder) {
  const listeners = { message: [], popstate: [] };
  const state = { sent: [], fetched: [] };

  const win = {};
  win.window = win;
  win.globalThis = win;
  win.location = { href: 'https://www.bilibili.com/video/BV1xx', pathname: '/video/BV1xx', search: '' };
  win.history = { pushState: () => {}, replaceState: () => {} };
  win.console = { info() {}, warn() {}, error() {}, debug() {} };
  const timeouts = new Set();
  win.setTimeout = (fn, ms) => {
    const h = setTimeout(() => {
      timeouts.delete(h);
      fn();
    }, ms);
    timeouts.add(h);
    return h;
  };
  win.clearTimeout = (h) => {
    timeouts.delete(h);
    clearTimeout(h);
  };
  const intervals = new Set();
  win.setInterval = (fn, ms) => {
    const h = setInterval(fn, ms);
    intervals.add(h);
    return h;
  };
  win.clearInterval = (h) => {
    intervals.delete(h);
    clearInterval(h);
  };
  win.__teardown = () => {
    timeouts.forEach(clearTimeout);
    timeouts.clear();
    intervals.forEach(clearInterval);
    intervals.clear();
  };
  allTeardowns.push(win.__teardown);
  win.URL = URL;
  win.URLSearchParams = URLSearchParams;
  win.Headers = Headers;
  win.FormData = FormData;
  win.Blob = Blob;
  win.ArrayBuffer = ArrayBuffer;
  win.Uint8Array = Uint8Array;
  win.Promise = Promise;
  win.JSON = JSON;
  win.Math = Math;
  win.Date = Date;
  win.Error = Error;
  win.Event = Event;
  win.Response = Response;
  win.Response.prototype.clone = Response.prototype.clone;

  win.addEventListener = (type, fn) => {
    (listeners[type] || (listeners[type] = [])).push(fn);
  };
  win.postMessage = (msg) => {
    if (!msg || msg.__ns !== '__BILI_VIP__') return;
    if (msg.type === 'hello') {
      setTimeout(() => dispatch({ type: 'welcome', token: TOKEN, cfg: CFG }), 0);
      return;
    }
    if (msg.type === 'req' || msg.type === 'logout') {
      state.sent.push(msg);
      const res = responder ? responder(msg) : { passthrough: true };
      if (!res) return; // 模拟沙箱完全没有回应
      setTimeout(() => dispatch({ type: 'resp', id: msg.id, token: TOKEN, ...res }), 0);
    }
  };
  function dispatch(data) {
    for (const fn of listeners.message || [])
      fn({ data: { __ns: '__BILI_VIP__', ...data }, source: vmGlobalRef });
  }
  let vmGlobalRef = null;
  win.__dispatch = dispatch;

  // 假的原生 XHR：只关心「有没有真的发出去」，并忠实转发事件
  class FakeXHR {
    constructor() {
      this.readyState = 0;
      this.status = 0;
      this.responseType = '';
      this._headers = {};
      this._listeners = Object.create(null);
      /** 事件到达顺序与次数，供断言「每个事件只触发一次」 */
      this.events = [];
    }
    open(method, url) {
      this._method = method;
      this._url = url;
    }
    setRequestHeader(k, v) {
      this._headers[k] = v;
    }
    send() {
      state.fetched.push({ kind: 'xhr', url: this._url });
    }
    addEventListener(type, fn) {
      (this._listeners[type] || (this._listeners[type] = [])).push(fn);
    }
    removeEventListener(type, fn) {
      const a = this._listeners[type] || [];
      const i = a.indexOf(fn);
      if (i >= 0) a.splice(i, 1);
    }
    /**
     * 忠实模拟：真实的 dispatchEvent 会自动调用 onXxx 这个 IDL 事件处理器属性。
     * 这里曾写成 return true 的空实现，于是「onload 被触发两次」这类缺陷
     * 在整个测试里都看不见（钩子当时既直接调 onXxx 又派发事件）。
     */
    dispatchEvent(ev) {
      this.events.push(ev.type);
      const handler = this['on' + ev.type];
      if (typeof handler === 'function') handler.call(this, ev);
      for (const fn of this._listeners[ev.type] || []) fn.call(this, ev);
      return true;
    }
  }
  win.XMLHttpRequest = FakeXHR;

  const realFetch = (url) =>
    Promise.resolve(
      new Response(
        JSON.stringify({
          code: 0,
          data: { vipStatus: 0, vipType: 0, vip: { status: 0, type: 0 }, from: 'A-account' }
        }),
        {
          headers: { 'content-type': 'application/json' }
        }
      )
    );
  win.fetch = (input) => {
    const url = typeof input === 'string' ? input : input.url;
    state.fetched.push({ kind: 'fetch', url });
    return realFetch(url);
  };

  const CFG = {
    ns: '__BILI_VIP__',
    token: TOKEN,
    hosts: ['api.bilibili.com', 'api.live.bilibili.com'],
    sandboxEntries: [
      { host: 'api.bilibili.com', path: '/x/player/wbi/playurl', method: 'GET' },
      { host: 'api.bilibili.com', path: '/pgc/player/web/v2/playurl', method: 'GET' },
      { host: 'api.bilibili.com', path: '/ogv/player/playview', method: 'GET' },
      { host: 'api.bilibili.com', path: '/ogv/player/playview', method: 'POST' }
    ],
    localEntries: [{ host: 'api.bilibili.com', path: '/x/web-interface/nav' }],
    timeoutMs: 2000,
    hidePlayinfo: true,
    patchUi: true,
    prefetch: false,
    ...cfgOverrides
  };

  win.__INITIAL_STATE__ = { videoData: { bvid: 'BV1xx', cid: 123 }, user: { vipStatus: 0, vipType: 0 } };
  win.__playinfo__ = { data: { quality: 32 } }; // 模拟 SSR 内嵌的播放信息

  vm.createContext(win);
  vm.runInContext(HOOK.replace('__BILI_VIP_CFG__', JSON.stringify(CFG)), win, { filename: 'hook.js' });
  // vm 的 context 会给出一层代理，VM 内的 window !== 宿主的 win。
  // 真实浏览器里 ev.source 就是同一个 window，这里必须取 VM 自己的 globalThis 才等价。
  const vmGlobal = vm.runInContext('globalThis', win);
  vmGlobalRef = vmGlobal;

  return { win, state, FakeXHR, vmGlobal };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- 用例 ---------------- */

console.log('\n[1] SSR 的 __playinfo__ 按配置屏蔽');
{
  const on = makeEnv({ hidePlayinfo: true });
  await sleep(260); // 等 SSR 会员字段轮询跑一次
  check('启用借用时读不到 __playinfo__', on.win.__playinfo__ === undefined, on.win.__playinfo__);
  check('vipStatus 被改成 1', on.win.__INITIAL_STATE__.user.vipStatus === 1);
  on.win.__teardown();

  const off = makeEnv({ hidePlayinfo: false });
  check('未启用时 __playinfo__ 原样可读', off.win.__playinfo__ && off.win.__playinfo__.data.quality === 32);
  off.win.__teardown();
}

console.log('\n[2] 白名单内的 XHR 转交沙箱并模拟响应');
{
  const { win, state, FakeXHR } = makeEnv({}, () => ({
    passthrough: false,
    status: 200,
    statusText: 'OK',
    body: JSON.stringify({ code: 0, data: { quality: 120, from: 'B-account' } }),
    headersRaw: 'content-type: application/json'
  }));

  const xhr = new FakeXHR();
  xhr.open('GET', '//api.bilibili.com/x/player/wbi/playurl?bvid=BV1xx&cid=1');
  xhr.onload = function () {
    xhr.onloadCalls = (xhr.onloadCalls || 0) + 1;
  };
  xhr.send();
  await sleep(30);

  check('已向沙箱发出请求', state.sent.length === 1, state.sent.length);
  check(
    'url 被补成绝对地址',
    state.sent[0].url.startsWith('https://api.bilibili.com/x/player/wbi/playurl'),
    state.sent[0].url
  );
  check('没有回落到原生 send', state.fetched.length === 0, state.fetched);
  check('readyState 推进到 4', xhr.readyState === 4, xhr.readyState);
  check('status 为 200', xhr.status === 200);
  check('responseText 是 B 的响应', JSON.parse(xhr.responseText).data.quality === 120);
  check('getResponseHeader 可用', xhr.getResponseHeader('content-type') === 'application/json');

  // 事件恰好各一次。曾经的 bug：onprogress / onload / onloadend 既被直接调用、
  // 又随 fire() 的 dispatchEvent 再触发一遍（onXxx 是 IDL 事件处理器属性，
  // dispatchEvent 会自动调它）。异常翻倍的 onloadend 会让包了一层
  // 「追加数据 / 收尾」的调用方把响应处理两遍。
  // readystatechange 按 readyState 2/3/4 触发三次是正常语义，这里不重复断言。
  check('onload 只被调一次', xhr.onloadCalls === 1, xhr.onloadCalls);
}

console.log('\n[2b] 伪造 XHR：responseType 与事件恰好一次');
{
  const { win, state, FakeXHR } = makeEnv({}, () => ({
    passthrough: false,
    status: 200,
    statusText: 'OK',
    body: JSON.stringify({ code: 0, data: { quality: 120, from: 'B-account' } }),
    headersRaw: 'content-type: application/json'
  }));

  // 播放器常先 send() 再改 responseType —— 钩子按 send 之后的当前值解码
  const xhr = new FakeXHR();
  xhr.open('GET', '//api.bilibili.com/x/player/wbi/playurl?bvid=BV1xx&cid=1');
  xhr.onload = function () {
    xhr.onloadCalls = (xhr.onloadCalls || 0) + 1;
  };
  xhr.send();
  xhr.responseType = 'json';
  await sleep(30);
  check(
    'responseType 改在 send 之后也能解码',
    !!(xhr.response && xhr.response.data && xhr.response.data.quality === 120),
    xhr.response
  );
  check('onload 只触发一次', xhr.onloadCalls === 1, xhr.onloadCalls);
  // readystatechange 按 readyState 2/3/4 触发三次是正常语义，其余必须各一次
  const once = ['loadstart', 'progress', 'load', 'loadend'];
  for (const t of once) check(`${t} 恰好一次`, xhr.events.filter((x) => x === t).length === 1, xhr.events);
  check(
    '事件顺序正确',
    xhr.events.join(',') ===
      'loadstart,readystatechange,readystatechange,progress,readystatechange,load,loadend',
    xhr.events
  );
}

console.log('\n[3] 非白名单请求原样放行');
{
  const { state, FakeXHR } = makeEnv();
  const xhr = new FakeXHR();
  xhr.open('GET', '//api.bilibili.com/x/web-interface/view/detail?bvid=BV1xx');
  xhr.send();
  await sleep(20);
  check('没有转交沙箱', state.sent.length === 0);
  check(
    '走了原生 send',
    state.fetched.length === 1 && state.fetched[0].url.includes('/x/web-interface/view/detail')
  );

  const xhr2 = new FakeXHR();
  xhr2.open('GET', 'https://api.bilibili.com/x/player/wbi/playurlXX');
  xhr2.send();
  await sleep(10);
  check('相似路径不会误伤', state.fetched.length === 2);

  const xhr3 = new FakeXHR();
  xhr3.open('GET', 'https://evil.com/x/player/wbi/playurl');
  xhr3.send();
  await sleep(10);
  check('非白名单主机不会误伤', state.fetched.length === 3);
}

console.log('\n[4] 方法匹配');
{
  const { state, FakeXHR } = makeEnv();
  const xhr = new FakeXHR();
  xhr.open('GET', '//api.bilibili.com/ogv/player/playview?ep_id=1');
  xhr.send();
  await sleep(10);
  check('GET 新版番剧 playview 会转交', state.sent.length === 1, state.sent.length);

  const xhr2 = new FakeXHR();
  xhr2.open('POST', '//api.bilibili.com/ogv/player/playview?ep_id=1');
  xhr2.send('{}');
  await sleep(10);
  check('POST 旧版番剧 playview 也会转交', state.sent.length === 2, state.sent.length);

  const xhr3 = new FakeXHR();
  xhr3.open('POST', '//api.bilibili.com/x/player/wbi/playurl');
  xhr3.send('{}');
  await sleep(10);
  check('方法不匹配时不转交', state.sent.length === 2, state.sent.length);
}

console.log('\n[5] fetch 路径');
{
  const { win, state } = makeEnv({}, () => ({
    passthrough: false,
    status: 200,
    statusText: 'OK',
    body: JSON.stringify({ code: 0, data: { quality: 127 } }),
    headersRaw: 'content-type: application/json'
  }));
  const resp = await win.fetch('//api.bilibili.com/x/player/wbi/playurl?bvid=BV1&cid=1');
  const j = await resp.json();
  check('fetch 返回 B 的数据', j.data.quality === 127, j);
  check('没有回落到原生 fetch', state.fetched.length === 0);

  const resp2 = await win.fetch('//api.bilibili.com/x/web-interface/view/detail');
  check('非白名单走原生 fetch', state.fetched.length === 1);
  check('原生响应可正常读取', (await resp2.json()).code === 0);
}

console.log('\n[6] 沙箱判定 passthrough 时回落到原生请求');
{
  const { win, state, FakeXHR } = makeEnv({}, () => ({ passthrough: true }));
  const xhr = new FakeXHR();
  xhr.open('GET', '//api.bilibili.com/x/player/wbi/playurl?bvid=BV1&cid=1');
  xhr.send();
  await sleep(20);
  check('回落到原生 send', state.fetched.length === 1, state.fetched);
  check('XHR 状态保持未完成', xhr.readyState !== 4);
}

console.log('\n[7] 沙箱不回应时靠超时兜底（不永久熔断）');
{
  const { state, FakeXHR } = makeEnv({}, () => null); // responder 返回 undefined → 永不回应
  const xhr = new FakeXHR();
  xhr.open('GET', '//api.bilibili.com/x/player/wbi/playurl?bvid=BV1&cid=1');
  xhr.send();
  await sleep(20);
  check('超时前不会重复发原生请求', state.fetched.length === 0);
}

console.log('\n[8] 本地伪装接口不打扰沙箱');
{
  const { win, state, FakeXHR } = makeEnv();
  const xhr = new FakeXHR();
  xhr.open('GET', '//api.bilibili.com/x/web-interface/nav');
  xhr.send();
  await sleep(40);
  check('nav 没有转交沙箱', state.sent.length === 0);
  check(
    '用原生 fetch 取回并本地改写',
    state.fetched.some((f) => f.url.includes('/x/web-interface/nav'))
  );
  check('vipStatus 被改成 1', JSON.parse(xhr.responseText).data.vipStatus === 1);
}

console.log('\n[9] 总开关关闭（沙箱回放行）时对页面完全无感');
{
  const env = makeEnv({}, () => ({ passthrough: true }));
  const xhr = new env.FakeXHR();
  xhr.open('GET', '//api.bilibili.com/x/player/wbi/playurl?bvid=BV1&cid=1');
  xhr.send();
  await sleep(20);
  check('走原生请求', env.state.fetched.length === 1);
  check('XHR 不被伪造完成态', xhr.readyState !== 4);
  env.win.__teardown();
}

console.log('\n[10] nanoPlayer (现代番剧播放器) 劫持与流地址接管');
{
  let sandboxedUrl = null;
  const env = makeEnv({ hidePlayinfo: true }, (req) => {
    sandboxedUrl = req.url;
    return {
      body: JSON.stringify({ code: 0, result: { video_info: { quality: 120 } } }),
      headersRaw: 'content-type: application/json'
    };
  });
  const win = env.win;
  win.__PLAYURL_HYDRATE_DATA__ = { result: { video_info: { is_preview: 1 } } };
  check(
    'hydrate 数据保留对象且试看字段被 patch',
    win.__PLAYURL_HYDRATE_DATA__ && win.__PLAYURL_HYDRATE_DATA__.result.video_info.is_preview === 0
  );
  check(
    'hydrate 数据被补充完整 play_video_type',
    win.__PLAYURL_HYDRATE_DATA__.result.play_video_type === 'whole'
  );
  // 模拟真实页面初始化 nanoPlayer
  const dummyNano = {
    createPlayer: (cfg) => ({
      cfg,
      lastRequestConfig: null,
      updateRequestConfig(n) {
        this.lastRequestConfig = n;
      }
    })
  };
  win.nano = dummyNano;
  const created = win.nano.createPlayer({
    episodeId: 766336,
    prefetch: { playUrl: { preview: true } },
    requestConfig: {
      reqHttpPlayUrlInfo: () => Promise.resolve({ preview: true })
    }
  });

  check('prefetch.playUrl 被删除', created.cfg.prefetch.playUrl === undefined);
  check('reqHttpPlayUrlInfo 属性被显式删除', created.cfg.requestConfig.reqHttpPlayUrlInfo === undefined);
  check('reqHttpPlayUrlInfoScope 被删除', created.cfg.requestConfig.reqHttpPlayUrlInfoScope === undefined);
  created.updateRequestConfig({
    reqHttpPlayUrlInfo: () => Promise.resolve({ preview: true }),
    reqHttpPlayUrlInfoScope: [1]
  });
  check(
    'updateRequestConfig 重新塞回的 reqHttpPlayUrlInfo 被清掉',
    created.lastRequestConfig && created.lastRequestConfig.reqHttpPlayUrlInfo === undefined
  );
  check(
    'updateRequestConfig 重新塞回的 reqHttpPlayUrlInfoScope 被清掉',
    created.lastRequestConfig && created.lastRequestConfig.reqHttpPlayUrlInfoScope === undefined
  );
  await win.fetch('https://api.bilibili.com/pgc/player/web/v2/playurl?ep_id=766336');
  check('回落请求被接管转交沙箱', sandboxedUrl && sandboxedUrl.includes('ep_id=766336'), sandboxedUrl);
  win.__teardown();
}

console.log('\n[10b] 晚到的 window.player 也会被接管');
{
  const env = makeEnv({ hidePlayinfo: true });
  const fakePlayer = {
    cfg: null,
    updateRequestConfig(n) {
      this.cfg = n;
    },
    on() {},
    toggleFeature() {},
    play() {
      return Promise.resolve();
    },
    reload() {}
  };
  env.vmGlobal.nano = { createPlayer: (cfg) => ({ cfg }) };
  env.vmGlobal.player = fakePlayer;
  check('window.player 赋值后立即打上接管标记', fakePlayer.__biliVipPlayerHooked === true);
  fakePlayer.updateRequestConfig({
    reqHttpPlayUrlInfo: () => Promise.resolve({ preview: true }),
    reqHttpPlayUrlInfoScope: [1]
  });
  check(
    '晚接管也会净化 updateRequestConfig',
    fakePlayer.cfg && fakePlayer.cfg.reqHttpPlayUrlInfo === undefined
  );
  env.win.__teardown();
}

console.log('\n[10c] 三开关解耦（总开关关 / 空池 / 关界面伪装 / 延迟补推）');
{
  // 1) 总开关关闭：所有接管与 UI 伪装均不生效
  const offEnv = makeEnv({ hidePlayinfo: false, canBorrow: false, patchVip: false, patchUi: true });
  const offPlayer = {
    cfg: null,
    reloaded: 0,
    updateRequestConfig(n) {
      this.cfg = n;
    },
    on() {},
    reload() {
      this.reloaded++;
    }
  };
  offEnv.vmGlobal.nano = { createPlayer: () => offPlayer };
  offEnv.vmGlobal.nano.createPlayer({ requestConfig: { reqHttpPlayUrlInfo: () => {} } });
  offPlayer.updateRequestConfig({ reqHttpPlayUrlInfo: 'keep' });
  offEnv.win.__PLAYURL_HYDRATE_DATA__ = { result: { video_info: { is_preview: 1 } } };
  const offNav = await (await offEnv.win.fetch('https://api.bilibili.com/x/web-interface/nav')).json();
  check('总开关关闭时不打 player 接管标记', !offPlayer.__biliVipPlayerHooked);
  check(
    '总开关关闭时不清空 updateRequestConfig',
    offPlayer.cfg && offPlayer.cfg.reqHttpPlayUrlInfo === 'keep'
  );
  check(
    '总开关关闭时不改写 hydrate 试看标志',
    offEnv.win.__PLAYURL_HYDRATE_DATA__.result.video_info.is_preview === 1
  );
  check('总开关关闭时不伪造 nav vipStatus', offNav.data.vipStatus === 0);
  offEnv.win.__teardown();

  // 2) 开启但账号池为空（hidePlayinfo=true, canBorrow=false, patchVip=false）：
  //    挡 SSR / 净化 updateRequestConfig，但不触发 hookPlayer，也不伪造 VIP 或删收银台
  const emptyEnv = makeEnv({ hidePlayinfo: true, canBorrow: false, patchVip: false, patchUi: true });
  let dialogRemoved = false;
  emptyEnv.vmGlobal.document = {
    documentElement: {},
    querySelectorAll: () => [],
    getElementById: (id) =>
      id === 'BilibiliVipDialog'
        ? {
            remove() {
              dialogRemoved = true;
            }
          }
        : null
  };
  emptyEnv.vmGlobal.MutationObserver = class {
    observe() {}
    disconnect() {}
  };
  const emptyPlayer = {
    cfg: null,
    reloaded: 0,
    updateRequestConfig(n) {
      this.cfg = n;
    },
    on() {},
    reload() {
      this.reloaded++;
    }
  };
  emptyEnv.vmGlobal.nano = { createPlayer: () => emptyPlayer };
  emptyEnv.vmGlobal.nano.createPlayer({ requestConfig: { reqHttpPlayUrlInfo: () => {} } });
  emptyPlayer.updateRequestConfig({ reqHttpPlayUrlInfo: 'strip-me', reqHttpPlayUrlInfoScope: [1] });
  emptyEnv.win.__PLAYURL_HYDRATE_DATA__ = { result: { video_info: { is_preview: 1 } } };
  const emptyNav = await (await emptyEnv.win.fetch('https://api.bilibili.com/x/web-interface/nav')).json();
  check(
    '空池时仍提前净化 updateRequestConfig',
    emptyPlayer.cfg && emptyPlayer.cfg.reqHttpPlayUrlInfo === undefined
  );
  check('空池时不触发 hookPlayer 接管', !emptyPlayer.__biliVipPlayerHooked);
  check(
    '空池时不伪造 hydrate 试看标志',
    emptyEnv.win.__PLAYURL_HYDRATE_DATA__.result.video_info.is_preview === 1
  );
  check('空池时不伪造 nav vipStatus', emptyNav.data.vipStatus === 0);
  check('空池时不误删 #BilibiliVipDialog', dialogRemoved === false);

  // 模拟 GM 存储延迟就绪：先等初始 welcome 完成，再补推 cfg，验证立刻接管此前创建的播放器并触发 reload
  await sleep(10);
  emptyEnv.win.__dispatch({
    type: 'cfg',
    token: TOKEN,
    cfg: { hidePlayinfo: true, canBorrow: true, patchVip: true, patchUi: true }
  });
  await sleep(80);
  check('延迟补推 canBorrow=true 后立刻接管先前创建的播放器', emptyPlayer.__biliVipPlayerHooked === true);
  check('延迟接管后触发 player.reload()', emptyPlayer.reloaded >= 1, emptyPlayer.reloaded);
  check('延迟补推 patchVip=true 后才清理 #BilibiliVipDialog', dialogRemoved === true);
  emptyEnv.win.__teardown();

  // 3) 开启借用且有账号，但关闭界面伪装（patchUi=false, canBorrow=true, patchVip=false）：
  //    播放器必须照常接管，但不能伪造 VIP UI 或删弹窗
  const noUiEnv = makeEnv({ hidePlayinfo: true, canBorrow: true, patchVip: false, patchUi: false });
  let noUiDialogRemoved = false;
  noUiEnv.vmGlobal.document = {
    documentElement: {},
    querySelectorAll: () => [],
    getElementById: (id) =>
      id === 'BilibiliVipDialog'
        ? {
            remove() {
              noUiDialogRemoved = true;
            }
          }
        : null
  };
  noUiEnv.vmGlobal.MutationObserver = class {
    observe() {}
    disconnect() {}
  };
  const noUiPlayer = {
    cfg: null,
    updateRequestConfig(n) {
      this.cfg = n;
    },
    on() {},
    reload() {}
  };
  noUiEnv.vmGlobal.nano = { createPlayer: () => noUiPlayer };
  noUiEnv.vmGlobal.nano.createPlayer({ requestConfig: {} });
  noUiPlayer.updateRequestConfig({ reqHttpPlayUrlInfo: 'strip-me' });
  noUiEnv.win.__PLAYURL_HYDRATE_DATA__ = { result: { video_info: { is_preview: 1 } } };
  check('关闭界面伪装时仍接管播放器', noUiPlayer.__biliVipPlayerHooked === true);
  check(
    '关闭界面伪装时仍净化 updateRequestConfig',
    noUiPlayer.cfg && noUiPlayer.cfg.reqHttpPlayUrlInfo === undefined
  );
  check(
    '关闭界面伪装时不改写 hydrate VIP 标志',
    noUiEnv.win.__PLAYURL_HYDRATE_DATA__.result.video_info.is_preview === 1
  );
  check('关闭界面伪装时不删除 #BilibiliVipDialog', noUiDialogRemoved === false);
  noUiEnv.win.__teardown();
}

console.log('[11] 软登出凭据保活拦截');
{
  const { win, state } = makeEnv({}, (msg) => {
    if (msg.type === 'logout') {
      return {
        status: 200,
        statusText: 'OK',
        headersRaw: 'content-type: application/json; charset=utf-8\r\n',
        body: JSON.stringify({
          code: 0,
          status: true,
          data: { redirectUrl: 'https://www.bilibili.com' },
          message: ''
        })
      };
    }
    return { passthrough: true };
  });

  // 1. XHR POST passport.bilibili.com/login/exit/v2
  const xhr = new win.XMLHttpRequest();
  let xhrRes = null;
  xhr.onload = () => {
    xhrRes = JSON.parse(xhr.responseText);
  };
  xhr.open('POST', '//passport.bilibili.com/login/exit/v2');
  xhr.setRequestHeader('content-type', 'application/x-www-form-urlencoded');
  xhr.send('biliCSRF=test_csrf_token');

  await new Promise((r) => setTimeout(r, 20));

  check('XHR 退出请求未向真实网络发送', !state.fetched.some((f) => f.url.includes('/login/exit/v2')));
  check(
    'XHR 退出请求被转交沙箱',
    state.sent.some((s) => s.type === 'logout' && s.url.includes('/login/exit/v2'))
  );
  check('XHR 收到伪造的成功响应 status: true', xhrRes && xhrRes.status === true && xhrRes.code === 0, xhrRes);

  // 2. Fetch POST passport.bilibili.com/login/exit/v2
  const fetchResp = await win.fetch('https://passport.bilibili.com/login/exit/v2', {
    method: 'POST',
    body: 'biliCSRF=test_csrf_token'
  });
  const fetchJson = await fetchResp.json();
  check(
    'Fetch 退出请求收到伪造的成功响应',
    fetchJson && fetchJson.status === true && fetchJson.code === 0,
    fetchJson
  );

  // 3. 非退出请求（如二维码生成）不被拦截
  const qrXhr = new win.XMLHttpRequest();
  qrXhr.open('GET', 'https://passport.bilibili.com/x/passport-login/web/qrcode/generate');
  qrXhr.send();
  check(
    '非退出请求未被拦截并正常放行',
    state.fetched.some((f) => f.url.includes('/qrcode/generate'))
  );

  win.__teardown();
}

console.log('\n[12] 播放器就地重载与直通态被动流采集');
{
  let reloadCalls = 0;
  let passiveMsg = null;
  const env = makeEnv({}, (msg) => {
    if (msg.type === 'passiveMedia') {
      passiveMsg = msg;
      return null;
    }
    return { passthrough: true };
  });
  const origPost = env.win.postMessage;
  env.win.postMessage = (data, target) => {
    if (data && data.type === 'passiveMedia') passiveMsg = data;
    return origPost(data, target);
  };
  env.win.player = {
    reload() {
      reloadCalls++;
    }
  };
  env.win.__dispatch({ type: 'reloadPlayer', token: TOKEN });
  check('reloadPlayer 触发 window.player.reload()', reloadCalls === 1, reloadCalls);

  const resp = await env.win.fetch('https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1PASS&cid=1');
  await resp.text();
  await sleep(20);
  check('直通态 fetch 被动上报 passiveMedia', !!passiveMsg && passiveMsg.url.includes('BV1PASS'), passiveMsg);
  env.win.__teardown();
}

console.log('\n[13] __INITIAL_STATE__ 赋值即同步补写 user VIP（消除 200ms 竞态且不误改 upData）');
{
  const env = makeEnv({ hidePlayinfo: true, canBorrow: true, patchVip: true });
  env.vmGlobal.__INITIAL_STATE__ = {
    videoData: { bvid: 'BV1SYNC', cid: 99 },
    user: { vipStatus: 0, vipType: 0, vip: { status: 0, type: 0 } },
    upData: { vipStatus: 0, vipType: 0 }
  };
  // 零延迟同步校验，不等 200ms 轮询
  check(
    '__INITIAL_STATE__.user.vipStatus 赋值瞬间即变为 1',
    env.vmGlobal.__INITIAL_STATE__.user.vipStatus === 1
  );
  check(
    '__INITIAL_STATE__.user.vip.type 赋值瞬间即变为 2',
    env.vmGlobal.__INITIAL_STATE__.user.vip.type === 2
  );
  check('UP 主的 upData.vipStatus 不受误伤', env.vmGlobal.__INITIAL_STATE__.upData.vipStatus === 0);
  env.win.__teardown();
}

console.log('\n[14] borrowScope 与首页隔离（仅番剧不挡普通视频 / 仅视频不接管 nano / 首页完全直通）');
{
  // 1) borrowScope='ogv' 在 /video/BV1xx 上不隐藏 __playinfo__、不伪造 nav
  const ogvOnly = makeEnv({ hidePlayinfo: true, canBorrow: true, patchVip: true, borrowScope: 'ogv' });
  check(
    '仅番剧模式下普通视频页保留 __playinfo__',
    ogvOnly.win.__playinfo__ && ogvOnly.win.__playinfo__.data.quality === 32
  );
  const ogvNav = await (await ogvOnly.win.fetch('https://api.bilibili.com/x/web-interface/nav')).json();
  check('仅番剧模式下普通视频页不伪造 nav VIP', ogvNav.data.vipStatus === 0);
  ogvOnly.win.__teardown();

  // 2) borrowScope='video' 在 /bangumi/play/ep123 上不接管 nanoPlayer
  const videoOnly = makeEnv({ hidePlayinfo: true, canBorrow: true, patchVip: true, borrowScope: 'video' });
  videoOnly.win.location.pathname = '/bangumi/play/ep123';
  const p = {
    cfg: null,
    updateRequestConfig(n) {
      this.cfg = n;
    },
    on() {},
    reload() {}
  };
  videoOnly.vmGlobal.nano = { createPlayer: () => p };
  videoOnly.vmGlobal.nano.createPlayer({ requestConfig: { reqHttpPlayUrlInfo: 'keep' } });
  p.updateRequestConfig({ reqHttpPlayUrlInfo: 'keep' });
  check('仅视频模式下番剧页不打 nano 接管标记', !p.__biliVipPlayerHooked);
  check('仅视频模式下番剧页不清空 updateRequestConfig', p.cfg && p.cfg.reqHttpPlayUrlInfo === 'keep');
  videoOnly.win.__teardown();

  // 3) 首页（www.bilibili.com/）完全直通
  const homeEnv = makeEnv({ hidePlayinfo: true, canBorrow: true, patchVip: true, borrowScope: 'all' });
  homeEnv.win.location.hostname = 'www.bilibili.com';
  homeEnv.win.location.pathname = '/';
  const homeResp = await homeEnv.win.fetch(
    'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1H&cid=1&qn=32'
  );
  await homeResp.text();
  check('首页不转发 playurl 到沙箱', homeEnv.state.sent.length === 0, homeEnv.state.sent.length);
  check('首页直接走原生 fetch', homeEnv.state.fetched.length === 1, homeEnv.state.fetched.length);
  homeEnv.win.__teardown();
}

console.log('\n[15] 普通视频页延迟就绪 canBorrow false→true 后触发一次 window.player.reload()');
{
  let reloadCalls = 0;
  const env = makeEnv({ hidePlayinfo: true, canBorrow: false, patchVip: false }, () => ({
    passthrough: true
  }));
  env.win.player = {
    reload() {
      reloadCalls++;
    }
  };
  // GM 存储未就绪期间首屏 playurl 走了 passthrough
  await env.win.fetch('https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1DELAY&cid=1');
  await sleep(15);
  check('canBorrow=false 期间不会误触 reload', reloadCalls === 0, reloadCalls);

  // 存储就绪，沙箱推送 canBorrow=true
  env.win.__dispatch({
    type: 'cfg',
    token: TOKEN,
    cfg: { hidePlayinfo: true, canBorrow: true, patchVip: true, borrowScope: 'all' }
  });
  await sleep(20);
  check('canBorrow 翻正后自动触发一次普通视频 player.reload()', reloadCalls === 1, reloadCalls);
  env.win.__teardown();
}

console.log('\n[16] emulate 剥离过期的 content-encoding/content-length 且 UTF-8 arraybuffer 不乱码');
{
  const env = makeEnv({}, () => ({
    passthrough: false,
    status: 200,
    statusText: 'OK',
    body: JSON.stringify({ code: 0, msg: '高清画质测试' }),
    headersRaw: 'content-type: application/json\r\ncontent-encoding: gzip\r\ncontent-length: 12\r\n'
  }));
  env.vmGlobal.TextEncoder = TextEncoder;

  const resp = await env.win.fetch('https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1ENC&cid=1');
  check('makeResponse 剥离过期 content-encoding', resp.headers.get('content-encoding') === null);
  check('makeResponse 剥离过期 content-length', resp.headers.get('content-length') === null);
  check('makeResponse 保留 content-type', resp.headers.get('content-type') === 'application/json');

  const xhr = new env.FakeXHR();
  xhr.responseType = 'arraybuffer';
  xhr.open('GET', 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1ENC&cid=1');
  xhr.send();
  await sleep(25);
  const decoded = new TextDecoder().decode(new Uint8Array(xhr.response));
  check('XHR arraybuffer 正确按 UTF-8 编码中文', JSON.parse(decoded).msg === '高清画质测试', decoded);
  check('emulateXhr 剥离过期 content-encoding 响应头', xhr.getResponseHeader('content-encoding') === null);
  env.win.__teardown();
}

console.log('\n[17] prefetch 多 P cid 解析、防 SPA 错片预热与 /bangumi/play/ss 支持');
{
  const prefetched = [];
  const env = makeEnv({ hidePlayinfo: true, canBorrow: true, prefetch: true });
  const origPost = env.win.postMessage;
  env.win.postMessage = (msg, target) => {
    if (msg && msg.type === 'prefetch') prefetched.push(msg.url);
    return origPost(msg, target);
  };

  // 1) 多 P 视频 ?p=2 应选中第 2 P 的 cid 且带 qn=127
  env.win.location.pathname = '/video/BV1MULTIP1234';
  env.win.location.search = '?p=2';
  env.vmGlobal.__INITIAL_STATE__ = {
    videoData: {
      bvid: 'BV1MULTIP1234',
      cid: 1001,
      pages: [
        { page: 1, cid: 1001 },
        { page: 2, cid: 1002 }
      ]
    }
  };
  check(
    '多 P 视频预热命中 P2 cid 且带 qn=127',
    prefetched.some((u) => u.includes('cid=1002') && u.includes('qn=127')),
    prefetched
  );

  // 2) SPA pushState 切到新 bvid 但 __INITIAL_STATE__ 还是旧视频时，不预热旧视频
  const countBefore = prefetched.length;
  env.win.location.pathname = '/video/BV1NEWVIDEO99';
  env.win.location.search = '';
  env.win.history.pushState({}, '', '/video/BV1NEWVIDEO99');
  check(
    '路径与 __INITIAL_STATE__.bvid 不一致时跳过预热防串片',
    prefetched.length === countBefore,
    prefetched
  );

  // 3) /bangumi/play/ss12345 从 __PLAYURL_HYDRATE_DATA__ 提取 ep_id 预热
  env.win.location.pathname = '/bangumi/play/ss12345';
  env.vmGlobal.__INITIAL_STATE__ = null;
  env.vmGlobal.__PLAYURL_HYDRATE_DATA__ = {
    result: { play_view_business_info: { episode_info: { ep_id: 778899, cid: 5566 } } }
  };
  env.win.history.pushState({}, '', '/bangumi/play/ss12345');
  check(
    '/bangumi/play/ss... 从 hydrate 提取 ep_id 预热 v2/playurl',
    prefetched.some((u) => u.includes('/pgc/player/web/v2/playurl') && u.includes('ep_id=778899')),
    prefetched
  );
  env.win.__teardown();
}

console.log('\n[18] 首页在开启 region 时同样直通 localTarget（nav 不改写）');
{
  const homeEnv = makeEnv({ hidePlayinfo: true, canBorrow: true, patchVip: true, region: 'hkmo' });
  homeEnv.win.location.hostname = 'www.bilibili.com';
  homeEnv.win.location.pathname = '/';
  const navResp = await (await homeEnv.win.fetch('https://api.bilibili.com/x/web-interface/nav')).json();
  check('首页开启 region 时仍原样返回 nav vipStatus=0', navResp.data.vipStatus === 0, navResp.data);
  homeEnv.win.__teardown();
}

console.log('\n[19] SPA pushState / replaceState 路由变化与 routeChange 精确触发');
{
  const routeEvents = [];
  const prefetches = [];
  const env = makeEnv({ hidePlayinfo: true, canBorrow: true, prefetch: true });
  const origPost = env.win.postMessage;
  env.win.postMessage = (msg, target) => {
    if (msg && msg.type === 'routeChange') routeEvents.push({ path: msg.path, search: msg.search || '' });
    if (msg && msg.type === 'prefetch') prefetches.push(msg.url);
    return origPost(msg, target);
  };
  env.win.location.pathname = '/video/BV1SECOND9999';
  env.win.location.search = '?p=1';
  env.win.history.pushState({}, '', '/video/BV1SECOND9999?p=1');
  check(
    'pushState 变更路径触发 routeChange 并带 path/search',
    routeEvents.length === 1 &&
      routeEvents[0].path === '/video/BV1SECOND9999' &&
      routeEvents[0].search === '?p=1',
    routeEvents
  );

  // 同 BV 下 replaceState 仅改进度/追踪参数，不触发 routeChange 或重复预热
  const rcBeforeTrack = routeEvents.length;
  const pfBeforeTrack = prefetches.length;
  env.win.location.search = '?p=1&t=30&vd_source=x';
  env.win.history.replaceState({}, '', '/video/BV1SECOND9999?p=1&t=30&vd_source=x');
  check(
    'replaceState 仅改进度/追踪参数不触发 routeChange 或预热',
    routeEvents.length === rcBeforeTrack && prefetches.length === pfBeforeTrack,
    { routeEvents, prefetches }
  );

  // 同 BV 下 replaceState 切换 ?p=1 -> ?p=2，触发 routeChange
  env.win.location.search = '?p=2';
  env.win.history.replaceState({}, '', '/video/BV1SECOND9999?p=2');
  check(
    'replaceState 切换 ?p=1 -> ?p=2 触发 routeChange',
    routeEvents.length === rcBeforeTrack + 1 && routeEvents[routeEvents.length - 1].search === '?p=2',
    routeEvents
  );
  env.win.__teardown();
}

console.log('\n[20] 直播 /blanc/ iframe 接管、ssr-hydrate 被动上报与 ssStopTimer 防早停');
{
  // (a) live.bilibili.com 宿主自动接管同源 /blanc/<id> iframe，忽略非 /blanc/ 与跨域 iframe
  const sent = [];
  const timeouts = new Set();
  const intervals = new Set();
  const frames = [];
  class FrameXHR {
    constructor() {
      this.readyState = 0;
      this.status = 0;
      this.responseType = '';
      this._headers = {};
      this._listeners = Object.create(null);
      this.events = [];
    }
    open(method, url) {
      this._method = method;
      this._url = url;
    }
    setRequestHeader(k, v) {
      this._headers[k] = v;
    }
    send() {
      this._nativeSent = true;
    }
    addEventListener(type, fn) {
      (this._listeners[type] || (this._listeners[type] = [])).push(fn);
    }
    dispatchEvent(ev) {
      this.events.push(ev.type);
      if (typeof this['on' + ev.type] === 'function') this['on' + ev.type](ev);
      for (const fn of this._listeners[ev.type] || []) fn(ev);
      return true;
    }
  }
  const makeFrameWin = (hostname, pathname) => {
    const fw = {
      location: { hostname, pathname, href: `https://${hostname}${pathname}`, origin: `https://${hostname}` },
      XMLHttpRequest: class extends FrameXHR {},
      Response: class MockResp {
        constructor(body, init) {
          this.body = body;
          this.status = (init && init.status) || 200;
          this.ok = this.status >= 200 && this.status < 300;
          this._fromIframeRealm = true;
        }
        text() {
          return Promise.resolve(this.body);
        }
        json() {
          return Promise.resolve(JSON.parse(this.body));
        }
      },
      Blob,
      Event: class MockEvent {
        constructor(type) {
          this.type = type;
          this._fromIframeRealm = true;
        }
      },
      fetch: () => Promise.resolve(new Response(JSON.stringify({ code: 0, from: 'native' })))
    };
    return fw;
  };
  const blancWin = makeFrameWin('live.bilibili.com', '/blanc/24158116');
  const otherPathWin = makeFrameWin('live.bilibili.com', '/widget/123');
  const crossOriginFrame = {
    addEventListener() {},
    get contentWindow() {
      return {
        get location() {
          throw new Error('SecurityError');
        }
      };
    }
  };
  frames.push(
    { addEventListener() {}, contentWindow: blancWin },
    { addEventListener() {}, contentWindow: otherPathWin },
    crossOriginFrame
  );

  const listeners = {};
  const liveWin = {
    location: {
      hostname: 'live.bilibili.com',
      pathname: '/24158116',
      href: 'https://live.bilibili.com/24158116',
      origin: 'https://live.bilibili.com'
    },
    document: {
      documentElement: null,
      getElementsByTagName: (tag) => (tag === 'iframe' ? frames : []),
      addEventListener() {},
      getElementById: () => null
    },
    history: { pushState() {} },
    console: { log() {}, warn() {}, error() {} },
    URL,
    URLSearchParams,
    Headers,
    FormData,
    Blob,
    ArrayBuffer,
    Uint8Array,
    Promise,
    JSON,
    Math,
    Date,
    Error,
    Event,
    Response,
    XMLHttpRequest: class extends FrameXHR {},
    fetch: () => Promise.resolve(new Response('{}')),
    setTimeout: (fn, ms) => {
      const h = setTimeout(fn, ms);
      timeouts.add(h);
      return h;
    },
    clearTimeout: (h) => {
      timeouts.delete(h);
      clearTimeout(h);
    },
    setInterval: (fn, ms) => {
      const h = setInterval(fn, ms);
      intervals.add(h);
      return h;
    },
    clearInterval: (h) => {
      intervals.delete(h);
      clearInterval(h);
    },
    addEventListener: (t, fn) => (listeners[t] || (listeners[t] = [])).push(fn),
    postMessage: (msg) => {
      if (!msg || msg.__ns !== '__BILI_VIP__') return;
      if (msg.type === 'req') {
        sent.push(msg);
        setTimeout(() => {
          for (const fn of listeners.message || []) {
            fn({
              data: {
                __ns: '__BILI_VIP__',
                type: 'resp',
                id: msg.id,
                token: TOKEN,
                passthrough: false,
                status: 200,
                statusText: 'OK',
                body: JSON.stringify({ code: 0, from: 'sandbox-live' }),
                headersRaw: 'content-type: application/json'
              },
              source: liveGlobal
            });
          }
        }, 0);
      }
    }
  };
  liveWin.window = liveWin;
  liveWin.self = liveWin;
  liveWin.globalThis = liveWin;
  const liveCfg = {
    ns: '__BILI_VIP__',
    token: TOKEN,
    hosts: ['api.bilibili.com', 'api.live.bilibili.com'],
    sandboxEntries: [
      {
        host: 'api.live.bilibili.com',
        path: '/xlive/web-room/v2/index/getRoomPlayInfo',
        method: 'GET'
      }
    ],
    localEntries: [],
    timeoutMs: 2000,
    hidePlayinfo: true,
    canBorrow: true,
    patchVip: true,
    patchUi: true,
    borrowScope: 'all',
    prefetch: false
  };
  vm.createContext(liveWin);
  vm.runInContext(HOOK.replace('__BILI_VIP_CFG__', JSON.stringify(liveCfg)), liveWin, {
    filename: 'hook-live.js'
  });
  const liveGlobal = vm.runInContext('globalThis', liveWin);

  check('同源 /blanc/ iframe 已打标接管', blancWin.__biliVipLiveHooked === true);
  check('非 /blanc/ 同源 iframe 不接管', !otherPathWin.__biliVipLiveHooked);

  const fResp = await blancWin.fetch(
    'https://api.live.bilibili.com/xlive/web-room/v2/index/getRoomPlayInfo?room_id=24158116&qn=10000'
  );
  const fJson = await fResp.json();
  check(
    '/blanc/ iframe fetch 转发至沙箱并返回 iframe realm Response',
    fJson.from === 'sandbox-live' && fResp._fromIframeRealm === true,
    fJson
  );

  const fXhr = new blancWin.XMLHttpRequest();
  fXhr.open('GET', '//api.live.bilibili.com/xlive/web-room/v2/index/getRoomPlayInfo?room_id=24158116');
  fXhr.send();
  await sleep(30);
  check(
    '/blanc/ iframe XHR 转发至沙箱并模拟响应',
    sent.length === 2 && fXhr.status === 200 && fXhr.responseText.includes('sandbox-live'),
    { sent: sent.length, status: fXhr.status }
  );
  timeouts.forEach(clearTimeout);
  intervals.forEach(clearInterval);

  // (b) 直通态下 __PLAYURL_HYDRATE_DATA__ 赋值触发 ssr-hydrate 被动上报
  let hydrateMsg = null;
  const hyEnv = makeEnv({ hidePlayinfo: false, canBorrow: false, patchVip: false });
  const origPostHy = hyEnv.win.postMessage;
  hyEnv.win.postMessage = (msg, target) => {
    if (msg && msg.type === 'passiveMedia' && msg.epId === 'ssr-hydrate') hydrateMsg = msg;
    return origPostHy(msg, target);
  };
  hyEnv.vmGlobal.__PLAYURL_HYDRATE_DATA__ = { result: { video_info: { quality: 80 } } };
  check(
    '直通态 __PLAYURL_HYDRATE_DATA__ 赋值上报 ssr-hydrate',
    !!hydrateMsg && hydrateMsg.body.result.video_info.quality === 80,
    hydrateMsg
  );
  hyEnv.win.__teardown();

  // (c) updateSsHooks 停用后再启用会清理旧 ssStopTimer（不抛错且定时器正常重置）
  const scheduled = [];
  const cleared = [];
  const ssEnv = makeEnv({ hidePlayinfo: true, canBorrow: true, patchVip: true });
  ssEnv.vmGlobal.setTimeout = (fn, ms) => {
    const id = setTimeout(fn, ms);
    if (ms === 30000) scheduled.push(id);
    return id;
  };
  ssEnv.vmGlobal.clearTimeout = (id) => {
    if (scheduled.includes(id)) cleared.push(id);
    clearTimeout(id);
  };
  ssEnv.win.__dispatch({ type: 'cfg', token: TOKEN, cfg: { patchVip: false, region: 'off' } });
  ssEnv.win.__dispatch({ type: 'cfg', token: TOKEN, cfg: { patchVip: true, region: 'off' } });
  ssEnv.win.__dispatch({ type: 'cfg', token: TOKEN, cfg: { patchVip: true, region: 'hkmo' } });
  check('updateSsHooks 重启会清理上一轮 30s 停表定时器', cleared.length >= 1, {
    scheduled: scheduled.length,
    cleared: cleared.length
  });
  scheduled.forEach(clearTimeout);
  ssEnv.win.__teardown();
}

console.log('\n[21] 首页匿名去茧房推荐 (feedMode=anon)');
{
  const fetchCalls = [];
  const xhrCalls = [];
  const listeners = [];
  const timeouts = new Set();
  const intervals = new Set();
  const w = {};
  w.window = w;
  w.globalThis = w;
  w.location = {
    href: 'https://www.bilibili.com/',
    origin: 'https://www.bilibili.com',
    hostname: 'www.bilibili.com',
    pathname: '/',
    search: ''
  };
  w.history = { pushState() {}, replaceState() {} };
  w.console = { info() {}, warn() {}, error() {}, debug() {} };
  w.URL = URL;
  w.URLSearchParams = URLSearchParams;
  w.Headers = Headers;
  w.Request = Request;
  w.Response = Response;
  w.Promise = Promise;
  w.Object = Object;
  w.JSON = JSON;
  w.Event = Event;
  w.setTimeout = (fn, ms) => {
    const id = setTimeout(() => {
      timeouts.delete(id);
      fn();
    }, ms);
    timeouts.add(id);
    return id;
  };
  w.clearTimeout = (id) => {
    timeouts.delete(id);
    clearTimeout(id);
  };
  w.setInterval = (fn, ms) => {
    const id = setInterval(fn, ms);
    intervals.add(id);
    return id;
  };
  w.clearInterval = (id) => {
    intervals.delete(id);
    clearInterval(id);
  };
  w.addEventListener = (t, fn) => {
    if (t === 'message') listeners.push(fn);
  };
  w.postMessage = () => {};
  w.XMLHttpRequest = class {
    constructor() {
      this.withCredentials = true;
    }
    open(m, u) {
      this._m = m;
      this._u = u;
    }
    setRequestHeader() {}
    send() {
      xhrCalls.push({ url: this._u, withCredentials: this.withCredentials });
    }
  };
  w.fetch = (input, init) => {
    fetchCalls.push({ input, init });
    return Promise.resolve(new Response('{"code":0}', { headers: { 'content-type': 'application/json' } }));
  };
  vm.createContext(w);
  vm.runInContext(
    HOOK.replace(
      '__BILI_VIP_CFG__',
      JSON.stringify({
        ns: '__BILI_VIP__',
        token: TOKEN,
        hosts: ['api.bilibili.com'],
        sandboxEntries: [],
        localEntries: [],
        timeoutMs: 2000,
        hidePlayinfo: true,
        canBorrow: true,
        patchVip: true,
        patchUi: true,
        borrowScope: 'all',
        prefetch: false,
        feedMode: 'anon'
      })
    ),
    w,
    { filename: 'hook-feed.js' }
  );

  await w.fetch('https://api.bilibili.com/x/web-interface/wbi/index/top/feed/rcmd?ps=10', {
    method: 'GET'
  });
  check(
    'feedMode=anon 时首页 fetch feed/rcmd 强制 credentials=omit',
    fetchCalls[0] && fetchCalls[0].init && fetchCalls[0].init.credentials === 'omit',
    fetchCalls[0]
  );

  await w.fetch('https://api.bilibili.com/x/web-interface/nav', { credentials: 'include' });
  check(
    'feedMode=anon 不剥离首页非推荐接口 Cookie',
    fetchCalls[1] && fetchCalls[1].init && fetchCalls[1].init.credentials === 'include',
    fetchCalls[1]
  );

  const fx = new w.XMLHttpRequest();
  fx.open('GET', 'https://api.bilibili.com/x/web-interface/wbi/index/top/feed/rcmd?ps=10');
  fx.send();
  check(
    'feedMode=anon 时首页 XHR feed/rcmd 置 withCredentials=false',
    xhrCalls[0] && xhrCalls[0].withCredentials === false,
    xhrCalls[0]
  );

  for (const fn of listeners) {
    fn({ data: { __ns: '__BILI_VIP__', type: 'cfg', token: TOKEN, cfg: { feedMode: 'off' } } });
  }
  await w.fetch('https://api.bilibili.com/x/web-interface/wbi/index/top/feed/rcmd?ps=10', {
    credentials: 'include'
  });
  check(
    'feedMode=off 后恢复原样透传 credentials',
    fetchCalls[2] && fetchCalls[2].init && fetchCalls[2].init.credentials === 'include',
    fetchCalls[2]
  );

  timeouts.forEach(clearTimeout);
  intervals.forEach(clearInterval);
}

allTeardowns.forEach((fn) => fn());

console.log('');
if (failed) {
  console.error(`\x1b[31m${failed} 项失败\x1b[0m`);
  process.exit(1);
}
console.log('\x1b[32m全部通过\x1b[0m');
