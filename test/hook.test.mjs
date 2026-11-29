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

allTeardowns.forEach((fn) => fn());

console.log('');
if (failed) {
  console.error(`\x1b[31m${failed} 项失败\x1b[0m`);
  process.exit(1);
}
console.log('\x1b[32m全部通过\x1b[0m');
