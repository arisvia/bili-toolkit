/**
 * 用真实凭证 + 真实服务端验证三项修复（跑真实 src 模块，不是 mock 响应）。
 *   node tools/verify-fixes.mjs
 *
 * 与 test/ 里的单元测试的区别：这里的 GM_xmlhttpRequest 真的打 api.bilibili.com，
 * 所以验证的是「我的改动在真实服务端行为下是否成立」。
 */
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { loadCredentials } from './credentials.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failed = 0;

function check(name, cond, extra) {
  if (cond) console.log(`  \x1b[32m✔\x1b[0m ${name}`);
  else {
    failed++;
    console.error(`  \x1b[31m✖\x1b[0m ${name}${extra !== undefined ? '  → ' + JSON.stringify(extra) : ''}`);
  }
}

const cred = loadCredentials();
const cookieB = String(cred.b || '')
  .replace(/[\r\n]+/g, '; ')
  .trim();
if (!cookieB) {
  console.error('缺少 credentials/B.txt');
  process.exit(2);
}

const H = {
  Referer: 'https://www.bilibili.com/',
  Origin: 'https://www.bilibili.com',
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
};

/** 真实网络：把 GM_xmlhttpRequest 映射到 fetch */
function makeContext(cookieForBorrow) {
  const storeMap = new Map();
  const netLog = [];
  const ctx = {
    console,
    URL,
    URLSearchParams,
    Promise,
    Math,
    JSON,
    Date,
    Error,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    navigator: { userAgent: 'verify' },
    location: { href: 'https://www.bilibili.com/bangumi/play/ep1231560' },
    document: { cookie: 'buvid3=verify-dev' },
    GM_getValue: (k, d) => (storeMap.has(k) ? storeMap.get(k) : d),
    GM_setValue: (k, v) => storeMap.set(k, v),
    GM_deleteValue: (k) => storeMap.delete(k),
    GM_xmlhttpRequest(opts) {
      const rec = { url: opts.url, method: opts.method, cookie: opts.cookie || '', data: opts.data };
      netLog.push(rec);
      const headers = { ...H, ...(opts.headers || {}) };
      // 浏览器当前 Cookie = 未登录态（不带任何 SESSDATA），模拟「当前号非会员」
      const cookie = opts.cookie ? opts.cookie : '';
      if (cookie) headers.Cookie = cookie;
      const init = { method: opts.method || 'GET', headers };
      if (opts.data) init.body = opts.data;
      fetch(opts.url, init)
        .then(async (r) => {
          const text = await r.text();
          opts.onload({
            status: r.status,
            statusText: r.statusText || 'OK',
            responseText: text,
            responseHeaders: 'content-type: application/json'
          });
        })
        .catch(() => opts.onerror && opts.onerror({ status: 0 }));
    }
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  ctx.window.postMessage = () => {};
  ctx.window.addEventListener = () => {};
  ctx.__store = storeMap;
  ctx.__netLog = netLog;
  ctx.__cookieB = cookieForBorrow;
  return ctx;
}

async function load(rel, ctx) {
  const res = await esbuild.build({
    entryPoints: [path.join(ROOT, rel)],
    bundle: true,
    format: 'cjs',
    platform: 'neutral',
    target: 'es2022',
    write: false,
    logLevel: 'silent'
  });
  vm.createContext(ctx);
  vm.runInContext(
    `globalThis.__api = (function(){ const module={exports:{}}; const exports=module.exports;\n${res.outputFiles[0].text}\n;return module.exports; })();`,
    ctx,
    { filename: rel.replace(/[\\/]/g, '_') + '.cjs' }
  );
  return ctx.__api;
}

const EP = process.env.VERIFY_EP || '1231560';
const EP_CID = process.env.VERIFY_CID || '';

/* ================================================================== *
 * 修复 3：番剧预热端点与播放器端点命中同一缓存
 * ================================================================== */
console.log('\n[1] 修复3：预热端点与播放器端点共享缓存（真实服务端）');
{
  const ctx = makeContext(cookieB);
  ctx.GM_setValue('b.accounts', {
    v: 1,
    activeId: 'vip-b',
    borrowId: '',
    accounts: [
      {
        id: 'vip-b',
        cookie: cookieB,
        mid: '42',
        uname: 'B',
        vipStatus: 1,
        vipType: 2,
        invalid: false,
        checkedAt: Date.now()
      }
    ]
  });
  const api = await load('src/core/proxy.js', ctx);

  const cid = EP_CID || '31681349833';
  // 预热：与 injected/prefetch.js 一致，必须带 drm_tech_type=2
  const prefetchUrl = `https://api.bilibili.com/pgc/player/web/v2/playurl?ep_id=${EP}&cid=${cid}&qn=0&fnver=0&fnval=4048&fourk=1&drm_tech_type=2`;
  // 播放器真实请求（实测抓到的形状，带 drm / session / season_id 等动态参数）
  const playerUrl =
    `https://api.bilibili.com/pgc/player/web/v2/playurl?qn=0&fnver=0&fnval=4048&fourk=1` +
    `&gaia_source=&from_client=BROWSER&is_main_page=true&need_fragment=true&season_id=28747` +
    `&isGaiaAvoided=false&client_attr=0&version_name=4.10.18&app_id=100&ep_id=${EP}` +
    `&cid=${cid}&session=b6086a9898d1db8ece7333f554015bde&voice_balance=1&drm_tech_type=2`;

  const epPrefetch = { id: 'pgc-playurl-v2', kind: 'video' };
  const kPre = api.cacheKey(epPrefetch, prefetchUrl, '');
  const kPlay = api.cacheKey(epPrefetch, playerUrl, '');
  check('预热与播放器请求生成相同缓存键', kPre === kPlay && !!kPre, { kPre, kPlay });

  // 先预热，再让播放器请求 —— 应当命中缓存、不再发第二次网络请求
  const before = ctx.__netLog.length;
  const rPre = await api.handleRequest({ url: prefetchUrl, method: 'GET', body: '', headers: {} });
  const afterPre = ctx.__netLog.length;
  const rPlay = await api.handleRequest({ url: playerUrl, method: 'GET', body: '', headers: {} });
  const afterPlay = ctx.__netLog.length;

  check('预热成功拿到代理响应', rPre.passthrough === false, rPre.passthrough);
  check('播放器请求命中缓存（未再发网络请求）', afterPlay === afterPre, { afterPre, afterPlay });
  check('播放器拿到的是缓存标记', rPlay.cached === true, rPlay.cached);

  const body = JSON.parse(rPlay.body || '{}');
  const d = body.data || body.result || {};
  const src = d.playurl || d.video_info || d;
  const dash = src.dash || {};
  const vids = (dash.video || []).map((v) => v.id);
  const auds = (dash.audio || []).map((a) => a.id);
  console.log(
    `      实际拿到：quality=${src.quality} max=${vids.length ? Math.max(...vids) : null} audio=${auds.join(',')}`
  );
  check('响应含真实码流', vids.length > 0, vids.length);
  check('音轨已按高码率降序（192K 首位）', auds[0] === 30280, auds);
  check('预热确实只发了一次 playurl', afterPre - before >= 1, { before, afterPre });
}

/* ================================================================== *
 * 修复 3b：UGC 缺 cid 绝不缓存（防多分P串流），番剧按 ep_id 成键
 * ================================================================== */
console.log('\n[2] 修复3b：UGC 缺 cid 时拒绝缓存（防多分P串流）');
{
  const ctx = makeContext(cookieB);
  ctx.GM_setValue('b.cookie', cookieB);
  const api = await load('src/core/proxy.js', ctx);
  const epUgc = { id: 'video-playurl', kind: 'video' };
  const k = api.cacheKey(epUgc, 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1xxx&qn=32', '');
  check('UGC 缺 cid 的请求不生成缓存键', k === null, k);
  const epPgc = { id: 'pgc-playurl-v2', kind: 'video' };
  const kPgc = api.cacheKey(
    epPgc,
    `https://api.bilibili.com/pgc/player/web/v2/playurl?qn=0&ep_id=${EP}&drm_tech_type=2`,
    ''
  );
  check('番剧有 ep_id 时即使缺 cid 也能成键', !!kPgc && kPgc.includes(`ep=${EP}`), kPgc);
}

/* ================================================================== *
 * 修复 2：自动重探对真实 nav 生效
 * ================================================================== */
console.log('\n[3] 修复2：自动重探（真实 nav）');
{
  const ctx = makeContext(cookieB);
  ctx.GM_setValue('b.accounts', {
    v: 1,
    activeId: 'vip-b',
    borrowId: '',
    accounts: [
      {
        id: 'vip-b',
        cookie: cookieB,
        mid: '42',
        uname: 'B',
        vipStatus: 0,
        vipType: 0,
        invalid: true, // 被人为标成失效
        checkedAt: 0
      }
    ]
  });
  const accApi = await load('src/core/accounts.js', ctx);
  const swApi = await load('src/core/switcher.js', ctx);
  swApi.resetAutoProbeForTest();

  check('自愈前：失效账号不是借用源', accApi.hasVip(accApi.byId('vip-b')) === false);

  const res = await swApi.autoReprobe();
  const after = accApi.byId('vip-b');
  console.log(`      重探结果：${JSON.stringify(res)}`);
  console.log(`      账号状态：invalid=${after.invalid} vipStatus=${after.vipStatus} uname=${after.uname}`);
  check('真实 nav 探测成功', res.failed === 0, res);
  check('失效标记被清除（自愈）', after.invalid === false, after.invalid);
  check('会员身份被识别回来', Number(after.vipStatus) === 1, after.vipStatus);
  check('账号 id 未变（不会被 addAccount 收编替换）', after.id === 'vip-b', after.id);
  check('池内条目数仍为 1', accApi.list().length === 1, accApi.list().length);
  check('重探后成为可用借用源', accApi.hasVip(after) === true);
}

/* ================================================================== *
 * 修复 4：-10403 经真实 nav 复核不误杀
 * ================================================================== */
console.log('\n[4] 修复4：-10403 经真实 nav 复核（不误杀正常大会员）');
{
  const ctx = makeContext(cookieB);
  ctx.GM_setValue('b.accounts', {
    v: 1,
    activeId: 'vip-b',
    borrowId: '',
    accounts: [
      {
        id: 'vip-b',
        cookie: cookieB,
        mid: '42',
        uname: 'B',
        vipStatus: 1,
        vipType: 2,
        invalid: false,
        checkedAt: Date.now()
      }
    ]
  });
  // 让 playurl 一定回 -10403，且文案不含任何内容限制关键词（旧实现会误杀）
  const origXhr = ctx.GM_xmlhttpRequest;
  ctx.GM_xmlhttpRequest = function (opts) {
    if (opts.url.includes('/playurl')) {
      ctx.__netLog.push({ url: opts.url, method: opts.method, cookie: opts.cookie || '' });
      setTimeout(
        () =>
          opts.onload({
            status: 200,
            statusText: 'OK',
            responseText: JSON.stringify({ code: -10403, message: '大会员专享' }),
            responseHeaders: 'content-type: application/json'
          }),
        0
      );
      return;
    }
    return origXhr.call(this, opts);
  };

  const api = await load('src/core/proxy.js', ctx);
  const r = await api.handleRequest({
    url: `https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1&cid=1&qn=32`,
    method: 'GET'
  });
  const saved = ctx.GM_getValue('b.accounts');
  const navHit = ctx.__netLog.some((n) => n.url.includes('/x/web-interface/nav'));
  check('-10403 回退 passthrough', r.passthrough === true, r.passthrough);
  check(
    '发起了真实 nav 复核',
    navHit,
    ctx.__netLog.map((n) => n.url.slice(0, 60))
  );
  check(
    '真实大会员账号未被误标失效',
    saved.accounts[0].invalid === false && saved.accounts[0].vipStatus === 1,
    saved.accounts[0]
  );
}

console.log('');
if (failed) {
  console.error(`\x1b[31m${failed} 项不符合预期\x1b[0m`);
  process.exit(1);
}
console.log('\x1b[32m三项修复在真实服务端下均符合预期\x1b[0m');
