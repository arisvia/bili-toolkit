/**
 * 代理流水线集成测试：用 mock 的 GM_* 环境跑真实的 src/core/proxy.js。
 *   node test/proxy.test.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failed = 0;

function check(name, cond, extra) {
  if (cond) console.log(`  \x1b[32m✔\x1b[0m ${name}`);
  else {
    failed++;
    console.error(`  \x1b[31m✖\x1b[0m ${name}${extra !== undefined ? '  → ' + JSON.stringify(extra) : ''}`);
  }
}

/* ---------------- 搭建 mock 沙箱 ---------------- */

const B_COOKIE = 'SESSDATA=b-secret; DedeUserID=999; bili_jct=b-csrf; buvid3=b-dev3';
const calls = [];
const replies = new Map(); // urlPrefix -> handler

function makeContext() {
  const storeMap = new Map();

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
    crypto: { getRandomValues: (a) => a },
    navigator: { userAgent: 'test' },
    location: { href: 'https://www.bilibili.com/video/BV1test' },
    confirm: () => true,
    document: { cookie: 'buvid3=a-dev3; DedeUserID=111; bili_jct=a-csrf' },

    GM_getValue: (k, d) => (storeMap.has(k) ? storeMap.get(k) : d),
    GM_setValue: (k, v) => storeMap.set(k, v),
    GM_deleteValue: (k) => storeMap.delete(k),

    GM_xmlhttpRequest(opts) {
      const record = {
        url: opts.url,
        method: opts.method,
        cookie: opts.cookie,
        anonymous: opts.anonymous,
        headers: opts.headers,
        data: opts.data
      };
      calls.push(record);
      const key = Array.from(replies.keys()).find((p) => opts.url.startsWith(p));
      const handler = key !== undefined ? replies.get(key) : null;
      const respond = () => {
        if (!handler) {
          if (opts.onerror) opts.onerror({ status: 0 });
          return;
        }
        const r = handler(record);
        if (r.networkError) {
          if (opts.onerror) opts.onerror({ status: 0 });
        } else {
          opts.onload({
            status: r.status ?? 200,
            statusText: 'OK',
            responseText: r.text ?? '',
            responseHeaders: r.headers ?? 'content-type: application/json'
          });
        }
      };
      setTimeout(respond, 0);
    }
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  ctx.window.postMessage = () => {};
  ctx.window.addEventListener = () => {};
  return ctx;
}

async function loadPlainModule(ctx, rel) {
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
    `const module={exports:{}};const exports=module.exports;\n${res.outputFiles[0].text}\n;globalThis.__m=module.exports;`,
    ctx,
    { filename: rel.replace(/\//g, '_') }
  );
  return ctx.__m;
}

async function loadProxyModule(ctx) {
  const res = await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/core/proxy.js')],
    bundle: true,
    format: 'cjs',
    platform: 'neutral',
    target: 'es2022',
    write: false,
    logLevel: 'silent'
  });
  const code = res.outputFiles[0].text;
  vm.createContext(ctx);
  vm.runInContext(
    `const module = {exports:{}}; const exports = module.exports;\n${code}\n;globalThis.__api = module.exports;`,
    ctx,
    { filename: 'proxy.bundle.js' }
  );
  return ctx.__api;
}

/* ---------------- 用例 ---------------- */

console.log('\n[1] 未配置 Cookie 时必须放行');
{
  const ctx = makeContext();
  const api = await loadProxyModule(ctx);
  const r = await api.handleRequest({
    url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1&cid=1',
    method: 'GET'
  });
  check('返回 passthrough', r.passthrough === true, r);
  check('没有发出任何请求', calls.length === 0, calls.length);
}

console.log('\n[2] 普通视频：抬高画质 + 重签 wbi');
{
  calls.length = 0;
  replies.clear();
  const ctx = makeContext();
  ctx.GM_setValue('b.cookie', B_COOKIE);

  let seenPlayurl = null;
  replies.set('https://api.bilibili.com/x/web-interface/wbi/img', () => ({
    text: JSON.stringify({
      code: 0,
      data: {
        img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
        sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png'
      }
    })
  }));
  replies.set('https://api.bilibili.com/x/player/wbi/playurl', (rec) => {
    seenPlayurl = rec;
    return {
      text: JSON.stringify({
        code: 0,
        data: {
          quality: 120,
          accept_quality: [120, 116, 80],
          timelength: 1000,
          dash: { video: [{ id: 120 }], audio: [{ id: 30280 }] },
          support_formats: [{ quality: 120 }, { quality: 116 }]
        }
      })
    };
  });

  const api = await loadProxyModule(ctx);
  const r = await api.handleRequest({
    url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1xx&cid=42&qn=32&fnval=16&fourk=0',
    method: 'GET'
  });

  check('返回 B 的响应而非放行', r.passthrough === false, r.passthrough);
  check('拿到大会员画质 120', JSON.parse(r.body).data.quality === 120);
  const u = new URL(seenPlayurl.url);
  check('qn 被抬到 127', u.searchParams.get('qn') === '127', u.searchParams.get('qn'));
  check('fnval 被抬到 4048', u.searchParams.get('fnval') === '4048', u.searchParams.get('fnval'));
  check('fourk 置 1', u.searchParams.get('fourk') === '1');
  check('try_look 已删除', !u.searchParams.has('try_look'));
  check('重新生成了 w_rid', /^[0-9a-f]{32}$/.test(u.searchParams.get('w_rid')));
  check('生成了 wts', /^\d{10}$/.test(u.searchParams.get('wts')));
  check('保留了 bvid/cid', u.searchParams.get('bvid') === 'BV1xx' && u.searchParams.get('cid') === '42');
  check('携带 B 的 SESSDATA', String(seenPlayurl.cookie).includes('SESSDATA=b-secret'));
  check('排除了浏览器 Cookie', seenPlayurl.anonymous === true);
}

console.log('\n[3] wbi 密钥取不到时退回原始参数（宁可画质低也不能签名错）');
{
  calls.length = 0;
  replies.clear();
  const ctx = makeContext();
  ctx.GM_setValue('b.cookie', B_COOKIE);
  let seen = null;
  replies.set('https://api.bilibili.com/x/web-interface/wbi/img', () => ({
    text: JSON.stringify({ code: -404, message: 'nope' })
  }));
  replies.set('https://api.bilibili.com/x/player/wbi/playurl', (rec) => {
    seen = rec;
    return { text: JSON.stringify({ code: 0, data: { quality: 64 } }) };
  });
  const api = await loadProxyModule(ctx);
  const r = await api.handleRequest({
    url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1&cid=7&qn=32&fnval=16',
    method: 'GET'
  });
  const u = new URL(seen.url);
  check('仍然返回了可用响应', r.passthrough === false);
  check('退回页面原始 qn', u.searchParams.get('qn') === '32', u.searchParams.get('qn'));
  check('没有注入 w_rid', !u.searchParams.has('w_rid'));
}

console.log('\n[4] 番剧 OGV：csrf 换成 B 的，body 也同步');
{
  calls.length = 0;
  replies.clear();
  const ctx = makeContext();
  ctx.GM_setValue('b.cookie', B_COOKIE);
  let seen = null;
  replies.set('https://api.bilibili.com/ogv/player/playview', (rec) => {
    seen = rec;
    return {
      text: JSON.stringify({
        code: 0,
        data: { video_info: { quality: 120, durl: [{ url: 'http://cdn/x.mp4' }] } }
      })
    };
  });
  const api = await loadProxyModule(ctx);
  const r = await api.handleRequest({
    url: 'https://api.bilibili.com/ogv/player/playview?ep_id=7&cid=9&qn=32&csrf=a-csrf',
    method: 'POST',
    body: JSON.stringify({ ep_id: 7, cid: 9, csrf: 'a-csrf', business: 'play' })
  });
  const u = new URL(seen.url);
  check('query 里的 csrf 被换成 B 的', u.searchParams.get('csrf') === 'b-csrf', u.searchParams.get('csrf'));
  check('body 里的 csrf 也被换成 B 的', JSON.parse(seen.data).csrf === 'b-csrf', seen.data);
  check('body 其他字段保留', JSON.parse(seen.data).business === 'play');
  check('qn 被抬高', u.searchParams.get('qn') === '127');
  check('返回 OGV 响应', r.passthrough === false && JSON.parse(r.body).data.video_info.quality === 120);

  // form-urlencoded 形态：不能错拼成 cid=9csrf=b-csrf
  await api.handleRequest({
    url: 'https://api.bilibili.com/ogv/player/playview?ep_id=7&cid=9&qn=32',
    method: 'POST',
    body: 'ep_id=7&cid=9'
  });
  check('form-urlencoded body 正确用 & 拼接 csrf', seen.data.includes('cid=9&csrf=b-csrf'), seen.data);

  // 借用源没有 csrf 时：必须把页面自带的 A 的 csrf 删掉，
  // 否则就是「B 的 SESSDATA + A 的 csrf」，服务端 -111，且比不带更难查。
  const NO_CSRF = 'SESSDATA=b2-secret; DedeUserID=998';
  const ctx2 = makeContext();
  ctx2.GM_setValue('b.cookie', NO_CSRF);
  let seen2 = null;
  replies.set('https://api.bilibili.com/ogv/player/playview', (rec) => {
    seen2 = rec;
    return { text: JSON.stringify({ code: 0, data: { video_info: { quality: 120 } } }) };
  });
  const api2 = await loadProxyModule(ctx2);
  await api2.handleRequest({
    url: 'https://api.bilibili.com/ogv/player/playview?ep_id=7&cid=9&qn=32&csrf=a-csrf',
    method: 'POST',
    body: 'ep_id=7&cid=9&csrf=a-csrf'
  });
  check(
    '没有 B 的 csrf 时 query 里的 A 的 csrf 被删掉',
    !new URL(seen2.url).searchParams.has('csrf'),
    seen2.url
  );
  check('没有 B 的 csrf 时 body 里的 A 的 csrf 被删掉', !/csrf=a-csrf/.test(seen2.data), seen2.data);
  check('body 其余字段保留', seen2.data.includes('ep_id=7') && seen2.data.includes('cid=9'), seen2.data);
}

console.log('\n[4b] 番剧 OGV：新版 GET playview 也走代理');
{
  calls.length = 0;
  replies.clear();
  const ctx = makeContext();
  ctx.GM_setValue('b.cookie', B_COOKIE);
  let seen = null;
  replies.set('https://api.bilibili.com/ogv/player/playview', (rec) => {
    seen = rec;
    return {
      text: JSON.stringify({
        code: 0,
        data: { play_video_type: 'whole', video_info: { quality: 127, dash: { video: [], audio: [] } } }
      })
    };
  });
  const api = await loadProxyModule(ctx);
  const r = await api.handleRequest({
    url: 'https://api.bilibili.com/ogv/player/playview?biz_type=ogv&scene=normal&ep_id=7&cid=9&qn=0&fnval=4048&fnver=0&is_qn_trial=1',
    method: 'GET'
  });
  const u = new URL(seen.url);
  check('GET playview 被端点表接住并用 B 的 Cookie 发出', seen && seen.cookie.includes('SESSDATA=b-secret'));
  check('qn 从 0 抬到 127', u.searchParams.get('qn') === '127', u.searchParams.get('qn'));
  check('fnval 保持 4048', u.searchParams.get('fnval') === '4048', u.searchParams.get('fnval'));
  check('补上 fourk=1', u.searchParams.get('fourk') === '1', u.searchParams.get('fourk'));
  check('is_qn_trial 被删除', !u.searchParams.has('is_qn_trial'));
  check(
    'biz_type/scene 保留',
    u.searchParams.get('biz_type') === 'ogv' && u.searchParams.get('scene') === 'normal'
  );
  check('返回 OGV 响应', r.passthrough === false && JSON.parse(r.body).data.video_info.quality === 127);
}

console.log('\n[5] 业务错误 → 回退，不把错误页喂给播放器');
{
  calls.length = 0;
  replies.clear();
  const ctx = makeContext();
  ctx.GM_setValue('b.cookie', B_COOKIE);
  replies.set('https://api.bilibili.com/x/player/wbi/playurl', () => ({
    text: JSON.stringify({ code: -10403, message: '大会员专享' })
  }));
  const api = await loadProxyModule(ctx);
  const r = await api.handleRequest({
    url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1&cid=1&qn=32',
    method: 'GET'
  });
  check('回退为 passthrough', r.passthrough === true, r);
}

console.log('\n[6] -403 签名被拒 → 退回原始参数再试一次');
{
  calls.length = 0;
  replies.clear();
  const ctx = makeContext();
  ctx.GM_setValue('b.cookie', B_COOKIE);
  let n = 0;
  replies.set('https://api.bilibili.com/x/web-interface/wbi/img', () => ({
    text: JSON.stringify({
      code: 0,
      data: {
        img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
        sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png'
      }
    })
  }));
  replies.set('https://api.bilibili.com/x/player/wbi/playurl', () => {
    n++;
    if (n === 1) return { text: JSON.stringify({ code: -403, message: '签名错误' }) };
    return { text: JSON.stringify({ code: 0, data: { quality: 64 } }) };
  });
  const api = await loadProxyModule(ctx);
  const r = await api.handleRequest({
    url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1&cid=1&qn=32',
    method: 'GET'
  });
  const playurlCalls = calls.filter((c) => c.url.includes('/playurl'));
  check('确实重试了一次', playurlCalls.length === 2, playurlCalls.length);
  check('重试用的是未抬高参数的原始 URL', new URL(playurlCalls[1].url).searchParams.get('qn') === '32');
  check('第二次成功返回', r.passthrough === false && JSON.parse(r.body).data.quality === 64);
}

console.log('\n[6b] POST 端点的参数重试必须维持 B 的 csrf（避免 A 的 csrf 配 B 的 SESSDATA）');
{
  // 重试仍携带 B 的 Cookie，必须退回原始画质参数的同时保留 B 的 csrf，
  // 不能退回页面里 A 的 csrf —— 否则会变成 A 的 csrf + B 的 SESSDATA，服务端必然再拒一次。
  calls.length = 0;
  replies.clear();
  const ctx = makeContext();
  ctx.GM_setValue('b.cookie', B_COOKIE);
  const seen = [];
  replies.set('https://api.bilibili.com/ogv/player/playview', (rec) => {
    seen.push(JSON.parse(rec.data).csrf);
    if (seen.length === 1) return { text: JSON.stringify({ code: -403, message: '签名错误' }) };
    return { text: JSON.stringify({ code: 0, data: { video_info: { quality: 120 } } }) };
  });
  const api = await loadProxyModule(ctx);
  const r = await api.handleRequest({
    url: 'https://api.bilibili.com/ogv/player/playview?ep_id=7&cid=9&qn=32&csrf=a-csrf',
    method: 'POST',
    body: JSON.stringify({ ep_id: 7, cid: 9, csrf: 'a-csrf', business: 'play' })
  });
  check('第一次用 B 的 csrf', seen[0] === 'b-csrf', seen[0]);
  check('重试仍维持 B 的 csrf（不发 A 配 B 的混合）', seen[1] === 'b-csrf', seen[1]);
  check('最终成功', r.passthrough === false && JSON.parse(r.body).data.video_info.quality === 120);
}

console.log('\n[6c] 切号后清缓存，不能把在途的旧账号响应写回去');
{
  // 曾经的 bug：cacheSet 在 coalesce 之外、await 之后执行。
  // 用户切换借用源 → resetCache() 清掉已缓存内容，但在途请求用的是旧账号 Cookie；
  // 它回来时照原样写回，旧账号的播放地址就继续供最多一个 TTL（120 秒）。
  calls.length = 0;
  replies.clear();
  const ctx = makeContext();
  ctx.GM_setValue('b.cookie', B_COOKIE);
  replies.set('https://api.bilibili.com/x/player/wbi/playurl', () => ({
    text: JSON.stringify({ code: 0, data: { quality: 120 } })
  }));
  const api = await loadProxyModule(ctx);
  const first = api.handleRequest({
    url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1&cid=11&qn=32',
    method: 'GET'
  });
  api.resetCache();
  await first;
  check('清缓存后不再接受旧在途结果', api.cacheStats().size === 0, api.cacheStats());
  const before = calls.length;
  await api.handleRequest({
    url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1&cid=11&qn=32',
    method: 'GET'
  });
  check('同 key 会重新联网而不是命中旧缓存', calls.length > before, { before, after: calls.length });
  check('在途表最终清空', api.cacheStats().inflight === 0, api.cacheStats().inflight);
}

console.log('\n[6d] coalesce 与 cacheClear 的交互（缓存模块级，不走网络时序）');
{
  const { coalesce, cacheClear, cacheGeneration, cacheInfo } = await loadPlainModule(
    makeContext(),
    'src/core/cache.js'
  );
  let resolve = null;
  const factory = () =>
    new Promise((r) => {
      resolve = r;
    });
  // resolve 会被第二次调用覆盖，所以分别存
  const resolvers = [];
  const f = () => new Promise((r) => resolvers.push(r));

  // A 在途
  const pa = coalesce('K', f);
  const genA = cacheGeneration();
  // coalesce 内部是 Promise.resolve().then(factory)，factory 异步才跑，
  // 先让出一个 microtask 让 A 真正挂起来
  await Promise.resolve();
  await Promise.resolve();
  // 清缓存（模拟切号）——此刻 A 仍挂起
  cacheClear();
  check('代际号递增', cacheGeneration() === genA + 1, cacheGeneration());
  // 清之后同 key 再来一个：必须注册新的在途，而且不与 A 共用
  const pb = coalesce('K', f);
  check('新请求不落到旧在途上', pb !== pa);
  // A 现在才回来：它的 finally 不能把 B 的在途记录删掉
  resolvers[0]('a-result');
  await pa;
  check('A 回来后 B 的在途仍登记着', cacheInfo().inflight === 1, cacheInfo().inflight);
  // B 也回来
  resolvers[1]('b-result');
  const rb = await pb;
  check('B 仍拿到自己的结果', rb === 'b-result', rb);
  check('在途表最终清空', cacheInfo().inflight === 0, cacheInfo().inflight);

  // 同代际下的正常去重不能被这次修复破坏
  cacheClear();
  let ran = 0;
  const f2 = () => {
    ran++;
    return Promise.resolve('shared');
  };
  const [x, y] = await Promise.all([coalesce('S', f2), coalesce('S', f2)]);
  check('未清缓存时仍然合并', ran === 1 && x === 'shared' && y === 'shared', { ran });
}

console.log('\n[7] 缓存：同一个 cid 连发 3 次只打一次网络');
{
  calls.length = 0;
  replies.clear();
  const ctx = makeContext();
  ctx.GM_setValue('b.cookie', B_COOKIE);
  replies.set('https://api.bilibili.com/x/player/wbi/playurl', () => ({
    text: JSON.stringify({ code: 0, data: { quality: 120 } })
  }));
  const api = await loadProxyModule(ctx);
  const msg = { url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1&cid=5&qn=32', method: 'GET' };
  const rs = await Promise.all([api.handleRequest(msg), api.handleRequest(msg), api.handleRequest(msg)]);
  await api.handleRequest(msg);
  check('三次并发只发一次请求', calls.filter((c) => c.url.includes('/playurl')).length === 1, calls.length);
  check(
    '三次都拿到成功响应',
    rs.every((r) => r.passthrough === false)
  );
}

console.log('\n[8] 发送方式失败时自动换下一种');
{
  calls.length = 0;
  replies.clear();
  const ctx = makeContext();
  ctx.GM_setValue('b.cookie', B_COOKIE);
  let attempts = 0;
  ctx.GM_xmlhttpRequest = (opts) => {
    if (opts.url.includes('playurl')) {
      attempts++;
      calls.push({ url: opts.url, strategy: opts.useOption });
      if (attempts === 1) {
        setTimeout(() => opts.onerror({ status: 0 }), 0);
        return;
      }
      setTimeout(
        () =>
          opts.onload({
            status: 200,
            statusText: 'OK',
            responseText: JSON.stringify({ code: 0, data: { quality: 120 } }),
            responseHeaders: ''
          }),
        0
      );
      return;
    }
    setTimeout(
      () =>
        opts.onload({
          status: 200,
          statusText: 'OK',
          responseText: JSON.stringify({
            code: 0,
            data: {
              img_url: 'https://x/7cd084941338484aae1ad9425b84077c.png',
              sub_url: 'https://x/4932caff0ff746eab6f01bf08b70ac45.png'
            }
          }),
          responseHeaders: ''
        }),
      0
    );
  };
  const api = await loadProxyModule(ctx);
  const r = await api.handleRequest({
    url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1&cid=2&qn=32',
    method: 'GET'
  });
  check('换方式后成功', r.passthrough === false, r);
  check('确实尝试了不止一种方式', attempts >= 2, attempts);
}

console.log('\n[9] 会员字段补丁会作用在代理响应上');
{
  calls.length = 0;
  replies.clear();
  const ctx = makeContext();
  ctx.GM_setValue('b.cookie', B_COOKIE);
  ctx.GM_setValue('b.patchUi', true);
  replies.set('https://api.bilibili.com/x/player/wbi/playurl', () => ({
    text: JSON.stringify({ code: 0, data: { quality: 120, vip: { status: 0, type: 0 }, vipStatus: 0 } })
  }));
  const api = await loadProxyModule(ctx);
  const r = await api.handleRequest({
    url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1&cid=3&qn=32',
    method: 'GET'
  });
  const d = JSON.parse(r.body).data;
  check('vip.status -> 1', d.vip.status === 1);
  check('vipStatus -> 1', d.vipStatus === 1);
}
console.log('\n[10] summarize 提取流信息：支持 UGC(data) 与 PGC(result) 及 durl 回落');
{
  const { summarize } = await import('../src/core/proxy.js');
  // UGC 格式
  const ugc = summarize(
    JSON.stringify({
      code: 0,
      data: {
        quality: 80,
        dash: { video: [{ id: 80, codecid: 7, bandwidth: 2000000, width: 1920, height: 1080 }] },
        support_formats: [{ quality: 80 }, { quality: 64 }]
      }
    })
  );
  check('UGC quality 提取', ugc.quality === 80, ugc.quality);
  check('UGC videoStreams 提取', ugc.videoStreams.length === 1 && ugc.videoStreams[0].width === 1920);
  check('UGC formats 提取', ugc.formats.includes(80) && ugc.formats.includes(64));

  // PGC / OGV 番剧格式（字段在 result.video_info）
  const pgc = summarize(
    JSON.stringify({
      code: 0,
      result: {
        video_info: {
          quality: 120,
          dash: { video: [{ id: 120, codecid: 13, bandwidth: 4500000, width: 3840, height: 2160 }] },
          support_formats: [{ quality: 120 }, { quality: 80 }]
        }
      }
    })
  );
  check('PGC result.video_info quality 提取', pgc.quality === 120, pgc.quality);
  check('PGC videoStreams 提取', pgc.videoStreams[0].width === 3840);
  check('PGC formats 提取', pgc.formats.includes(120));

  // durl 回落提取（无 dash 时提取码率与 codec）
  const durlRes = summarize(
    JSON.stringify({
      code: 0,
      result: {
        video_info: {
          quality: 32,
          video_codecid: 7,
          durl: [{ size: 50000000, length: 300000 }]
        }
      }
    })
  );
  check('durl quality 提取', durlRes.quality === 32);
  check('durl codec 提取', durlRes.codec === 7);
  check('durl kbps 计算', durlRes.kbps > 1000, durlRes.kbps);
}

console.log('\n[11] -10403 地区/版权限制不误杀正常大会员账号');
{
  calls.length = 0;
  replies.clear();
  const ctx = makeContext();
  ctx.GM_setValue('b.accounts', {
    v: 1,
    activeId: 'vip-1',
    borrowId: '',
    accounts: [
      {
        id: 'vip-1',
        cookie: B_COOKIE,
        mid: '999',
        uname: 'VIP1',
        vipStatus: 1,
        vipType: 2,
        invalid: false,
        checkedAt: Date.now()
      }
    ]
  });
  replies.set('https://api.bilibili.com/ogv/player/playview', () => ({
    text: JSON.stringify({ code: -10403, message: '非常抱歉，根据版权方要求您所在的地区无法观看本片' })
  }));
  const api = await loadProxyModule(ctx);
  const r = await api.handleRequest({
    url: 'https://api.bilibili.com/ogv/player/playview?ep_id=100&cid=200',
    method: 'GET'
  });
  const savedPool = ctx.GM_getValue('b.accounts');
  check('地区限制回退 passthrough', r.passthrough === true);
  check(
    '正常大会员账号未被误标 invalid',
    savedPool.accounts[0].invalid === false && savedPool.accounts[0].vipStatus === 1,
    savedPool.accounts[0]
  );
}

console.log('\n[12] 多大会员账号池自动故障切换重试');
{
  calls.length = 0;
  replies.clear();
  const ctx = makeContext();
  const B2_COOKIE = 'SESSDATA=b2-backup-vip; bili_jct=b2-csrf; DedeUserID=888';
  ctx.GM_setValue('b.accounts', {
    v: 1,
    activeId: 'plain-a',
    borrowId: '',
    accounts: [
      {
        id: 'plain-a',
        cookie: 'SESSDATA=a-plain; bili_jct=a-csrf; DedeUserID=111',
        mid: '111',
        uname: 'A',
        vipStatus: 0,
        vipType: 0,
        invalid: false,
        checkedAt: Date.now()
      },
      {
        id: 'vip-1',
        cookie: B_COOKIE,
        mid: '999',
        uname: 'VIP1',
        vipStatus: 1,
        vipType: 2,
        invalid: false,
        checkedAt: Date.now()
      },
      {
        id: 'vip-2',
        cookie: B2_COOKIE,
        mid: '888',
        uname: 'VIP2',
        vipStatus: 1,
        vipType: 2,
        invalid: false,
        checkedAt: Date.now()
      }
    ]
  });
  replies.set('https://api.bilibili.com/ogv/player/playview', (rec) => {
    if (rec.cookie.includes('b-secret')) {
      return { text: JSON.stringify({ code: -101, message: '账号未登录' }) };
    }
    return {
      text: JSON.stringify({
        code: 0,
        data: { video_info: { quality: 120, dash: { video: [], audio: [] } } }
      })
    };
  });
  // -101 现在也要经 nav 复核（防误杀）：VIP1 的 nav 必须确认未登录，才允许标失效
  replies.set('https://api.bilibili.com/x/web-interface/nav', (rec) => {
    if (rec.cookie && rec.cookie.includes('b-secret')) {
      return { text: JSON.stringify({ code: -101, message: '账号未登录' }) };
    }
    return {
      text: JSON.stringify({
        code: 0,
        data: { mid: 888, uname: 'VIP2', vipStatus: 1, vipType: 2 }
      })
    };
  });
  const api = await loadProxyModule(ctx);
  const r = await api.handleRequest({
    url: 'https://api.bilibili.com/ogv/player/playview?ep_id=55&cid=66',
    method: 'GET'
  });
  const savedPool = ctx.GM_getValue('b.accounts');
  check(
    'VIP1 失效后自动切换至 VIP2 重试成功',
    r.passthrough === false && JSON.parse(r.body).data.video_info.quality === 120
  );
  check('VIP1 被标记 invalid', savedPool.accounts.find((a) => a.id === 'vip-1').invalid === true);
  check('VIP2 保持正常有效', savedPool.accounts.find((a) => a.id === 'vip-2').invalid === false);
}

console.log('\n[13] 归一化 cacheKey：prefetch 与带动态参数的真实请求命中同一缓存');
{
  calls.length = 0;
  replies.clear();
  const ctx = makeContext();
  ctx.GM_setValue('b.cookie', B_COOKIE);
  let netHits = 0;
  replies.set('https://api.bilibili.com/x/player/wbi/playurl', () => {
    netHits++;
    return { text: JSON.stringify({ code: 0, data: { quality: 120, dash: { video: [], audio: [] } } }) };
  });
  const api = await loadProxyModule(ctx);
  const r1 = await api.handleRequest({
    url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1PREFETCH&cid=777&fnver=0&fnval=4048&fourk=1',
    method: 'GET'
  });
  const r2 = await api.handleRequest({
    url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1PREFETCH&cid=777&qn=64&gaia_source=&session=abc123&w_rid=deadbeef&wts=1700000000',
    method: 'GET'
  });
  check('prefetch 预热成功', r1.passthrough === false);
  check('真实播放器请求命中 prefetch 缓存', r2.cached === true && netHits === 1, {
    cached: r2.cached,
    netHits
  });
}

console.log('\n[14] 借用范围（全部 / 仅番剧 / 仅视频）按端点过滤');
{
  calls.length = 0;
  replies.clear();
  const ctx = makeContext();
  ctx.GM_setValue('b.cookie', B_COOKIE);
  ctx.GM_setValue('b.borrowScope', 'ogv');
  replies.set('https://api.bilibili.com/ogv/player/playview', () => ({
    text: JSON.stringify({ code: 0, data: { video_info: { quality: 120 } } })
  }));
  const api = await loadProxyModule(ctx);
  const ugc = await api.handleRequest({
    url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1SCOPE&cid=1',
    method: 'GET'
  });
  const ogv = await api.handleRequest({
    url: 'https://api.bilibili.com/ogv/player/playview?ep_id=10&cid=20',
    method: 'GET'
  });
  check('仅番剧模式下普通视频自动 passthrough', ugc.passthrough === true, ugc);
  check('仅番剧模式下番剧正常走代理', ogv.passthrough === false, ogv);

  ctx.GM_setValue('b.borrowScope', 'video');
  replies.set('https://api.bilibili.com/x/player/wbi/playurl', () => ({
    text: JSON.stringify({ code: 0, data: { quality: 120 } })
  }));
  const ogv2 = await api.handleRequest({
    url: 'https://api.bilibili.com/ogv/player/playview?ep_id=11&cid=21',
    method: 'GET'
  });
  const ugc2 = await api.handleRequest({
    url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1SCOPE2&cid=2',
    method: 'GET'
  });
  check('仅视频模式下番剧自动 passthrough', ogv2.passthrough === true, ogv2);
  check('仅视频模式下普通视频正常走代理', ugc2.passthrough === false, ugc2);
}

console.log('\n[15] 音频避杜比、指定官源镜像（ali/cos/hw）与实时摘要 CDN/音轨提取');
{
  calls.length = 0;
  replies.clear();
  const ctx = makeContext();
  ctx.GM_setValue('b.cookie', B_COOKIE);
  ctx.GM_setValue('b.audioPref', 'nodolby');
  ctx.GM_setValue('b.cdnMode', 'cos');
  replies.set('https://api.bilibili.com/x/player/wbi/playurl', () => ({
    text: JSON.stringify({
      code: 0,
      data: {
        quality: 120,
        dash: {
          video: [
            {
              id: 120,
              codecid: 12,
              bandwidth: 12000000,
              baseUrl: 'https://xy123x.mcdn.bilivideo.cn:4480/pcdn.m4s',
              backupUrl: [
                'https://upos-sz-mirrorali.bilivideo.com/ali.m4s',
                'https://upos-sz-mirrorcos.bilivideo.com/cos.m4s'
              ]
            }
          ],
          audio: [
            { id: 30216, bandwidth: 64000, baseUrl: 'https://upos-sz-mirrorcos.bilivideo.com/a64.m4s' },
            { id: 30280, bandwidth: 192000, baseUrl: 'https://upos-sz-mirrorcos.bilivideo.com/a192.m4s' }
          ],
          dolby: {
            type: 1,
            audio: [
              { id: 30250, bandwidth: 320000, baseUrl: 'https://upos-sz-mirrorcos.bilivideo.com/dolby.m4s' }
            ]
          }
        }
      }
    })
  }));
  const api = await loadProxyModule(ctx);
  const r = await api.handleRequest({
    url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1CDN&cid=99',
    method: 'GET'
  });
  const body = JSON.parse(r.body);
  check(
    '指定腾讯镜像时 mirrorcos 排到首位',
    body.data.dash.video[0].baseUrl.includes('mirrorcos'),
    body.data.dash.video[0]
  );
  check('避杜比模式移除 dash.dolby', body.data.dash.dolby === undefined, body.data.dash.dolby);
  check('普通音轨仍按高码率排序（192K 首位）', body.data.dash.audio[0].id === 30280, body.data.dash.audio);
  check(
    'summarize 提取出短 CDN 节点名与音轨规格',
    r.summary.cdnHost === 'upos-mirrorcos' && r.summary.cdnScore <= 0 && r.summary.audioLabel === '192K',
    r.summary
  );
}

console.log('\n[16] 当前播放信息与播放器实时状态同步（避免与 B 站统计面板不一致）');
{
  const ctx = makeContext();
  const logMod = await loadPlainModule(ctx, 'src/core/log.js');

  check('inferCodecFromMime 识别 AV1', logMod.inferCodecFromMime('video/mp4; codecs="av01.0.08M.08"') === 13);
  check(
    'inferCodecFromMime 识别 HEVC',
    logMod.inferCodecFromMime('video/mp4; codecs="hev1.1.6.L120.90"') === 12
  );
  check('inferCodecFromMime 识别 AVC', logMod.inferCodecFromMime('video/mp4; codecs="avc1.640028"') === 7);
  check('inferCodecFromMime 未知返回 null', logMod.inferCodecFromMime('') === null);

  // 场景 A：playurl 含 4K(AVC 6.7M / HEVC 4.2M) 与 1080P(AV1 539k / AVC 1.5M)
  const summary = {
    quality: 120,
    audioStreams: 3,
    audioLabel: '192K',
    cdnHost: 'cn-hbyc-ct-01-01',
    cdnScore: 1,
    formats: [120, 116, 80, 64, 32, 16],
    videoStreams: [
      {
        id: 120,
        codec: 12,
        bandwidth: 4200000,
        width: 3840,
        height: 2160,
        cdnHost: 'upos-mirrorcos',
        cdnScore: 0
      },
      {
        id: 120,
        codec: 7,
        bandwidth: 6700000,
        width: 3840,
        height: 2160,
        cdnHost: 'cn-hbyc-ct-01-01',
        cdnScore: 1
      },
      {
        id: 80,
        codec: 13,
        bandwidth: 539000,
        width: 1920,
        height: 1080,
        cdnHost: 'cn-hbyc-ct-01-01',
        cdnScore: 1
      },
      {
        id: 80,
        codec: 7,
        bandwidth: 1500000,
        width: 1920,
        height: 1080,
        cdnHost: 'cn-hbyc-ct-01-01',
        cdnScore: 1
      }
    ]
  };
  logMod.setCurrentMedia('ugc_wbi', summary, false);
  check(
    'setCurrentMedia 按顺序取首条匹配流而非盲选最大码率 AVC',
    logMod.stats.current.quality === 120 &&
      logMod.stats.current.maxQuality === 120 &&
      logMod.stats.current.codec === 12 &&
      logMod.stats.current.kbps === 4200,
    logMod.stats.current
  );

  // 场景 B：播放器实际选了 1080P AV1 539 Kbps（对应 B 站调试信息）
  const live = logMod.resolveLiveMedia(logMod.stats.current, {
    quality: 80,
    width: 1920,
    height: 1080,
    codec: 13,
    kbps: 539,
    cdnHost: 'cn-hbyc-ct-01-01',
    cdnScore: 1
  });
  check(
    'resolveLiveMedia 与播放器实时统计对齐并保留可切 4K 提示',
    live.quality === 80 &&
      live.maxQuality === 120 &&
      live.width === 1920 &&
      live.height === 1080 &&
      live.codec === 13 &&
      live.kbps === 539 &&
      live.cdnHost === 'cn-hbyc-ct-01-01',
    live
  );

  // 场景 C：无 player API，仅 <video> 汇报 1920×1080 时兜底反推档位
  const fallback = logMod.resolveLiveMedia(logMod.stats.current, {
    quality: 0,
    width: 1920,
    height: 1080,
    codec: null,
    kbps: 0,
    cdnHost: '',
    cdnScore: null
  });
  check(
    '仅凭 <video> 分辨率兜底反推到 1080P 且保留 maxQuality=120',
    fallback.quality === 80 && fallback.maxQuality === 120 && fallback.codec === 13 && fallback.kbps === 539,
    fallback
  );

  // 场景 D：readPlayerSnapshot 读取 unsafeWindow.player + <video> + describeCurrent 输出
  ctx.unsafeWindow = {
    player: {
      getQuality: () => ({ nowQ: 80 }),
      getMediaInfo: () => ({
        mimeType: 'video/mp4; codecs="av01.0.08M.08"',
        videoDataRate: 539,
        videoHost: 'cn-hbyc-ct-01-01.bilivideo.com'
      })
    }
  };
  ctx.document.querySelector = () => ({ videoWidth: 1920, videoHeight: 1080 });
  const snap = logMod.readPlayerSnapshot();
  check(
    'readPlayerSnapshot 正确提取 player 与 video 状态',
    snap.quality === 80 &&
      snap.codec === 13 &&
      snap.kbps === 539 &&
      snap.width === 1920 &&
      snap.height === 1080 &&
      snap.cdnHost === 'cn-hbyc-ct-01-01',
    snap
  );
  const desc = logMod.describeCurrent();
  check(
    'describeCurrent 输出真实播放画质与可切 4K',
    desc.includes('1080P') && desc.includes('(可切4K)') && desc.includes('AV1') && desc.includes('539kbps'),
    desc
  );
}

console.log('\n[17] readPlayerSnapshot 读真实播放器字段（realQ 优先、videoWidth/videoHeight）');
{
  // 场景 A：实测 getQuality() 返回对象，真实档位在 realQ，nowQ 恒为 0。
  // nowQ 若为非 0 的中间态（切换途中），旧顺序会读错 —— 必须 realQ 优先。
  const ctx = makeContext();
  const logMod = await loadPlainModule(ctx, 'src/core/log.js');
  ctx.unsafeWindow = {
    player: {
      getQuality: () => ({
        oldA: null,
        nowA: 0,
        newA: 0,
        oldQ: null,
        nowQ: 80,
        newQ: 0,
        realQ: 112,
        oldRQ: null
      }),
      getMediaInfo: () => ({})
    }
  };
  ctx.document.querySelector = () => null;
  const snap = logMod.readPlayerSnapshot();
  check('nowQ 非 0 时仍优先取 realQ（真实档位）', snap.quality === 112, snap.quality);

  // 场景 B：nowQ 为 0（常态）时同样取 realQ
  ctx.unsafeWindow = {
    player: {
      getQuality: () => ({ nowQ: 0, realQ: 120, newQ: 0 }),
      getMediaInfo: () => ({})
    }
  };
  const snap2 = logMod.readPlayerSnapshot();
  check('nowQ 为 0 时取 realQ', snap2.quality === 120, snap2.quality);

  // 场景 C：getQuality() 返回数字（部分播放器实现）仍要兼容
  ctx.unsafeWindow = { player: { getQuality: () => 64, getMediaInfo: () => ({}) } };
  const snap3 = logMod.readPlayerSnapshot();
  check('getQuality() 返回数字时兼容', snap3.quality === 64, snap3.quality);

  // 场景 D：getMediaInfo() 的真实字段名是 videoWidth / videoHeight（实测），
  // 旧代码读 width / height 全部落空 → 面板只能显示清单里的标称带宽。
  ctx.unsafeWindow = {
    player: {
      getQuality: () => ({ nowQ: 0, realQ: 112 }),
      getMediaInfo: () => ({
        videoWidth: 1920,
        videoHeight: 1080,
        mimeType: 'video/mp4; codecs="avc1.640028"',
        videoDataRate: 6600,
        videoHost: 'upos-sz-estgcos.bilivideo.com'
      })
    }
  };
  ctx.document.querySelector = () => null;
  const snap4 = logMod.readPlayerSnapshot();
  check('从 videoWidth/videoHeight 读到分辨率', snap4.width === 1920 && snap4.height === 1080, {
    w: snap4.width,
    h: snap4.height
  });
  check('读到实测编码', snap4.codec === 7, snap4.codec);
  check('读到实测码率', snap4.kbps === 6600, snap4.kbps);
  check('读到实测节点', snap4.cdnHost === 'upos-sz-estgcos', snap4.cdnHost);

  // 场景 E：旧字段名 width/height 仍要兼容（不同播放器版本）
  ctx.unsafeWindow = {
    player: {
      getQuality: () => ({ realQ: 80 }),
      getMediaInfo: () => ({ width: 1280, height: 720, mimeType: 'video/mp4; codecs="hev1.1.6.L120.90"' })
    }
  };
  const snap5 = logMod.readPlayerSnapshot();
  check(
    '旧字段名 width/height 仍兼容',
    snap5.width === 1280 && snap5.height === 720 && snap5.codec === 12,
    snap5
  );

  // 场景 F：videoInfo 嵌套形状仍兼容
  ctx.unsafeWindow = {
    player: {
      getQuality: () => ({ realQ: 80 }),
      getMediaInfo: () => ({
        videoInfo: {
          width: 1920,
          height: 1080,
          mimeType: 'video/mp4; codecs="av01.0.08M.08"',
          host: 'cn-hbyc-ct-01-01.bilivideo.com'
        }
      })
    }
  };
  const snap6 = logMod.readPlayerSnapshot();
  check(
    'videoInfo 嵌套形状仍兼容',
    snap6.width === 1920 &&
      snap6.height === 1080 &&
      snap6.codec === 13 &&
      snap6.cdnHost === 'cn-hbyc-ct-01-01',
    snap6
  );

  // 场景 H：字段是**字符串 "0"** 时不能短路回退链。
  // `"0"` 在 JS 里是真值，`a || b || c` 会直接停在它上面 —— 实测复现：
  //   {realQ:'0', nowQ:116} → quality 0（应 116）
  //   {videoWidth:'0', width:1920} → 0×0（应 1920×1080）
  // 正是这些字段名修正想解决的那个症状，必须按「数值上非零」而不是「真值」取。
  ctx.unsafeWindow = {
    player: {
      getQuality: () => ({ realQ: '0', nowQ: 116, quality: 80 }),
      getMediaInfo: () => ({ videoWidth: 1920, videoHeight: 1080 })
    }
  };
  ctx.document.querySelector = () => null;
  const snapH1 = logMod.readPlayerSnapshot();
  check('realQ 为字符串 "0" 时继续回退到 nowQ', snapH1.quality === 116, snapH1.quality);

  ctx.unsafeWindow = {
    player: {
      getQuality: () => ({ realQ: 112 }),
      getMediaInfo: () => ({ videoWidth: '0', width: 1920, videoHeight: '0', height: 1080 })
    }
  };
  const snapH2 = logMod.readPlayerSnapshot();
  check('videoWidth 为字符串 "0" 时继续回退到 width', snapH2.width === 1920 && snapH2.height === 1080, {
    w: snapH2.width,
    h: snapH2.height
  });

  // 场景 I：字符串形式的真实值仍要正常读取（不能因为转数字而丢失）
  ctx.unsafeWindow = {
    player: {
      getQuality: () => ({ realQ: '112', nowQ: 0 }),
      getMediaInfo: () => ({ videoWidth: '1920', videoHeight: '1080' })
    }
  };
  const snapI = logMod.readPlayerSnapshot();
  check(
    '字符串形式的真实值正常读取',
    snapI.quality === 112 && snapI.width === 1920 && snapI.height === 1080,
    snapI
  );

  // 场景 J：全为 0 时保持 0（未知），不能编造
  ctx.unsafeWindow = {
    player: {
      getQuality: () => ({ realQ: 0, nowQ: 0, quality: 0 }),
      getMediaInfo: () => ({ videoWidth: 0, videoHeight: 0 })
    }
  };
  const snapJ = logMod.readPlayerSnapshot();
  check('全为 0 时保持 0（不编造）', snapJ.quality === 0 && snapJ.width === 0 && snapJ.height === 0, snapJ);

  // 场景 K：别名链必须对称 —— 外层与 videoInfo 两层都要覆盖同一组字段名。
  // 早先 rate 缺 vi.videoBitrate、mime 缺 mi.codecs，某种播放器形状下会静默读到空，
  // 面板退回显示清单里的标称带宽/编码 —— 与这次要修的是同一类 bug。
  ctx.unsafeWindow = {
    player: {
      getQuality: () => ({ realQ: 112 }),
      getMediaInfo: () => ({
        videoInfo: {
          width: 1920,
          height: 1080,
          videoBitrate: 6600,
          host: 'upos-sz-estgcos.bilivideo.com'
        }
      })
    }
  };
  ctx.document.querySelector = () => null;
  const snapK = logMod.readPlayerSnapshot();
  check('videoInfo.videoBitrate 能读到码率', snapK.kbps === 6600, snapK.kbps);

  ctx.unsafeWindow = {
    player: {
      getQuality: () => ({ realQ: 112 }),
      getMediaInfo: () => ({ codecs: 'video/mp4; codecs="avc1.640028"' })
    }
  };
  const snapK2 = logMod.readPlayerSnapshot();
  check('外层 codecs 能读到编码', snapK2.codec === 7, snapK2.codec);

  // 场景 L：宽高必须取自**同一层**，不能混着读。
  // 外层只有 videoWidth（1920）、height 只在 videoInfo 里（360）：
  // 旧实现按字段各取第一个非零值 → 1920×360（一对来自不同来源的尺寸）。
  // 新实现整层回退：外层不完整就退到完整的内层 → 640×360。
  ctx.unsafeWindow = {
    player: {
      getQuality: () => ({ realQ: 112 }),
      getMediaInfo: () => ({ videoWidth: 1920, videoInfo: { width: 640, height: 360 } })
    }
  };
  ctx.document.querySelector = () => null;
  const snapL = logMod.readPlayerSnapshot();
  check(
    '宽高取自同一层（外层不完整时整层退到内层，不混成 1920×360）',
    snapL.width === 640 && snapL.height === 360,
    { w: snapL.width, h: snapL.height }
  );

  // 场景 M：<video> 兜底不得覆盖 getMediaInfo() 的实测值。
  // querySelector 按文档顺序返回第一个匹配任一分支的元素，页头 <video> 排在前面时会赢。
  ctx.unsafeWindow = {
    player: {
      getQuality: () => ({ realQ: 112 }),
      getMediaInfo: () => ({ videoWidth: 1920, videoHeight: 1080 })
    }
  };
  ctx.document.querySelector = () => ({ videoWidth: 640, videoHeight: 360 });
  const snapM = logMod.readPlayerSnapshot();
  check('getMediaInfo 有值时 <video> 兜底不覆盖', snapM.width === 1920 && snapM.height === 1080, {
    w: snapM.width,
    h: snapM.height
  });

  // 场景 N：getMediaInfo 没给分辨率时，<video> 兜底仍然生效
  ctx.unsafeWindow = {
    player: {
      getQuality: () => ({ realQ: 112 }),
      getMediaInfo: () => ({})
    }
  };
  ctx.document.querySelector = () => ({ videoWidth: 1280, videoHeight: 720 });
  const snapN = logMod.readPlayerSnapshot();
  check('getMediaInfo 无值时 <video> 兜底生效', snapN.width === 1280 && snapN.height === 720, {
    w: snapN.width,
    h: snapN.height
  });

  ctx.unsafeWindow = {};
  ctx.document.querySelector = () => null;
  let threw = false;
  let snap7 = null;
  try {
    snap7 = logMod.readPlayerSnapshot();
  } catch (e) {
    threw = true;
  }
  check('无 player 时不抛错', threw === false && snap7 && snap7.quality === 0, { threw, snap7 });
}

console.log('\n[14] -10403 必须经 nav 复核才允许标失效（防止正常大会员被误杀）');
{
  // 场景 A：-10403 但文案不含任何「内容限制」关键词，账号本身完全正常
  // → 旧实现会直接 markInvalid（不可自愈）；新实现必须复核后放行。
  calls.length = 0;
  replies.clear();
  const ctx = makeContext();
  ctx.GM_setValue('b.accounts', {
    v: 1,
    activeId: 'vip-1',
    borrowId: '',
    accounts: [
      {
        id: 'vip-1',
        cookie: B_COOKIE,
        mid: '999',
        uname: 'VIP1',
        vipStatus: 1,
        vipType: 2,
        invalid: false,
        checkedAt: Date.now()
      }
    ]
  });
  replies.set('https://api.bilibili.com/x/player/wbi/playurl', () => ({
    text: JSON.stringify({ code: -10403, message: '大会员专享' })
  }));
  replies.set('https://api.bilibili.com/x/web-interface/nav', () => ({
    text: JSON.stringify({
      code: 0,
      data: {
        mid: 999,
        uname: 'VIP1',
        vipStatus: 1,
        vipType: 2,
        wbi_img: {
          img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
          sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png'
        }
      }
    })
  }));
  const api = await loadProxyModule(ctx);
  const r = await api.handleRequest({
    url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1&cid=1&qn=32',
    method: 'GET'
  });
  const saved = ctx.GM_getValue('b.accounts');
  check('文案无限制关键词时仍回退 passthrough', r.passthrough === true, r);
  check(
    'nav 复核正常 → 账号不被误标失效',
    saved.accounts[0].invalid === false && saved.accounts[0].vipStatus === 1,
    saved.accounts[0]
  );
  check(
    '确实发起了 nav 复核',
    calls.some((c) => c.url.includes('/x/web-interface/nav')),
    calls.map((c) => c.url.slice(0, 60))
  );
}
{
  // 场景 B：-10403 且 nav 复核确认账号真的没登录 → 应当标失效
  calls.length = 0;
  replies.clear();
  const ctx = makeContext();
  ctx.GM_setValue('b.accounts', {
    v: 1,
    activeId: 'vip-1',
    borrowId: '',
    accounts: [
      {
        id: 'vip-1',
        cookie: B_COOKIE,
        mid: '999',
        uname: 'VIP1',
        vipStatus: 1,
        vipType: 2,
        invalid: false,
        checkedAt: Date.now()
      }
    ]
  });
  replies.set('https://api.bilibili.com/x/player/wbi/playurl', () => ({
    text: JSON.stringify({ code: -10403, message: '大会员专享' })
  }));
  replies.set('https://api.bilibili.com/x/web-interface/nav', () => ({
    text: JSON.stringify({ code: -101, message: '账号未登录' })
  }));
  const api = await loadProxyModule(ctx);
  await api.handleRequest({
    url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1&cid=1&qn=32',
    method: 'GET'
  });
  const saved = ctx.GM_getValue('b.accounts');
  check('nav 复核确认未登录 → 正确标记失效', saved.accounts[0].invalid === true, saved.accounts[0]);
}
{
  // 场景 C：nav 复核确认账号真的失效 → 标记失效并自动切换到备用大会员重试。
  // 这条链路最容易在改动中断掉：既不能漏掉切换（当次播放直接降级），
  // 也不能在切换后仍用旧账号的 Cookie 发请求。
  calls.length = 0;
  replies.clear();
  const ctx = makeContext();
  const B2_COOKIE = 'SESSDATA=b2-backup-vip; bili_jct=b2-csrf; DedeUserID=888';
  ctx.GM_setValue('b.accounts', {
    v: 1,
    activeId: 'plain-a',
    borrowId: '',
    accounts: [
      {
        id: 'plain-a',
        cookie: 'SESSDATA=a-plain; bili_jct=a-csrf; DedeUserID=111',
        mid: '111',
        uname: 'A',
        vipStatus: 0,
        vipType: 0,
        invalid: false,
        checkedAt: Date.now()
      },
      {
        id: 'vip-1',
        cookie: B_COOKIE,
        mid: '999',
        uname: 'VIP1',
        vipStatus: 1,
        vipType: 2,
        invalid: false,
        checkedAt: Date.now()
      },
      {
        id: 'vip-2',
        cookie: B2_COOKIE,
        mid: '888',
        uname: 'VIP2',
        vipStatus: 1,
        vipType: 2,
        invalid: false,
        checkedAt: Date.now()
      }
    ]
  });
  // VIP1 的 playurl 回 -10403（文案不含限制关键词 → 触发 nav 复核）
  replies.set('https://api.bilibili.com/x/player/wbi/playurl', (rec) => {
    if (rec.cookie.includes('b-secret')) {
      return { text: JSON.stringify({ code: -10403, message: '大会员专享' }) };
    }
    return {
      text: JSON.stringify({ code: 0, data: { quality: 120, dash: { video: [], audio: [] } } })
    };
  });
  // VIP1 的 nav 复核确认未登录 → 应当标失效并切换；VIP2 的 nav 正常
  replies.set('https://api.bilibili.com/x/web-interface/nav', (rec) => {
    if (rec.cookie && rec.cookie.includes('b-secret')) {
      return { text: JSON.stringify({ code: -101, message: '账号未登录' }) };
    }
    return {
      text: JSON.stringify({
        code: 0,
        data: {
          mid: 888,
          uname: 'VIP2',
          vipStatus: 1,
          vipType: 2,
          wbi_img: {
            img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
            sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png'
          }
        }
      })
    };
  });
  const api = await loadProxyModule(ctx);
  const r = await api.handleRequest({
    url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1&cid=1&qn=32',
    method: 'GET'
  });
  const saved = ctx.GM_getValue('b.accounts');
  check(
    '复核确认失效后自动切换至备用大会员重试成功',
    r.passthrough === false && JSON.parse(r.body).data.quality === 120,
    r.passthrough
  );
  check('VIP1 被标记失效', saved.accounts.find((a) => a.id === 'vip-1').invalid === true);
  check(
    'VIP2 保持有效',
    saved.accounts.find((a) => a.id === 'vip-2').invalid === false,
    saved.accounts.find((a) => a.id === 'vip-2')
  );
  check(
    '切换后确实用了备用账号的 Cookie',
    calls.some((c) => c.url.includes('playurl') && String(c.cookie).includes('b2-backup-vip')),
    calls.map((c) => String(c.cookie).slice(0, 30))
  );
}
{
  // 场景 D：nav 复核自己网络失败 → 绝不标失效（宁可降级也不能凭抖动打死好账号）
  calls.length = 0;
  replies.clear();
  const ctx = makeContext();
  ctx.GM_setValue('b.accounts', {
    v: 1,
    activeId: 'vip-1',
    borrowId: '',
    accounts: [
      {
        id: 'vip-1',
        cookie: B_COOKIE,
        mid: '999',
        uname: 'VIP1',
        vipStatus: 1,
        vipType: 2,
        invalid: false,
        checkedAt: Date.now()
      }
    ]
  });
  replies.set('https://api.bilibili.com/x/player/wbi/playurl', () => ({
    text: JSON.stringify({ code: -10403, message: '大会员专享' })
  }));
  replies.set('https://api.bilibili.com/x/web-interface/nav', () => ({ networkError: true }));
  const api = await loadProxyModule(ctx);
  await api.handleRequest({
    url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1&cid=1&qn=32',
    method: 'GET'
  });
  const saved = ctx.GM_getValue('b.accounts');
  check('nav 复核网络失败 → 不标失效', saved.accounts[0].invalid === false, saved.accounts[0]);
}
{
  // 场景 E：nav 返回**非成功信封**（风控页 / -412 限流 / -400）→ 绝不标失效。
  // 早先把「JSON 层错误」当成死亡判决：一次限流就能把健康的年度大会员打死，
  // 而失效标记不会自愈。判据必须只有「nav 明确说没登录」才算死。
  const envelopes = [
    ['-412 限流', JSON.stringify({ code: -412, message: '请求过于频繁' })],
    ['-400 参数错误', JSON.stringify({ code: -400, message: '请求错误' })],
    ['HTML 风控页（非 JSON）', '<html><body>risk control</body></html>'],
    ['code=0 但无 data', JSON.stringify({ code: 0 })]
  ];
  for (const [name, navText] of envelopes) {
    calls.length = 0;
    replies.clear();
    const ctx = makeContext();
    ctx.GM_setValue('b.accounts', {
      v: 1,
      activeId: 'vip-1',
      borrowId: '',
      accounts: [
        {
          id: 'vip-1',
          cookie: B_COOKIE,
          mid: '999',
          uname: 'VIP1',
          vipStatus: 1,
          vipType: 2,
          invalid: false,
          checkedAt: Date.now()
        }
      ]
    });
    replies.set('https://api.bilibili.com/x/player/wbi/playurl', () => ({
      text: JSON.stringify({ code: -10403, message: '大会员专享' })
    }));
    replies.set('https://api.bilibili.com/x/web-interface/nav', () => ({ text: navText }));
    const api = await loadProxyModule(ctx);
    await api.handleRequest({
      url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1&cid=1&qn=32',
      method: 'GET'
    });
    const saved = ctx.GM_getValue('b.accounts');
    check(
      `nav 返回「${name}」→ 不标失效（复核没做成 ≠ 账号死了）`,
      saved.accounts[0].invalid === false && saved.accounts[0].vipStatus === 1,
      saved.accounts[0]
    );
  }
}
{
  // 场景 F：nav 成功但返回的 mid **不是**被复核的账号 → Cookie 没送出去，
  // 此时 vipStatus 属于浏览器那个号，绝不能拿来判 B 的死活。
  calls.length = 0;
  replies.clear();
  const ctx = makeContext();
  ctx.GM_setValue('b.accounts', {
    v: 1,
    activeId: 'vip-1',
    borrowId: '',
    accounts: [
      {
        id: 'vip-1',
        cookie: B_COOKIE,
        mid: '999',
        uname: 'VIP1',
        vipStatus: 1,
        vipType: 2,
        invalid: false,
        checkedAt: Date.now()
      }
    ]
  });
  replies.set('https://api.bilibili.com/x/player/wbi/playurl', () => ({
    text: JSON.stringify({ code: -10403, message: '大会员专享' })
  }));
  // nav 回的是浏览器那个非会员号（mid=111），vipStatus=0 —— 若采信就会误杀 VIP1
  replies.set('https://api.bilibili.com/x/web-interface/nav', () => ({
    text: JSON.stringify({
      code: 0,
      data: { mid: 111, uname: 'A', vipStatus: 0, vipType: 0 }
    })
  }));
  const api = await loadProxyModule(ctx);
  await api.handleRequest({
    url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1&cid=1&qn=32',
    method: 'GET'
  });
  const saved = ctx.GM_getValue('b.accounts');
  check(
    'nav 返回别的 mid（Cookie 未送达）→ 不标失效',
    saved.accounts[0].invalid === false && saved.accounts[0].vipStatus === 1,
    saved.accounts[0]
  );
}
{
  // 场景 G：nav 确认是**该账号**且会员真的掉了 → 仍必须标失效（不能只防误杀而漏判）
  calls.length = 0;
  replies.clear();
  const ctx = makeContext();
  ctx.GM_setValue('b.accounts', {
    v: 1,
    activeId: 'vip-1',
    borrowId: '',
    accounts: [
      {
        id: 'vip-1',
        cookie: B_COOKIE,
        mid: '999',
        uname: 'VIP1',
        vipStatus: 1,
        vipType: 2,
        invalid: false,
        checkedAt: Date.now()
      }
    ]
  });
  replies.set('https://api.bilibili.com/x/player/wbi/playurl', () => ({
    text: JSON.stringify({ code: -10403, message: '大会员专享' })
  }));
  replies.set('https://api.bilibili.com/x/web-interface/nav', () => ({
    text: JSON.stringify({
      code: 0,
      data: { mid: 999, uname: 'VIP1', vipStatus: 0, vipType: 0 }
    })
  }));
  const api = await loadProxyModule(ctx);
  await api.handleRequest({
    url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1&cid=1&qn=32',
    method: 'GET'
  });
  const saved = ctx.GM_getValue('b.accounts');
  check(
    'nav 确认是该账号且会员已掉 → 正确标失效（不能只防误杀而漏判）',
    saved.accounts[0].invalid === true,
    saved.accounts[0]
  );
}

console.log('\n[15] cacheKey：端点隔离、番剧按 ep_id、UGC 缺 cid 拒绝、drm 隔离');
{
  calls.length = 0;
  replies.clear();
  const ctx = makeContext();
  ctx.GM_setValue('b.cookie', B_COOKIE);
  const api = await loadProxyModule(ctx);

  const ogv = { id: 'ogv-playview-get', kind: 'ogv' };
  const pgc = { id: 'pgc-playurl-v2', kind: 'video' };
  const pgcPost = { id: 'pgc-playurl-v2-post', kind: 'ogv' };
  const pugv = { id: 'pugv-playurl', kind: 'video' };

  /*
   * 预热与播放器现在打**同一个端点**（f73acee 起 prefetch 改打
   * /pgc/player/web/v2/playurl），所以预热命中靠的是「同端点 + 同 ep_id」，
   * 不再靠跨端点共享键。键里必须带 ep.id —— 否则 pgc / ogv / pugv 四个端点
   * 会全部映射到同一个 `ep=<id>`，coalesce 把一个端点的响应体喂给另一个端点，
   * 而它们的响应形状并不相同（data.playurl vs result.video_info）。
   */
  // 预热 URL 必须与 src/injected/prefetch.js 里实际发出的保持一致（含 drm_tech_type=2）
  const kPrefetch = api.cacheKey(
    pgc,
    'https://api.bilibili.com/pgc/player/web/v2/playurl?ep_id=1391852&cid=31681349833&qn=0&fnver=0&fnval=4048&fourk=1&drm_tech_type=2',
    ''
  );
  // 播放器真实请求形状：**只有 ep_id，没有 cid**（实测）。番剧必须照样成键，
  // 否则预热永远撞不上 —— 这正是 f73acee 要修的 bug。
  const kPlayerNoCid = api.cacheKey(
    pgc,
    'https://api.bilibili.com/pgc/player/web/v2/playurl?qn=0&fnval=4048&fourk=1&gaia_source=&from_client=BROWSER&is_main_page=true&need_fragment=true&ep_id=1391852&session=abc&voice_balance=1&drm_tech_type=2',
    ''
  );
  check('番剧缺 cid（播放器真实形状）仍生成缓存键', typeof kPlayerNoCid === 'string', kPlayerNoCid);
  check('预热（带 cid）与播放器（不带 cid）命中同一键', kPrefetch === kPlayerNoCid && !!kPrefetch, {
    kPrefetch,
    kPlayerNoCid
  });

  // 不同端点必须隔离：同集同 ep_id 也绝不能共享键
  const sameEpUrl = 'https://api.bilibili.com/pgc/player/web/v2/playurl?ep_id=1391852&qn=0';
  const kPgc = api.cacheKey(pgc, sameEpUrl, '');
  const kPgcPost = api.cacheKey(pgcPost, sameEpUrl, '');
  const kOgv = api.cacheKey(ogv, 'https://api.bilibili.com/ogv/player/playview?ep_id=1391852&qn=0', '');
  const kPugv = api.cacheKey(pugv, 'https://api.bilibili.com/pugv/player/web/playurl?ep_id=1391852&qn=0', '');
  const all = [kPgc, kPgcPost, kOgv, kPugv];
  check(
    '四个端点同集不共享缓存键（防跨端点串响应体）',
    all.every((k) => typeof k === 'string') && new Set(all).size === 4,
    { kPgc, kPgcPost, kOgv, kPugv }
  );
  check('同 path 的 GET 与 POST 不共享键（body 为空时也隔离）', kPgc !== kPgcPost, { kPgc, kPgcPost });

  // UGC 没有 ep_id，同一 bvid 下多个分P 只能靠 cid 区分 → 缺 cid 必须拒绝
  const kUgcNoCid = api.cacheKey(
    { id: 'video-playurl', kind: 'video' },
    'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1QWkXzdEAe&qn=0&fnval=4048',
    ''
  );
  check('UGC 缺 cid 时拒绝缓存（防分P 串流）', kUgcNoCid === null, kUgcNoCid);

  const kUgcP1 = api.cacheKey(
    { id: 'video-playurl', kind: 'video' },
    'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1QWkXzdEAe&cid=44267013847&qn=0',
    ''
  );
  const kUgcP2 = api.cacheKey(
    { id: 'video-playurl', kind: 'video' },
    'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1QWkXzdEAe&cid=44252925400&qn=0',
    ''
  );
  check('UGC 不同分P 不共享缓存键', kUgcP1 !== kUgcP2 && !!kUgcP1 && !!kUgcP2, { kUgcP1, kUgcP2 });

  const kEp1 = api.cacheKey(pgc, 'https://api.bilibili.com/pgc/player/web/v2/playurl?ep_id=111&cid=111', '');
  const kEp2 = api.cacheKey(pgc, 'https://api.bilibili.com/pgc/player/web/v2/playurl?ep_id=222&cid=222', '');
  check('番剧不同集不共享缓存键', kEp1 !== kEp2, { kEp1, kEp2 });

  /*
   * drm_tech_type 必须进键（评审 1e）：实测 q / max / 流数量一致，但流数量一致
   * 不等于响应可互换 —— DRM 变体的 dash.video[].baseUrl 可能是另一套地址。
   * 预热不带 drm、播放器带 drm_tech_type=2 时命中同一份缓存就会喂错响应体。
   */
  const kDrm1 = api.cacheKey(
    pgc,
    'https://api.bilibili.com/pgc/player/web/v2/playurl?ep_id=1&cid=2&drm_tech_type=1',
    ''
  );
  const kDrm2 = api.cacheKey(
    pgc,
    'https://api.bilibili.com/pgc/player/web/v2/playurl?ep_id=1&cid=2&drm_tech_type=2',
    ''
  );
  const kDrmNone = api.cacheKey(pgc, 'https://api.bilibili.com/pgc/player/web/v2/playurl?ep_id=1&cid=2', '');
  check('不同 drm_tech_type 不共享缓存键', kDrm1 !== kDrm2 && !!kDrm1 && !!kDrm2, { kDrm1, kDrm2 });
  check('带 drm 与不带 drm 不共享缓存键', kDrmNone !== kDrm1 && kDrmNone !== kDrm2, {
    kDrmNone,
    kDrm1,
    kDrm2
  });

  const kLive = api.cacheKey(
    { id: 'live-playinfo', kind: 'live' },
    'https://api.live.bilibili.com/xlive/web-room/v2/index/getRoomPlayInfo?room_id=123',
    ''
  );
  check('直播按 room_id 正常生成缓存键', typeof kLive === 'string' && kLive.includes('room=123'), kLive);
}

console.log('\n[16] -101 也必须经 nav 复核；探测结果不能清空已存的 mid/uname');
{
  // 场景 A：playurl 回 -101，但 nav 复核说账号完全正常 → 不标失效。
  // 浏览器没登录 + 管理器送不出指定 Cookie 时，每个代理请求都匿名发出、服务端回 -101，
  // 早先会直接把健康的年度大会员打死，而失效标记不会自愈。
  calls.length = 0;
  replies.clear();
  const ctx = makeContext();
  ctx.GM_setValue('b.accounts', {
    v: 1,
    activeId: 'vip-1',
    borrowId: '',
    accounts: [
      {
        id: 'vip-1',
        cookie: B_COOKIE,
        mid: '999',
        uname: 'VIP1',
        vipStatus: 1,
        vipType: 2,
        invalid: false,
        checkedAt: Date.now()
      }
    ]
  });
  replies.set('https://api.bilibili.com/x/player/wbi/playurl', () => ({
    text: JSON.stringify({ code: -101, message: '账号未登录' })
  }));
  replies.set('https://api.bilibili.com/x/web-interface/nav', () => ({
    text: JSON.stringify({
      code: 0,
      data: { mid: 999, uname: 'VIP1', vipStatus: 1, vipType: 2 }
    })
  }));
  const api = await loadProxyModule(ctx);
  await api.handleRequest({
    url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1&cid=1&qn=32',
    method: 'GET'
  });
  const saved = ctx.GM_getValue('b.accounts');
  check(
    '-101 但 nav 复核账号正常 → 不标失效',
    saved.accounts[0].invalid === false && saved.accounts[0].vipStatus === 1,
    saved.accounts[0]
  );
}
{
  // 场景 B：-101 且 nav 也确认未登录 → 仍必须标失效（不能只防误杀而漏判）
  calls.length = 0;
  replies.clear();
  const ctx = makeContext();
  ctx.GM_setValue('b.accounts', {
    v: 1,
    activeId: 'vip-1',
    borrowId: '',
    accounts: [
      {
        id: 'vip-1',
        cookie: B_COOKIE,
        mid: '999',
        uname: 'VIP1',
        vipStatus: 1,
        vipType: 2,
        invalid: false,
        checkedAt: Date.now()
      }
    ]
  });
  replies.set('https://api.bilibili.com/x/player/wbi/playurl', () => ({
    text: JSON.stringify({ code: -101, message: '账号未登录' })
  }));
  replies.set('https://api.bilibili.com/x/web-interface/nav', () => ({
    text: JSON.stringify({ code: -101, message: '账号未登录' })
  }));
  const api = await loadProxyModule(ctx);
  await api.handleRequest({
    url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1&cid=1&qn=32',
    method: 'GET'
  });
  const saved = ctx.GM_getValue('b.accounts');
  check('-101 且 nav 确认未登录 → 正确标失效', saved.accounts[0].invalid === true, saved.accounts[0]);
}
{
  // 场景 C：markProbed 收到空 mid / uname 时必须保留原值。
  // probeIdentity 用 `json.data.uname || ''` / `String(mid ?? '')` 构造 info，
  // 缺字段时给的是空串而非 undefined，`??` 兜不住 → 池里存好的 mid 被清空，
  // 「登录中」标记消失、activeId 回写不再触发。
  const ctx = makeContext();
  const api = await loadPlainModule(ctx, 'src/core/accounts.js');
  const added = api.addAccount(B_COOKIE, { mid: '999', uname: 'VIP1' });
  api.markProbed(added.id, { mid: '999', uname: 'VIP1', vipStatus: 1 });
  api.markProbed(added.id, { mid: '', uname: '', vipStatus: 1 });
  const acc = api.byId(added.id);
  check('markProbed 收到空 mid/uname 时保留原值', acc.mid === '999' && acc.uname === 'VIP1', {
    mid: acc.mid,
    uname: acc.uname
  });
  api.markProbed(added.id, { mid: '777', uname: 'NEW', vipStatus: 1 });
  const acc2 = api.byId(added.id);
  check('markProbed 收到非空值时正常更新', acc2.mid === '777' && acc2.uname === 'NEW', {
    mid: acc2.mid,
    uname: acc2.uname
  });
}

console.log('\n[27] 首页悬停预览与 platform=html5 / fnval=1 预览请求直通放行');
{
  calls.length = 0;
  replies.clear();
  const ctx = makeContext();
  ctx.GM_setValue('b.cookie', B_COOKIE);
  const api = await loadProxyModule(ctx);

  // 1) 显式 HTML5 单流预览（fnval=1 或 platform=html5）
  const rHtml5 = await api.handleRequest({
    url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1PREV&cid=1&qn=32&fnval=1&platform=html5',
    method: 'GET'
  });
  check('platform=html5 预览直通放行', rHtml5.passthrough === true);
  check('预览请求未向 B 账号发起代理请求', calls.length === 0, calls.length);

  const rFnval1 = await api.handleRequest({
    url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1PREV&cid=2&qn=32&fnval=1',
    method: 'GET'
  });
  check('fnval=1 单流请求直通放行', rFnval1.passthrough === true);

  // 2) B 站首页（www.bilibili.com/）卡片悬停预览（即便带 fnval=16）
  const homeCtx = makeContext();
  homeCtx.GM_setValue('b.cookie', B_COOKIE);
  homeCtx.location = { hostname: 'www.bilibili.com', pathname: '/', href: 'https://www.bilibili.com/' };
  const homeApi = await loadProxyModule(homeCtx);
  const rHome = await homeApi.handleRequest({
    url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1HOME&cid=9&qn=32&fnval=16',
    method: 'GET'
  });
  check('首页悬停预览直通放行不强改 4K DASH', rHome.passthrough === true);
  check('首页预览不发任何代理请求', calls.length === 0, calls.length);
}

console.log('\n[28] -403 参数被拒后立即失效 wbi 密钥且绝不缓存退回后的低画质响应');
{
  calls.length = 0;
  replies.clear();
  const ctx = makeContext();
  ctx.GM_setValue('b.cookie', B_COOKIE);
  ctx.GM_setValue('b.strategy', 0);
  // 预填一个今日（北京时间）的旧 wbi 密钥
  const bjToday = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  ctx.GM_setValue('b.mixinKey', {
    date: bjToday,
    mixinKey: 'stale-key-1234567890123456789012',
    imgKey: 'a',
    subKey: 'b'
  });

  let playCalls = 0;
  let navCalls = 0;
  replies.set('https://api.bilibili.com/x/player/wbi/playurl', (rec) => {
    playCalls++;
    if (playCalls === 1) {
      // 第一次抬高参数带旧 wbi 签名被 -403 拒绝
      return { text: JSON.stringify({ code: -403, message: 'wbi 校验失败' }) };
    }
    if (playCalls === 2) {
      // 退回原始参数返回 480P
      return { text: JSON.stringify({ code: 0, data: { quality: 32, dash: { video: [], audio: [] } } }) };
    }
    // 下一次请求重新拉取了新密钥后成功返回 4K
    return { text: JSON.stringify({ code: 0, data: { quality: 120, dash: { video: [], audio: [] } } }) };
  });
  replies.set('https://api.bilibili.com/x/web-interface/nav', () => {
    navCalls++;
    return {
      text: JSON.stringify({
        code: 0,
        data: {
          wbi_img: {
            img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
            sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png'
          }
        }
      })
    };
  });

  const api = await loadProxyModule(ctx);
  const r1 = await api.handleRequest({
    url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1WBI&cid=1&qn=32&fnval=4048',
    method: 'GET'
  });
  check('-403 退回原始参数后仍可播放', r1.passthrough === false && JSON.parse(r1.body).data.quality === 32);
  check(
    '-403 后立即清空缓存的旧 wbi 密钥',
    ctx.GM_getValue('b.mixinKey') === null,
    ctx.GM_getValue('b.mixinKey')
  );

  // 立刻再请求同一视频：不得命中退回缓存，应重新拉新 wbi 密钥并拿到 4K
  const r2 = await api.handleRequest({
    url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1WBI&cid=1&qn=32&fnval=4048',
    method: 'GET'
  });
  check(
    '退回响应未被缓存，二次请求重拉新密钥拿到 4K',
    !r2.cached && navCalls >= 1 && JSON.parse(r2.body).data.quality === 120,
    { cached: r2.cached, navCalls }
  );
}

console.log('\n[29] applyQuality 保留高阶 DASH fnval 位（不截断新特性位）');
{
  calls.length = 0;
  replies.clear();
  const ctx = makeContext();
  ctx.GM_setValue('b.cookie', B_COOKIE);
  ctx.GM_setValue('b.strategy', 0);
  replies.set('https://api.bilibili.com/pgc/player/web/v2/playurl', () => ({
    text: JSON.stringify({ code: 0, result: { video_info: { quality: 120 } } })
  }));
  const api = await loadProxyModule(ctx);
  await api.handleRequest({
    url: 'https://api.bilibili.com/pgc/player/web/v2/playurl?ep_id=888&qn=80&fnval=12240',
    method: 'GET'
  });
  const sent = calls.find((c) => c.url.includes('/pgc/player/web/v2/playurl'));
  const sentFnval = Number(new URL(sent.url).searchParams.get('fnval'));
  check(
    'DASH 请求按位或保留原高阶 fnval 位（12240 | 4048 = 12240）',
    sentFnval === (12240 | 4048),
    sentFnval
  );
}

console.log('\n[30] summarize 解析直播 getRoomPlayInfo 响应（current_qn / accept_qn / codec / CDN）');
{
  const ctx = makeContext();
  const { summarize } = await loadProxyModule(ctx);
  const liveSum = summarize(
    JSON.stringify({
      code: 0,
      data: {
        playurl_info: {
          playurl: {
            stream: [
              {
                format: [
                  {
                    codec: [
                      {
                        codec_name: 'hevc',
                        current_qn: 10000,
                        accept_qn: [10000, 400, 250],
                        base_url: '/live-bvc/123.flv',
                        url_info: [{ host: 'https://cn-gdgz-cm-01-01.bilivideo.com' }]
                      }
                    ]
                  }
                ]
              }
            ]
          }
        }
      }
    })
  );
  check('直播 current_qn 解析为 10000', liveSum.quality === 10000, liveSum.quality);
  check('直播 codec_name hevc 解析为 12', liveSum.codec === 12, liveSum.codec);
  check(
    '直播 accept_qn 解析为可选画质',
    liveSum.formats.includes(10000) && liveSum.formats.includes(400),
    liveSum.formats
  );
  check('直播 CDN 节点被提取', liveSum.cdnHost.includes('cn-gdgz-cm-01-01'), liveSum.cdnHost);
}

console.log('\n[31] 后续代理成功后自动清除陈旧的 stats.lastError');
{
  calls.length = 0;
  replies.clear();
  const ctx = makeContext();
  ctx.GM_setValue('b.cookie', B_COOKIE);
  ctx.GM_setValue('b.strategy', 0);
  replies.set('https://api.bilibili.com/pgc/player/web/v2/playurl', (rec) => {
    if (rec.url.includes('ep_id=901')) {
      return { status: 500, text: '' };
    }
    return { text: JSON.stringify({ code: 0, result: { video_info: { quality: 120 } } }) };
  });
  const res = await esbuild.build({
    stdin: {
      contents: `export { handleRequest } from './src/core/proxy.js'; export { stats } from './src/core/log.js';`,
      resolveDir: ROOT,
      loader: 'js'
    },
    bundle: true,
    format: 'cjs',
    platform: 'neutral',
    target: 'es2022',
    write: false,
    logLevel: 'silent'
  });
  vm.createContext(ctx);
  const { handleRequest, stats } = vm.runInContext(
    `(function(){ const module={exports:{}}; const exports=module.exports;\n${res.outputFiles[0].text}\n;return module.exports; })()`,
    ctx
  );
  await handleRequest({ url: 'https://api.bilibili.com/pgc/player/web/v2/playurl?ep_id=901', method: 'GET' });
  const errAfterFail = stats.lastError;
  const r2 = await handleRequest({
    url: 'https://api.bilibili.com/pgc/player/web/v2/playurl?ep_id=902',
    method: 'GET'
  });
  check('失败后记录 stats.lastError', !!errAfterFail, errAfterFail);
  check('后续代理成功后清除陈旧的 stats.lastError', r2.passthrough === false && stats.lastError === '', {
    errAfterFail,
    lastError: stats.lastError
  });
}

console.log(
  '\n[32] 同号借用走浏览器原生 Cookie 罐（跳过 anonymous/cookie 覆盖与策略探测，csrf 取最新浏览器值）'
);
{
  calls.length = 0;
  replies.clear();
  const ctx = makeContext();
  // 模拟浏览器当前登录 999，且 bili_jct 已轮换为 fresh-csrf
  ctx.document.cookie = 'buvid3=a-dev3; DedeUserID=999; bili_jct=fresh-csrf';
  // 池里是同一个 mid=999，但 SESSDATA/bili_jct 均为旧副本，且标为 invalid，strategy 未探测(-1)
  ctx.GM_setValue('b.strategy', -1);
  ctx.GM_setValue('b.accounts', {
    v: 1,
    activeId: 'self-vip',
    borrowId: '',
    accounts: [
      {
        id: 'self-vip',
        cookie: 'SESSDATA=stale-sessdata; DedeUserID=999; bili_jct=stale-csrf',
        mid: '999',
        uname: 'SELF_VIP',
        vipStatus: 1,
        vipType: 2,
        invalid: true,
        checkedAt: Date.now()
      }
    ]
  });
  replies.set('https://api.bilibili.com/x/web-interface/nav', () => ({
    text: JSON.stringify({
      code: 0,
      data: {
        mid: 999,
        vipStatus: 1,
        wbi_img: {
          img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
          sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png'
        }
      }
    })
  }));
  replies.set('https://api.bilibili.com/x/player/wbi/playurl', () => ({
    text: JSON.stringify({
      code: 0,
      data: {
        quality: 120,
        dash: { video: [{ id: 120, codecid: 12, bandwidth: 8000000 }], audio: [] }
      }
    })
  }));
  replies.set('https://api.bilibili.com/ogv/player/playview', () => ({
    text: JSON.stringify({
      code: 0,
      data: { video_info: { quality: 120, dash: { video: [{ id: 120 }], audio: [] } } }
    })
  }));

  const api = await loadProxyModule(ctx);
  const r = await api.handleRequest({
    url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1SELF&cid=1&qn=64&fnval=4048',
    method: 'GET'
  });
  const navCalls = calls.filter((c) => c.url.includes('/x/web-interface/nav'));
  const playCall = calls.find((c) => c.url.includes('/x/player/wbi/playurl'));
  check('同号借用成功返回 4K', r.passthrough === false && JSON.parse(r.body).data.quality === 120, r);
  check(
    '同号 playurl 不设 cookie 且不设 anonymous:true',
    !!playCall &&
      playCall.cookie === undefined &&
      playCall.anonymous !== true &&
      !(playCall.headers && playCall.headers.Cookie),
    playCall
  );
  check(
    '同号 ensureMixinKey 也走浏览器原生 Cookie 且未触发多余策略探测',
    navCalls.length === 1 && navCalls[0].cookie === undefined && navCalls[0].anonymous !== true,
    navCalls
  );

  // POST 番剧端点 csrf 应优先取 document.cookie 的 fresh-csrf 而非池内旧 stale-csrf
  await api.handleRequest({
    url: 'https://api.bilibili.com/ogv/player/playview?ep_id=101&cid=202',
    method: 'POST',
    body: JSON.stringify({ ep_id: 101, csrf: 'old-page-csrf' })
  });
  const ogvCall = calls.find((c) => c.url.includes('/ogv/player/playview'));
  check(
    '同号 POST 番剧端点使用浏览器最新 bili_jct',
    !!ogvCall &&
      new URL(ogvCall.url).searchParams.get('csrf') === 'fresh-csrf' &&
      JSON.parse(ogvCall.data).csrf === 'fresh-csrf' &&
      ogvCall.cookie === undefined &&
      ogvCall.anonymous !== true,
    ogvCall
  );

  // 同号若返回 -101，不应改写池内账号的 invalid 状态，直接 passthrough
  ctx.GM_setValue('b.accounts', {
    v: 1,
    activeId: 'self-ok',
    borrowId: '',
    accounts: [
      {
        id: 'self-ok',
        cookie: 'SESSDATA=s; DedeUserID=999; bili_jct=stale-csrf',
        mid: '999',
        uname: 'SELF_OK',
        vipStatus: 1,
        vipType: 2,
        invalid: false,
        checkedAt: Date.now()
      }
    ]
  });
  replies.set('https://api.bilibili.com/x/player/wbi/playurl', () => ({
    text: JSON.stringify({ code: -101, message: '账号未登录' })
  }));
  const rErr = await api.handleRequest({
    url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1SELFERR&cid=9&qn=64',
    method: 'GET'
  });
  check(
    '同号遇到 -101 时回退 passthrough 且不污染池内 invalid 标记',
    rErr.passthrough === true && ctx.GM_getValue('b.accounts').accounts[0].invalid === false,
    ctx.GM_getValue('b.accounts').accounts[0]
  );
}

console.log('\n[33] 跨号借用收到匿名 480P 指纹（video<=32, quality>=64, formats>=80）时的复核、切换与不缓存');
{
  // 场景 A：主号失效且有备用 VIP → 自动标失效并切换到备用 VIP 成功返回 4K
  calls.length = 0;
  replies.clear();
  const ctxA = makeContext();
  const B2_COOKIE = 'SESSDATA=b2-backup-vip; DedeUserID=888; bili_jct=b2-csrf';
  ctxA.GM_setValue('b.strategy', 0);
  ctxA.GM_setValue('b.accounts', {
    v: 1,
    activeId: 'plain-a',
    borrowId: '',
    accounts: [
      {
        id: 'plain-a',
        cookie: 'SESSDATA=a-plain; DedeUserID=111; bili_jct=a-csrf',
        mid: '111',
        uname: 'A',
        vipStatus: 0,
        vipType: 0,
        invalid: false,
        checkedAt: Date.now()
      },
      {
        id: 'vip-1',
        cookie: B_COOKIE,
        mid: '999',
        uname: 'VIP1',
        vipStatus: 1,
        vipType: 2,
        invalid: false,
        checkedAt: Date.now()
      },
      {
        id: 'vip-2',
        cookie: B2_COOKIE,
        mid: '888',
        uname: 'VIP2',
        vipStatus: 1,
        vipType: 2,
        invalid: false,
        checkedAt: Date.now()
      }
    ]
  });
  const bjToday = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  ctxA.GM_setValue('b.mixinKey', {
    date: bjToday,
    mixinKey: 'test-mixin-key-1234567890123456',
    imgKey: 'a',
    subKey: 'b'
  });
  replies.set('https://api.bilibili.com/x/player/wbi/playurl', (rec) => {
    if (rec.cookie && rec.cookie.includes('b-secret')) {
      return {
        text: JSON.stringify({
          code: 0,
          data: {
            quality: 64,
            support_formats: [
              { quality: 120 },
              { quality: 80 },
              { quality: 64 },
              { quality: 32 },
              { quality: 16 }
            ],
            dash: { video: [{ id: 32, codecid: 12, bandwidth: 213000 }], audio: [] }
          }
        })
      };
    }
    return {
      text: JSON.stringify({
        code: 0,
        data: {
          quality: 120,
          support_formats: [
            { quality: 120 },
            { quality: 80 },
            { quality: 64 },
            { quality: 32 },
            { quality: 16 }
          ],
          dash: { video: [{ id: 120, codecid: 12, bandwidth: 8000000 }], audio: [] }
        }
      })
    };
  });
  replies.set('https://api.bilibili.com/x/web-interface/nav', (rec) => {
    if (rec.cookie && rec.cookie.includes('b-secret')) {
      return { text: JSON.stringify({ code: -101, message: '账号未登录' }) };
    }
    return { text: JSON.stringify({ code: 0, data: { mid: 888, vipStatus: 1, vipType: 2 } }) };
  });
  const apiA = await loadProxyModule(ctxA);
  const rA = await apiA.handleRequest({
    url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1ANON1&cid=1&qn=64&fnval=4048',
    method: 'GET'
  });
  const poolA = ctxA.GM_getValue('b.accounts');
  check(
    '跨号遇到匿名 480P 且 nav 确认失效时自动切换备用 VIP 返回 4K',
    rA.passthrough === false && JSON.parse(rA.body).data.quality === 120,
    rA
  );
  check('失效账号 vip-1 被标 invalid', poolA.accounts.find((a) => a.id === 'vip-1').invalid === true);
  check('备用账号 vip-2 保持有效', poolA.accounts.find((a) => a.id === 'vip-2').invalid === false);

  // 场景 B：无备用号且 nav 认为账号正常（例如管理器临时吞 Cookie）→ 不标失效、不缓存、回退 passthrough
  calls.length = 0;
  replies.clear();
  const ctxB = makeContext();
  ctxB.GM_setValue('b.strategy', 0);
  ctxB.GM_setValue('b.mixinKey', {
    date: bjToday,
    mixinKey: 'test-mixin-key-1234567890123456',
    imgKey: 'a',
    subKey: 'b'
  });
  ctxB.GM_setValue('b.accounts', {
    v: 1,
    activeId: 'vip-only',
    borrowId: '',
    accounts: [
      {
        id: 'vip-only',
        cookie: B_COOKIE,
        mid: '999',
        uname: 'VIP1',
        vipStatus: 1,
        vipType: 2,
        invalid: false,
        checkedAt: Date.now()
      }
    ]
  });
  let playHitsB = 0;
  replies.set('https://api.bilibili.com/x/player/wbi/playurl', () => {
    playHitsB++;
    return {
      text: JSON.stringify({
        code: 0,
        data: {
          quality: 64,
          support_formats: [
            { quality: 120 },
            { quality: 80 },
            { quality: 64 },
            { quality: 32 },
            { quality: 16 }
          ],
          dash: { video: [{ id: 32, codecid: 12, bandwidth: 213000 }], audio: [] }
        }
      })
    };
  });
  replies.set('https://api.bilibili.com/x/web-interface/nav', () => ({
    text: JSON.stringify({ code: 0, data: { mid: 999, vipStatus: 1, vipType: 2 } })
  }));
  const apiB = await loadProxyModule(ctxB);
  const rB1 = await apiB.handleRequest({
    url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1ANON2&cid=2&qn=64&fnval=4048',
    method: 'GET'
  });
  const rB2 = await apiB.handleRequest({
    url: 'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1ANON2&cid=2&qn=64&fnval=4048',
    method: 'GET'
  });
  check(
    '匿名 480P 且 nav 仍健康时回退 passthrough 且不标 invalid',
    rB1.passthrough === true && ctxB.GM_getValue('b.accounts').accounts[0].invalid === false
  );
  check('匿名 480P 响应未被缓存（二次请求仍重新发起）', rB2.passthrough === true && playHitsB === 2, {
    playHitsB
  });

  // 场景 C：pgc-/pugv- 试看端点不误判为匿名 480P
  check(
    'pgc-playurl-v2 试看响应不被误判为匿名指纹',
    apiB.isAnonymousPlayurlResponse(
      { id: 'pgc-playurl-v2', kind: 'video' },
      { upgraded: true },
      { quality: 64, formats: [120, 80, 64, 32], videoStreams: [{ id: 32 }] }
    ) === false
  );
}

console.log('\n[34] isBorrowSameAsBrowser 边界校验（空 mid、异号、knownBrowserMid 兜底）');
{
  const ctx = makeContext();
  ctx.document.cookie = 'buvid3=a-dev3';
  ctx.GM_setValue('b.accounts', {
    v: 1,
    activeId: 'u1',
    borrowId: '',
    accounts: [
      {
        id: 'u1',
        cookie: 'SESSDATA=s1; DedeUserID=999; bili_jct=c1',
        mid: '999',
        uname: 'U1',
        vipStatus: 1,
        vipType: 2,
        invalid: false,
        checkedAt: Date.now()
      }
    ]
  });
  const ses = await loadPlainModule(ctx, 'src/core/session.js');
  check(
    'document.cookie 无 DedeUserID 且未记录 knownBrowserMid 时返回 false',
    ses.isBorrowSameAsBrowser() === false
  );
  ses.setKnownBrowserMid('111');
  check('knownBrowserMid 与借用 mid 不同时返回 false', ses.isBorrowSameAsBrowser() === false);
  ses.setKnownBrowserMid('999');
  check('knownBrowserMid 与借用 mid 相同时返回 true', ses.isBorrowSameAsBrowser() === true);
  ses.setKnownBrowserMid('');
  check('清空 knownBrowserMid 后恢复 false', ses.isBorrowSameAsBrowser() === false);
}

console.log('\n[35] 4.10.x 真实 getMediaInfo().playUrl 解析（AVC 清单默认 vs 实播 AV1 + 音轨实时码率）');
{
  const ctx = makeContext();
  const res = await esbuild.build({
    stdin: {
      contents: `export { summarize } from './src/core/proxy.js'; export { setCurrentMedia, readPlayerSnapshot, resolveLiveMedia, stats } from './src/core/log.js';`,
      resolveDir: ROOT,
      loader: 'js'
    },
    bundle: true,
    format: 'cjs',
    platform: 'neutral',
    target: 'es2022',
    write: false,
    logLevel: 'silent'
  });
  vm.createContext(ctx);
  const mod = vm.runInContext(
    `(function(){ const module={exports:{}}; const exports=module.exports;\n${res.outputFiles[0].text}\n;return module.exports; })()`,
    ctx
  );

  // 清单中 4K 档位 AVC(3.9M) 排首位、AV1(1.4M) 排第二，且存在更高档 Hi-Res 音轨但播放器实际选了 30280
  const sum = mod.summarize(
    JSON.stringify({
      code: 0,
      data: {
        quality: 120,
        support_formats: [{ quality: 120 }, { quality: 116 }, { quality: 80 }],
        dash: {
          video: [
            {
              id: 120,
              codecid: 7,
              bandwidth: 3900000,
              width: 3840,
              height: 2160,
              baseUrl:
                'https://upos-sz-mirrorali.bilivideo.com/upgcxcode/25/68/9001/9001-1-30120.m4s?bw=3900000'
            },
            {
              id: 120,
              codecid: 13,
              bandwidth: 1414427,
              width: 3840,
              height: 2160,
              baseUrl:
                'https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/25/68/9001/9001-1-100029.m4s?bw=1414427'
            }
          ],
          audio: [
            {
              id: 30280,
              bandwidth: 157729,
              baseUrl:
                'https://upos-sz-mirrorali.bilivideo.com/upgcxcode/25/68/9001/9001-1-30280.m4s?bw=157729'
            }
          ],
          flac: {
            audio: {
              id: 30251,
              bandwidth: 1100000,
              baseUrl:
                'https://upos-sz-mirrorali.bilivideo.com/upgcxcode/25/68/9001/9001-1-30251.m4s?bw=1100000'
            }
          }
        }
      }
    })
  );
  mod.setCurrentMedia('video-playurl', sum, false);

  // 模拟 4.10.21 播放器真实返回形状（注意 orderid=0,3 内含逗号）
  ctx.unsafeWindow = {
    player: {
      getQuality: () => ({ oldA: null, nowA: 0, newA: 0, oldQ: null, nowQ: 120, newQ: 120, realQ: 120 }),
      getMediaInfo: () => ({
        playUrl:
          'https://cn-zjjh-ct-04-06.bilivideo.com/upgcxcode/25/68/9001/9001-1-100029.m4s?bw=1414427&orderid=0,3,' +
          'https://cn-zjjh-ct-04-03.bilivideo.com/upgcxcode/25/68/9001/9001-1-30280.m4s?bw=157729&orderid=0,3',
        videoWidth: 3840,
        videoHeight: 2160
      })
    }
  };
  const snap = mod.readPlayerSnapshot();
  check(
    'orderid=0,3 逗号不破坏 playUrl 双流拆分',
    snap.playStreams.length === 2 &&
      snap.videoFileKey === '9001-1-100029.m4s' &&
      snap.audioFileKey === '9001-1-30280.m4s',
    snap
  );
  check(
    'playStreams 不保留任何查询参数或敏感凭证',
    snap.playStreams.every((p) => !JSON.stringify(p).includes('orderid') && !JSON.stringify(p).includes('?')),
    snap.playStreams
  );
  const live = mod.resolveLiveMedia(mod.stats.current, snap);
  check(
    '跨 CDN 镜像按文件名键准确匹配实播 AV1 而非清单首位 AVC',
    live.codec === 13 && live.kbps === 1414 && live.cdnHost === 'cn-zjjh-ct-04-06' && live.cdnScore === 0,
    live
  );
  check(
    '实播音轨从 30280 文件名与 bw 解析为 192K · 157k（不误报清单最高 Hi-Res）',
    live.audioLabel === '192K · 157k',
    live.audioLabel
  );

  // 字符串 videoDataRate（如 "1414 Kbps [AV1]"）也应正常解析
  ctx.unsafeWindow = {
    player: {
      getQuality: () => ({ realQ: 120 }),
      getMediaInfo: () => ({ videoWidth: 3840, videoHeight: 2160, videoDataRate: '1414 Kbps [AV1]' })
    }
  };
  const snapStr = mod.readPlayerSnapshot();
  check(
    '带单位字符串 videoDataRate 解析出 1414 与 AV1',
    snapStr.kbps === 1414 && snapStr.codec === 13,
    snapStr
  );
}

console.log('\n[36] POST -403 退回保留同源 CSRF、estg*/.cn CDN 评分、live 覆盖 video 状态与 g_qn_desc 兜底');
{
  // (a) POST -403 退回原始参数时仍维持 B 的 csrf，不把 A 的 csrf 发给 B 的 Cookie
  calls.length = 0;
  replies.clear();
  const ctx = makeContext();
  ctx.GM_setValue('b.cookie', B_COOKIE);
  const playviewCalls = [];
  replies.set('https://api.bilibili.com/ogv/player/playview', (rec) => {
    playviewCalls.push(rec);
    if (playviewCalls.length === 1) return { text: JSON.stringify({ code: -403, message: 'reject' }) };
    return { text: JSON.stringify({ code: 0, data: { video_info: { quality: 80 } } }) };
  });
  const api = await loadProxyModule(ctx);
  const r = await api.handleRequest({
    url: 'https://api.bilibili.com/ogv/player/playview?ep_id=101&cid=202&qn=32&csrf=a-csrf',
    method: 'POST',
    body: JSON.stringify({ ep_id: 101, cid: 202, csrf: 'a-csrf' })
  });
  check('POST -403 退回重试成功', r.passthrough === false && playviewCalls.length === 2, {
    passthrough: r.passthrough,
    count: playviewCalls.length
  });
  const retryUrl = new URL(playviewCalls[1].url);
  const retryBody = JSON.parse(playviewCalls[1].data || '{}');
  check(
    '重试 URL 与 body 均保留 B 的 csrf 而非 A 的 csrf',
    retryUrl.searchParams.get('csrf') === 'b-csrf' && retryBody.csrf === 'b-csrf',
    { urlCsrf: retryUrl.searchParams.get('csrf'), bodyCsrf: retryBody.csrf }
  );

  // (b) estgoss / estgcos / estghw 与 .bilivideo.cn 官方 UPOS 域名评分
  const patchMod = await loadPlainModule(makeContext(), 'src/core/patch.js');
  check(
    'upos-sz-estgoss.bilivideo.com 命中 ali (-1)',
    patchMod.scoreCdnUrl('https://upos-sz-estgoss.bilivideo.com/v.m4s', 'ali') === -1
  );
  check(
    'upos-sz-estgcos.bilivideo.com 命中 cos (-1)',
    patchMod.scoreCdnUrl('https://upos-sz-estgcos.bilivideo.com/v.m4s', 'cos') === -1
  );
  check(
    'upos-sz-estghw.bilivideo.com 命中 hw (-1)',
    patchMod.scoreCdnUrl('https://upos-sz-estghw.bilivideo.com/v.m4s', 'hw') === -1
  );
  check(
    'cn-*.bilivideo.cn 识别为官方 UPOS (0)',
    patchMod.scoreCdnUrl('https://cn-hnld-ct-01-17.bilivideo.cn/live.flv', 'auto') === 0
  );

  // (c) g_qn_desc 兜底 liveFormats 与 live 覆盖旧 video 状态
  const liveSum = api.summarize(
    JSON.stringify({
      code: 0,
      data: {
        playurl_info: {
          playurl: {
            g_qn_desc: [{ qn: 10000 }, { qn: 400 }, { qn: 150 }],
            stream: [
              {
                format: [
                  {
                    codec: [
                      {
                        codec_name: 'avc',
                        current_qn: 10000,
                        accept_qn: [],
                        url_info: [{ host: 'https://cn-hnld-ct-01-17.bilivideo.cn' }],
                        base_url: '/live-bvc/test.flv'
                      }
                    ]
                  }
                ]
              }
            ]
          }
        }
      }
    })
  );
  check(
    'accept_qn 为空时回落至 g_qn_desc',
    JSON.stringify(liveSum.formats) === JSON.stringify([10000, 400, 150]),
    liveSum
  );

  const logMod = await loadPlainModule(makeContext(), 'src/core/log.js');
  logMod.setCurrentMedia(
    'video-playurl',
    { quality: 120, videoStreams: [{ id: 120, width: 3840, height: 2160 }], formats: [120] },
    false
  );
  logMod.setCurrentMedia('live-playinfo', liveSum, false);
  check(
    'live-playinfo 允许覆盖此前存在的 video 流记录',
    logMod.stats.current.endpoint === 'live-playinfo' && logMod.stats.current.quality === 10000,
    logMod.stats.current
  );
}

console.log('\n[22] SPA routeChange 身份保留、resolveLiveMedia 兜底与 prefetch 隔离（含 coalesce）');
{
  const bundleRes = await esbuild.build({
    stdin: {
      contents: `
        export { handleRequest, prefetch, resetCache } from './src/core/proxy.js';
        export { setCurrentMedia, clearCurrentMediaIfMismatch, resolveLiveMedia, stats } from './src/core/log.js';
      `,
      resolveDir: ROOT,
      loader: 'js'
    },
    bundle: true,
    format: 'cjs',
    platform: 'neutral',
    target: 'es2022',
    write: false,
    logLevel: 'silent'
  });
  const loadBoth = (ctx) => {
    const mod = { exports: {} };
    vm.runInNewContext(`(function(module, exports){${bundleRes.outputFiles[0].text}})`, ctx)(
      mod,
      mod.exports
    );
    return mod.exports;
  };

  // (a) clearCurrentMediaIfMismatch 保留目标路由、清理跨 BV / 首页 / 分P 冲突
  const ctxA = makeContext();
  const bothA = loadBoth(ctxA);
  bothA.setCurrentMedia(
    'video-playurl',
    { quality: 120, videoStreams: [{ id: 120, width: 3840, height: 2160 }], formats: [120] },
    false,
    'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1NEXT22222&cid=2002'
  );
  check(
    'setCurrentMedia 记录 bvid 与 cid',
    bothA.stats.current.bvid === 'BV1NEXT22222' && bothA.stats.current.cid === '2002',
    bothA.stats.current
  );
  check(
    'routeChange 抵达 BV2 时保留刚到达的 BV2 stats.current',
    bothA.clearCurrentMediaIfMismatch({ path: '/video/BV1NEXT22222', search: '' }) === false &&
      bothA.stats.current !== null
  );
  check(
    '同 BV 多 P 路由 cid 一致时保留 stats.current',
    bothA.clearCurrentMediaIfMismatch({ path: '/video/BV1NEXT22222', search: '?p=2', cid: '2002' }) ===
      false && bothA.stats.current !== null
  );
  check(
    '同 BV 多 P 路由 cid 不一致时清空旧 stats.current',
    bothA.clearCurrentMediaIfMismatch({ path: '/video/BV1NEXT22222', search: '?p=3', cid: '3003' }) ===
      true && bothA.stats.current === null
  );
  bothA.setCurrentMedia(
    'video-playurl',
    { quality: 120, videoStreams: [{ id: 120 }], formats: [120] },
    false,
    'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1NEXT22222&cid=2002'
  );
  check(
    'routeChange 切到 BV3 时清空 BV2 stats.current',
    bothA.clearCurrentMediaIfMismatch({ path: '/video/BV1OTHR33333', search: '' }) === true &&
      bothA.stats.current === null
  );
  bothA.setCurrentMedia(
    'video-playurl',
    { quality: 120, videoStreams: [{ id: 120 }], formats: [120] },
    false,
    'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1OTHR33333&cid=3003'
  );
  check(
    'routeChange 回到首页 / 时清空 stats.current',
    bothA.clearCurrentMediaIfMismatch({ path: '/', search: '' }) === true && bothA.stats.current === null
  );

  // (b) resolveLiveMedia(null, snap) 兜底与空闲返回 null
  check('stats.current 与 snap 均为空时返回 null', bothA.resolveLiveMedia(null, {}) === null);
  const synth = bothA.resolveLiveMedia(null, {
    quality: 120,
    width: 3840,
    height: 2160,
    kbps: 5800,
    cdnHost: 'cn-sccd-ct-02-07',
    cdnScore: 0,
    audioId: 30280,
    audioKbps: 198,
    playStreams: []
  });
  check(
    'stats.current 为空但播放器活跃时兜底合成实时信息',
    synth &&
      synth.endpoint === 'player-snapshot' &&
      synth.quality === 120 &&
      synth.kbps === 5800 &&
      synth.audioLabel === '192K · 198k' &&
      synth.codec === null,
    synth
  );

  // (c) prefetch 不污染 stats.current / stats.proxyOk / stats.cacheServed，且 coalesced 真实请求会正常记录
  calls.length = 0;
  replies.clear();
  const ctxP = makeContext();
  ctxP.GM_setValue('b.cookie', B_COOKIE);
  replies.set('https://api.bilibili.com/x/player/wbi/playurl', () => ({
    text: JSON.stringify({
      code: 0,
      data: {
        quality: 120,
        dash: {
          video: [
            {
              id: 120,
              codecid: 12,
              bandwidth: 8000000,
              width: 3840,
              height: 2160,
              baseUrl: 'https://upos-sz-mirrorali.bilivideo.com/4k.m4s'
            }
          ],
          audio: [{ id: 30280, bandwidth: 192000, baseUrl: 'https://upos-sz-mirrorali.bilivideo.com/a.m4s' }]
        }
      }
    })
  }));
  const bothP = loadBoth(ctxP);
  const pfUrl =
    'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1PFONLY1111&cid=888&qn=127&fnval=4048&fourk=1';
  await bothP.prefetch(pfUrl, 'GET', '', {});
  check(
    '单独 prefetch 完成不写入 stats.current 也不计入 proxyOk / cacheServed',
    bothP.stats.current === null && bothP.stats.proxyOk === 0 && bothP.stats.cacheServed === 0,
    { cur: bothP.stats.current, ok: bothP.stats.proxyOk, cache: bothP.stats.cacheServed }
  );
  // 再次 prefetch 命中缓存，仍不计入 cacheServed 或写入 stats.current
  await bothP.prefetch(pfUrl, 'GET', '', {});
  check(
    'prefetch 命中缓存仍不污染 stats.current / cacheServed',
    bothP.stats.current === null && bothP.stats.cacheServed === 0,
    { cur: bothP.stats.current, cache: bothP.stats.cacheServed }
  );
  // 在途 coalescing：prefetch 先发，真实 req 合并到同一个 Promise 上
  bothP.resetCache();
  const coalUrl =
    'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1COAL222222&cid=999&qn=127&fnval=4048&fourk=1';
  const pPrefetch = bothP.prefetch(coalUrl, 'GET', '', {});
  const pReal = bothP.handleRequest({ url: coalUrl, method: 'GET', headers: {} });
  const [, realRes] = await Promise.all([pPrefetch, pReal]);
  check(
    '真实 req 合并到在途 prefetch 后正常写入 stats.current 与 proxyOk',
    !realRes.passthrough &&
      bothP.stats.proxyOk === 1 &&
      bothP.stats.current &&
      bothP.stats.current.bvid === 'BV1COAL222222' &&
      bothP.stats.current.cid === '999',
    { ok: bothP.stats.proxyOk, cur: bothP.stats.current }
  );
}

console.log('');
if (failed) {
  console.error(`\x1b[31m${failed} 项失败\x1b[0m`);
  process.exit(1);
}
console.log('\x1b[32m全部通过\x1b[0m');
