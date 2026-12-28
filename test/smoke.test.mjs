/**
 * 冒烟测试：不依赖浏览器，验证纯逻辑部分与产物完整性。
 *   node test/smoke.test.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failed = 0;

function check(name, cond, extra) {
  if (cond) {
    console.log(`  \x1b[32m✔\x1b[0m ${name}`);
  } else {
    failed++;
    console.error(`  \x1b[31m✖\x1b[0m ${name}${extra ? '  → ' + extra : ''}`);
  }
}

/** 用 esbuild 就地打包单个模块，再以 data: URL 导入（避开相对 import 与浏览器 API） */
const loadCache = new Map();
async function load(rel) {
  if (loadCache.has(rel)) return loadCache.get(rel);
  const res = await esbuild.build({
    entryPoints: [path.join(ROOT, rel)],
    bundle: true,
    format: 'esm',
    write: false,
    platform: 'neutral',
    target: 'es2022',
    logLevel: 'silent'
  });
  const mod = await import(
    'data:text/javascript;base64,' + Buffer.from(res.outputFiles[0].text, 'utf8').toString('base64')
  );
  loadCache.set(rel, mod);
  return mod;
}

console.log('\n[1] MD5');
{
  const { md5 } = await load('src/core/md5.js');
  const crypto = await import('node:crypto');
  const cases = ['', 'abc', 'w_rid', 'x'.repeat(1000), '中文 abc 🎬'];
  let ok = true;
  for (const c of cases) {
    const ref = crypto.createHash('md5').update(c, 'utf8').digest('hex');
    if (md5(c) !== ref) ok = false;
  }
  check('与 node:crypto 结果一致', ok);
}

console.log('\n[2] mixinKey（公开测试向量）');
{
  const { buildMixinKey, signUrl } = await load('src/core/wbi.js');
  check(
    'img_key/sub_key → mixinKey',
    buildMixinKey('7cd084941338484aae1ad9425b84077c', '4932caff0ff746eab6f01bf08b70ac45') ===
      'ea1db124af3c7062474693fa704f4ff8',
    buildMixinKey('7cd084941338484aae1ad9425b84077c', '4932caff0ff746eab6f01bf08b70ac45')
  );

  const u = signUrl(
    new URL('https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1&cid=2&qn=127'),
    'ea1db124af3c7062474693fa704f4ff8'
  );
  const rid = u.searchParams.get('w_rid');
  const wts = u.searchParams.get('wts');
  check('重签后带 wts/w_rid', !!rid && /^[0-9a-f]{32}$/.test(rid), rid + ' / ' + wts);
  check('原始参数被保留', u.searchParams.get('bvid') === 'BV1' && u.searchParams.get('qn') === '127');

  // 确定性校验：同一参数、同一 wts 必须得到同一个 w_rid
  const u2 = new URL(u.href);
  u2.searchParams.set('wts', wts);
  const { md5 } = await load('src/core/md5.js');
  const expect = md5('bvid=BV1&cid=2&qn=127&wts=' + wts + 'ea1db124af3c7062474693fa704f4ff8');
  check('w_rid 与手算一致', expect === rid, expect + ' != ' + rid);
}

console.log('\n[3] Cookie 工具');
{
  const { sanitizeCookie, parseCookie, backfillDeviceCookies, maskCookie } = await load('src/core/cookie.js');
  const pasted = 'SESSDATA=abc\nDedeUserID=123\nbili_jct=xyz';
  const cleaned = sanitizeCookie(pasted);
  check(
    '换行被规整成分号',
    parseCookie(cleaned).SESSDATA === 'abc' && parseCookie(cleaned).bili_jct === 'xyz',
    cleaned
  );

  const filled = parseCookie(
    backfillDeviceCookies('SESSDATA=abc; DedeUserID=123', 'buvid3=DEV3; SESSDATA=AAC; buvid4=DEV4')
  );
  check('缺失的设备 Cookie 被补齐', filled.buvid3 === 'DEV3' && filled.buvid4 === 'DEV4');
  check('身份 Cookie 不会被 A 覆盖', filled.SESSDATA === 'abc');

  // csrf 与 SESSDATA 成对（findings §13），任何跨账号补齐都是「B 的登录态 + A 的 csrf」。
  // DedeUserID 是可粘贴的普通字段，不足以证明是同一个号，所以干脆一律不补。
  const noMix = parseCookie(
    backfillDeviceCookies('SESSDATA=abc; DedeUserID=123', 'DedeUserID=999; sid=ASID; bili_jct=AJCT')
  );
  check('不会混入 A 的 sid', noMix.sid === undefined, JSON.stringify(noMix));
  check('不会混入 A 的 bili_jct', noMix.bili_jct === undefined, JSON.stringify(noMix));
  const sameId = parseCookie(
    backfillDeviceCookies('SESSDATA=abc; DedeUserID=123', 'DedeUserID=123; bili_jct=AJCT')
  );
  check('即使 DedeUserID 相同也不补 csrf（它可伪造）', sameId.bili_jct === undefined, JSON.stringify(sameId));

  // 下划线别名必须归一，否则它会骗过「缺 csrf 不切号」的守卫却写不进浏览器
  check(
    'bili-jct 别名归一成 bili_jct',
    parseCookie(sanitizeCookie('SESSDATA=a; bili-jct=J')).bili_jct === 'J',
    sanitizeCookie('SESSDATA=a; bili-jct=J')
  );

  const masked = maskCookie('SESSDATA=0123456789abcdefghij; DedeUserID=42');
  check('脱敏不泄露完整 SESSDATA', !masked.includes('0123456789abcdefghij') && masked.includes('42'), masked);
}

console.log('\n[4] Cookie 完整性分级');
{
  const { validateCookie } = await load('src/core/cookie.js');
  const { helperHelp, TIERS } = await load('src/core/cookie-parse.js');

  const none = validateCookie('');
  check('空 Cookie 判定为不可用', none.ok === false && none.problems.length === 1);

  const onlySess = validateCookie('SESSDATA=abc');
  check('只有 SESSDATA 时可用（ok=true）', onlySess.ok === true, JSON.stringify(onlySess.problems));
  check(
    '缺 DedeUserID/bili_jct 归为 warning 而非 problem',
    onlySess.warnings.length === 2,
    JSON.stringify(onlySess.warnings)
  );
  check(
    'warning 文案点明 bili_jct 与番剧相关',
    onlySess.warnings.some((w) => w.includes('番剧')),
    JSON.stringify(onlySess.warnings)
  );
  // 设备字段确实可省：不该再劝用户去存
  check(
    '不再提示补 buvid（实测无影响）',
    !onlySess.warnings.some((w) => w.includes('buvid')),
    JSON.stringify(onlySess.warnings)
  );

  const full = validateCookie('SESSDATA=a; DedeUserID=1; bili_jct=b');
  check(
    '字段齐全时无任何提示（设备字段不再算缺失）',
    full.ok && full.problems.length === 0 && full.warnings.length === 0,
    JSON.stringify(full.warnings)
  );

  const legacy = validateCookie('SESSDATA=a; bili-jct=b; buvid4=d; DedeUserID=9');
  check(
    '兼容 bili-jct（下划线变体）',
    legacy.ok && legacy.warnings.length === 0,
    JSON.stringify(legacy.warnings)
  );

  check('字段表覆盖 SESSDATA 与 bili_jct', !!TIERS.SESSDATA && !!TIERS.bili_jct);
  check('帮助文案提到必需要素', helperHelp().includes('SESSDATA') && helperHelp().includes('bili_jct'));
  // 帮助文案是唯一能告诉用户「设备字段为什么不存」的地方
  check(
    '帮助文案说明了设备字段为什么不存',
    helperHelp().includes('不保存') && helperHelp().includes('buvid3'),
    helperHelp()
  );
  check('帮助文案点明 bili_jct 无法推导', helperHelp().includes('推导'), helperHelp());
}

console.log('\n[5] 端点白名单');
{
  const { resolveEndpoint } = await load('src/core/endpoints.js');
  check('命中 playurl', !!resolveEndpoint('https://api.bilibili.com/x/player/wbi/playurl?bvid=x', 'GET'));
  check('http 拒绝', resolveEndpoint('http://api.bilibili.com/x/player/wbi/playurl', 'GET') === null);
  check(
    'GET 命中新版番剧 playview',
    !!resolveEndpoint('https://api.bilibili.com/ogv/player/playview?ep_id=1', 'GET')
  );
  check(
    'POST 命中旧版番剧 playview',
    !!resolveEndpoint('https://api.bilibili.com/ogv/player/playview?ep_id=1', 'POST')
  );
  check(
    'POST 不能打普通视频 playurl',
    resolveEndpoint('https://api.bilibili.com/x/player/wbi/playurl', 'POST') === null
  );
  check('非白名单主机拒绝', resolveEndpoint('https://evil.com/x/player/wbi/playurl', 'GET') === null);
  check(
    '路径不完全匹配时拒绝',
    resolveEndpoint('https://api.bilibili.com/x/player/wbi/playurlXXX', 'GET') === null
  );
  check(
    '导航接口不属于代理表',
    resolveEndpoint('https://api.bilibili.com/x/web-interface/nav', 'GET') === null
  );
}

console.log('\n[6] 会员字段补丁');
{
  const { patchVipFlags } = await load('src/core/patch.js');
  const o = { data: { user: { vipStatus: 0, vipType: 0, vip: { status: 0, type: 0 } }, login_mid: 7 } };
  patchVipFlags(o);
  check('vipStatus -> 1', o.data.user.vipStatus === 1);
  check('vip.type -> 2', o.data.user.vip.type === 2);
  check('身份字段 login_mid 不受影响', o.data.login_mid === 7);
}

console.log('\n[7] 区域形态改写');
{
  const { patchRegion, REGION_MODES } = await load('src/core/region.js');
  const o = {
    data: {
      ip_region: 'CN',
      rights: { area_limit: 1194, ban_area_show: 1, can_watch: 0 },
      areas: [{ id: 2, name: '日本' }],
      login_mid: 5
    }
  };
  const n = patchRegion(o, 'hkmo');
  check('ip_region 被改为 HK', o.data.ip_region === 'HK', o.data.ip_region);
  check('area_limit 归零', o.data.rights.area_limit === 0);
  check('ban_area_show 归零', o.data.rights.ban_area_show === 0);
  check('can_watch 置 1', o.data.rights.can_watch === 1);
  check(
    'areas 补上目标区域',
    o.data.areas.some((a) => a.name === '港澳台')
  );
  check('身份字段 login_mid 不受影响', o.data.login_mid === 5);
  check('有字段被改动', n > 0, n);

  const before = JSON.stringify(o.data);
  patchRegion(o, 'off');
  check('off 模式完全不干预', JSON.stringify(o.data) === before);

  check(
    '模式表完整',
    ['off', 'hkmo', 'tw', 'cn'].every((k) => REGION_MODES[k])
  );
}

console.log('\n[7b] 死导出清理：留着只会让人以为「改这份就够了」');
{
  // 这些注释里点名了被删的函数名，是有意留的说明。断言必须只看真正的声明，
  // 否则「解释为什么删」的注释本身会把测试顶红。
  const declaredIn = (file) => {
    const s = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const noComments = s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    return noComments;
  };
  const decl = (file, name) =>
    new RegExp('(export\\s+)?(async\\s+)?function\\s+' + name + '\\b').test(declaredIn(file));

  const dead = [
    ['src/core/session.js', 'mixinKeyStatus', '面板改走日志/诊断，不再调用'],
    ['src/core/browser-cookie.js', 'browserAccountMid', '身份识别改用 nav 的 mid，不依赖 HttpOnly'],
    ['src/core/browser-cookie.js', 'listBrowserCookies', '只被 browserAccountMid 用，跟着一起死'],
    ['src/core/bus.js', 'notifyReady', '握手方向是单向的，钩子从不监听 ready'],
    ['src/core/store.js', 'setCacheTtl', '界面上没有这个控件，看着可调其实调不了'],
    ['src/core/region.js', 'describeMode', '没有任何界面用到'],
    ['src/core/region.js', 'patchSsRegion', '钩子里有独立副本，这份从未被调用'],
    ['src/core/transport.js', 'headerValue', '没有任何模块使用响应头解析']
  ];
  for (const [file, name, why] of dead) {
    check(`${file} 已删除 ${name}（${why}）`, !decl(file, name), name);
  }
  // clearConfirm 是文案不是函数，单独查
  check(
    'text.js 已删除 clearConfirm（清空按钮没有确认步骤）',
    !/^\s*clearConfirm\s*:/m.test(declaredIn('src/core/text.js'))
  );

  // 共享单一事实源：主世界钩子经 esbuild 直接复用 src/shared/vip.js 与 src/shared/region.js，不再手写双份副本。
  const hook = fs.readFileSync(path.join(ROOT, 'src/injected/hook.js'), 'utf8');
  const region = fs.readFileSync(path.join(ROOT, 'src/core/region.js'), 'utf8');
  check('hook.js 直接复用 src/shared/vip.js', /\.\.\/shared\/vip\.js/.test(hook));
  check('hook.js 直接复用 src/shared/region.js', /\.\.\/shared\/region\.js/.test(hook));
  check('region.js 指向共享实现 src/shared/region.js', /\.\.\/shared\/region\.js/.test(region));
}

console.log('\n[8] 钩子源码与自检协议');
{
  const hook = fs.readFileSync(path.join(ROOT, 'src/injected/hook.js'), 'utf8');
  check('占位符存在且唯一', hook.split('__BILI_VIP_CFG__').length - 1 === 1);

  check('钩子响应 ping', /d\.type === 'ping'/.test(hook));
  check('回的是 pong', /type: 'pong'/.test(hook));
  const bus = fs.readFileSync(path.join(ROOT, 'src/core/bus.js'), 'utf8');
  const panel = fs.readFileSync(path.join(ROOT, 'src/ui/panel.js'), 'utf8');
  for (const f of ['intercepted', 'playinfoHooked', 'playinfoHidden']) {
    check(`自检字段 ${f} 在钩子里有定义`, new RegExp('\\b' + f + ':').test(hook), f);
    check(`自检字段 ${f} 被面板读出来`, panel.includes('sc.' + f), f);
  }
  check('bus 会存下钩子回的状态', /case 'pong'/.test(bus) && /hookSelfCheck = d\.state/.test(bus));
  check(
    'bus 提供 pingHook 与 getHookSelfCheck',
    /export function pingHook/.test(bus) && /export function getHookSelfCheck/.test(bus)
  );
  check('计数挂在 callSandbox 的投递处', /payload\.token = token;[\s\S]{0,200}?intercepted\+\+/.test(hook));
  check('__playinfo__ 装成功后置位', /playinfoHooked = true/.test(hook));
  check('playinfoHidden 要求访问器已装上', /playinfoHidden: playinfoHooked && hidden/.test(hook));
  let bundled = '';
  try {
    bundled = (
      await esbuild.build({
        entryPoints: [path.join(ROOT, 'src/injected/hook.js')],
        bundle: true,
        format: 'iife',
        minify: true,
        write: false
      })
    ).outputFiles[0].text;
  } catch (e) {
    console.error(e.message);
  }
  check(
    '钩子模块可独立打包且保留唯一占位符',
    bundled.length > 0 && bundled.split('__BILI_VIP_CFG__').length - 1 === 1
  );
}

console.log('\n[9] 构建产物');
{
  const distPath = path.join(ROOT, 'dist/bili-toolkit.user.js');
  if (!fs.existsSync(distPath)) {
    const { execFileSync } = await import('node:child_process');
    execFileSync(process.execPath, ['build.mjs'], { cwd: ROOT, stdio: 'ignore' });
  }
  const dist = fs.readFileSync(distPath, 'utf8');
  check('userscript 头在最前面', dist.startsWith('// ==UserScript=='));
  check(
    '元数据头全局唯一（正文无重复模板）',
    dist.indexOf('// ==UserScript==') === dist.lastIndexOf('// ==UserScript==')
  );
  check('包含 @icon 图标声明', dist.includes('// @icon'));
  check('run-at document-start', dist.includes('@run-at       document-start'));
  // 钩子源码是以字符串形式内联的，占位符必须原样保留在产物里，由 inject.js 在运行时替换
  check('钩子源码已内联（占位符保留待运行时替换）', dist.includes('__BILI_VIP_CFG__'));
  check('内联配置已序列化进代码', dist.includes('"sandboxEntries"') || dist.includes('sandboxEntries'));
  check('包含 wbi mixin 表', dist.includes('MIXIN_KEY_ENC_TAB') || dist.includes('46,47,18,2,53'));
  check(
    '样式表已构建期压缩且保留 @@ 占位符',
    (dist.includes('replaceAll("@@"') || dist.includes("replaceAll('@@'")) &&
      dist.includes('@keyframes @@-pulse')
  );
  check('产物无冗余 @__PURE__ 注解', !dist.includes('/* @__PURE__ */'));
  check('产物不含 uqr 内部注释', !dist.includes('-- Private helper methods'));
  check('产物可再次解析', (await esbuild.transform(dist, { loader: 'js' })).code.length > 0);
}

console.log('\n[10] 菜单命令注册与符号完整性');
{
  const registered = [];
  const ctx = {
    GM_registerMenuCommand: (name, fn) => registered.push({ name, fn }),
    GM_notification: () => {},
    GM_getValue: () => null,
    GM_setValue: () => {},
    GM_deleteValue: () => {},
    GM_xmlhttpRequest: () => {},
    navigator: { clipboard: { readText: async () => '' } },
    document: {
      createElement: () => ({ appendChild: () => {}, querySelector: () => null }),
      getElementById: () => null,
      head: null,
      body: null,
      documentElement: null
    },
    window: {},
    postMessage: () => {},
    location: { href: 'https://www.bilibili.com/', reload() {} },
    console: { log() {}, error() {}, warn() {}, info() {}, debug() {} }
  };
  ctx.window = ctx;

  const res = await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/ui/menu.js')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'neutral',
    target: 'es2022',
    logLevel: 'silent'
  });
  const vm = await import('node:vm');
  vm.createContext(ctx);
  vm.runInContext(
    `(function(){ const module = {exports:{}}; const exports = module.exports;\n${res.outputFiles[0].text}\n;return module.exports; })().registerMenus();`,
    ctx
  );
  check('9 项菜单命令全部成功注册', registered.length === 9, registered.length);
  check(
    '所有菜单回调均为有效函数（无未定义符号缺失）',
    registered.every((m) => typeof m.fn === 'function')
  );

  // 真实调用测试：确保 handler 内部没有未绑定的自由变量或方法名写错（ReferenceError / TypeError）
  const runtimeErrors = [];
  for (const m of registered) {
    try {
      await m.fn();
    } catch (e) {
      if (
        e instanceof ReferenceError ||
        e instanceof TypeError ||
        /is not defined|is not a function/.test(String(e))
      ) {
        runtimeErrors.push(m.name + ': ' + e.message);
      }
    }
  }
  check(
    '所有菜单回调执行时无未定义符号或方法错误 (ReferenceError / TypeError)',
    runtimeErrors.length === 0,
    runtimeErrors
  );
}

console.log('\n[11] 编码偏好重排');
{
  const { reorderStreams, patchJsonText } = await load('src/core/patch.js');
  const rawJson = JSON.stringify({
    data: {
      dash: {
        video: [
          { id: 125, codecid: 12 },
          { id: 120, codecid: 7 },
          { id: 120, codecid: 12 },
          { id: 112, codecid: 7 },
          { id: 112, codecid: 12 },
          { id: 112, codecid: 13 }
        ]
      }
    }
  });

  // 1) 全部开关关闭且 codec='auto' 时，零解析直接返回原字符串（字节级完全相等）
  const unmutated = patchJsonText(rawJson, { patchVip: false, region: 'off', codec: 'auto' });
  check('默认且无干预时直接原样返回（字节级相等）', unmutated === rawJson);

  // 2) 多分辨率分组：分辨率首次出现顺序保持不变，各组内按偏好编码排序
  const mockJson = JSON.parse(rawJson);
  reorderStreams(mockJson, 'av1');
  const vList = mockJson.data.dash.video;
  check(
    '分辨率 125/120/112 原始顺序保持不变',
    vList[0].id === 125 && vList[1].id === 120 && vList[3].id === 112
  );
  check('125 档位仅有 HEVC 时保持原样', vList[0].codecid === 12);
  check('120 档位优先排入 HEVC（无 AV1 时回退）', vList[1].codecid === 12 && vList[2].codecid === 7);
  check('112 档位优先排入 AV1', vList[3].codecid === 13 && vList[4].codecid === 12 && vList[5].codecid === 7);

  // 3) 优先 HEVC
  const mockHevc = JSON.parse(rawJson);
  reorderStreams(mockHevc, 'hevc');
  check('优先 HEVC 时 112 档位首选 HEVC 编码', mockHevc.data.dash.video[3].codecid === 12);

  // 4) 兼容 AVC
  const patched = JSON.parse(patchJsonText(rawJson, { codec: 'avc' }));
  check('兼容 AVC 时 112 档位首选 AVC 编码', patched.data.dash.video[3].codecid === 7);
  // 5) 音频流重排：即便 patchVip=false 且 codec='auto' 也不会被短路跳过
  const audioJson = JSON.stringify({
    data: {
      dash: {
        video: [{ id: 120, codecid: 7 }],
        audio: [
          { id: 30232, bandwidth: 90044 },
          { id: 30216, bandwidth: 65703 },
          { id: 30280, bandwidth: 174668 }
        ]
      }
    }
  });
  const audioPatched = JSON.parse(
    patchJsonText(audioJson, { patchVip: false, region: 'off', codec: 'auto' })
  );
  const aList = audioPatched.data.dash.audio;
  check(
    '音频流按带宽降序排列 (30280 192k 优先)',
    aList[0].id === 30280 && aList[1].id === 30232 && aList[2].id === 30216
  );

  // 6) 官源 CDN 优选：将 PCDN / MCDN 降权到备选末尾
  const { reorderCdnUrls } = await load('src/core/patch.js');
  const cdnRaw = JSON.stringify({
    data: {
      dash: {
        video: [
          {
            id: 120,
            codecid: 12,
            baseUrl: 'https://xy123x45.mcdn.bilivideo.cn:4480/v1/stream.m4s',
            backupUrl: [
              'https://p1.szbdyd.com/v1/stream.m4s',
              'https://upos-sz-mirrorcos.bilivideo.com/v1/stream.m4s'
            ]
          }
        ]
      }
    }
  });
  const cdnPatched = JSON.parse(
    patchJsonText(cdnRaw, { patchVip: false, region: 'off', codec: 'auto', preferCdn: true })
  );
  const v0 = cdnPatched.data.dash.video[0];
  check(
    '官源 UPOS 镜像节点被提至 baseUrl',
    v0.baseUrl.includes('upos-sz-mirrorcos.bilivideo.com'),
    v0.baseUrl
  );
  check(
    'PCDN/MCDN 被降权至 backupUrl',
    v0.backupUrl.every((u) => u.includes('mcdn') || u.includes('szbdyd')),
    v0.backupUrl
  );
  check(
    '未开启 preferCdn 时不改动原有 CDN 顺序',
    JSON.parse(
      patchJsonText(cdnRaw, { patchVip: false, region: 'off', codec: 'auto', preferCdn: false })
    ).data.dash.video[0].baseUrl.includes('mcdn')
  );
  check('reorderCdnUrls 返回调整计数', reorderCdnUrls(JSON.parse(cdnRaw)) === 1);
}
console.log('\n[12] 扫码登录凭据提取与矢量二维码');
{
  const { extractCookies } = await load('src/core/qr-login.js');
  const crossUrl =
    'https://passport.biligame.com/crossDomain?DedeUserID=123456&DedeUserID__ckMd5=abc&Expires=175000&SESSDATA=sess-qr&bili_jct=jct-qr';
  const headers = 'set-cookie: sid=sid-qr; path=/\r\nset-cookie: buvid3=dev3; path=/';
  const extracted = extractCookies(crossUrl, headers);
  check('从 crossDomain URL 中提取 SESSDATA', extracted.includes('SESSDATA=sess-qr'), extracted);
  check('从 URL 提取 bili_jct', extracted.includes('bili_jct=jct-qr'), extracted);
  check('从 URL 提取 DedeUserID', extracted.includes('DedeUserID=123456'), extracted);
  check(
    '不从响应头存入临时 sid 或设备字段',
    !extracted.includes('sid=') && !extracted.includes('buvid3='),
    extracted
  );

  const { renderSVG } = await import('uqr');
  const svg = renderSVG('https://passport.bilibili.com/test');
  check('uqr 输出有效 SVG 矢量代码', svg.startsWith('<svg') && svg.includes('viewBox'), svg.slice(0, 50));
}

console.log('\n[13] CHANGELOG 版本条目解析');
{
  const { extractChangelog } = await import('../tools/extract-changelog.mjs');
  const sample = [
    '# Changelog',
    '',
    '## [v1.1.0] - 2026-10-12',
    '',
    '- 条目 1',
    '- 条目 2',
    '',
    '## [v1.0.5] - 2026-10-10',
    '',
    '- 旧条目'
  ].join('\n');
  const extracted = extractChangelog('v1.1.0', sample);
  check(
    '正确提取指定版本的更新说明',
    extracted.includes('条目 1') && !extracted.includes('旧条目'),
    extracted
  );
  const byCleanVer = extractChangelog('1.1.0', sample);
  check('支持无 v 前缀匹配', byCleanVer.includes('条目 2'), byCleanVer);
}

console.log('\n[14] 加密备份导出与解密往返');
{
  const { encryptBackup, decryptBackup } = await load('src/core/backup.js');
  const sample = {
    exportedAt: 12345,
    accounts: [{ cookie: 'SESSDATA=abc; bili_jct=xyz', label: 'VIP' }],
    settings: { preferCdn: true }
  };
  const enc = await encryptBackup(sample, 'pass-1234');
  check('密文不含明文凭据', !enc.includes('SESSDATA=abc') && enc.includes('bili-toolkit-backup'));
  const dec = await decryptBackup(enc, 'pass-1234');
  check(
    '正确口令无损还原账号与设置',
    dec.accounts[0].cookie === 'SESSDATA=abc; bili_jct=xyz' && dec.settings.preferCdn === true
  );
  let wrongPwdFailed = false;
  try {
    await decryptBackup(enc, 'wrong-pass');
  } catch {
    wrongPwdFailed = true;
  }
  check('错误口令明确拒绝解密', wrongPwdFailed);
}

console.log('\n[14] 面板必须把「锁定借用源无权益」的警告渲染出来');
{
  // resolveBorrow 用 reason 带回原因，但若面板不渲染，用户仍然只看到「画质没变」。
  const panel = fs.readFileSync(path.join(ROOT, 'src/ui/panel.js'), 'utf8');
  const text = fs.readFileSync(path.join(ROOT, 'src/core/text.js'), 'utf8');
  const accounts = fs.readFileSync(path.join(ROOT, 'src/core/accounts.js'), 'utf8');

  check(
    'resolveBorrow 的 manual 分支带出无权益原因',
    /borrowLockedNoVip/.test(accounts) && /borrowLockedInvalid/.test(accounts)
  );
  check('文案已收进 text.js', /borrowLockedNoVip/.test(text) && /borrowLockedInvalid/.test(text));
  check(
    '面板在 manual 模式下渲染 borrowReason',
    /borrowMode === 'manual' && o\.borrowReason/.test(panel),
    'panel.js 必须读 o.borrowReason'
  );
  check('警告用 warn 样式（不是普通提示）', /banner warn[\s\S]{0,80}borrowReason/.test(panel));
}

console.log('\n[15] 面板挂载在 document-start 拿不到挂载点时绝不能抛错');
{
  /*
   * 真实缺陷（已修）：@run-at document-start 时 body / head / documentElement 可能同时为 null，
   * 原 mountPanel() 直接 `(document.body || document.documentElement).appendChild(root)` →
   * TypeError，而 boot() 里 mountPanel() 之后的 registerMenus() / store.onChange() 全部不执行，
   * 表现为「面板与悬浮窗彻底不出现，刷新一次又好了」。
   *
   * 这里用最小 DOM stub **真的调用** mountPanel()，而不是 grep 源码 ——
   * grep 类断言在功能坏掉时依然会通过。
   */
  function makeEl(tag) {
    const e = {
      tagName: String(tag).toUpperCase(),
      id: '',
      className: '',
      textContent: '',
      innerHTML: '',
      style: { cssText: '', background: '', display: '' },
      dataset: {},
      children: [],
      childNodes: [],
      isConnected: false,
      parentElement: null,
      title: '',
      src: '',
      type: '',
      value: '',
      checked: false,
      classList: {
        _s: new Set(),
        add(c) {
          this._s.add(c);
        },
        remove(c) {
          this._s.delete(c);
        },
        toggle(c, f) {
          if (f === undefined) this._s.has(c) ? this._s.delete(c) : this._s.add(c);
          else f ? this._s.add(c) : this._s.delete(c);
        },
        contains(c) {
          return this._s.has(c);
        }
      },
      appendChild(c) {
        c.parentElement = this;
        c.isConnected = this.isConnected;
        this.children.push(c);
        this.childNodes.push(c);
        return c;
      },
      append(...cs) {
        for (const c of cs) this.appendChild(c);
      },
      prepend(...cs) {
        for (const c of cs.reverse()) {
          c.parentElement = this;
          this.children.unshift(c);
          this.childNodes.unshift(c);
        }
      },
      insertBefore(c) {
        c.parentElement = this;
        this.children.unshift(c);
        this.childNodes.unshift(c);
        return c;
      },
      removeChild(c) {
        this.children = this.children.filter((x) => x !== c);
        return c;
      },
      remove() {
        if (this.parentElement)
          this.parentElement.children = this.parentElement.children.filter((x) => x !== this);
        this.isConnected = false;
      },
      setAttribute(k, v) {
        this[k] = v;
      },
      getAttribute(k) {
        return this[k];
      },
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {
        return true;
      },
      querySelector() {
        return makeEl('div');
      },
      querySelectorAll() {
        return [];
      },
      getBoundingClientRect() {
        return { x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 };
      },
      contains() {
        return false;
      },
      focus() {},
      click() {},
      scrollIntoView() {}
    };
    return e;
  }

  const doc = {
    head: null,
    body: null,
    documentElement: null,
    readyState: 'loading',
    createElement: (t) => makeEl(t),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
    activeElement: null
  };

  const saved = {
    document: globalThis.document,
    window: globalThis.window,
    location: globalThis.location,
    sessionStorage: globalThis.sessionStorage,
    setInterval: globalThis.setInterval,
    setTimeout: globalThis.setTimeout,
    GM_getValue: globalThis.GM_getValue,
    GM_setValue: globalThis.GM_setValue,
    GM_addValueChangeListener: globalThis.GM_addValueChangeListener,
    GM_removeValueChangeListener: globalThis.GM_removeValueChangeListener,
    GM_xmlhttpRequest: globalThis.GM_xmlhttpRequest,
    GM_cookie: globalThis.GM_cookie,
    GM_setCookie: globalThis.GM_setCookie,
    GM_info: globalThis.GM_info
  };

  globalThis.document = doc;
  globalThis.window = {
    postMessage() {},
    trustedTypes: undefined,
    addEventListener() {},
    location: { href: 'https://www.bilibili.com/video/BV1x/', pathname: '/video/BV1x/' }
  };
  globalThis.location = globalThis.window.location;
  globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  globalThis.setInterval = () => 1;
  globalThis.setTimeout = () => 1;
  globalThis.GM_getValue = (k, d) => d;
  globalThis.GM_setValue = () => {};
  globalThis.GM_addValueChangeListener = () => 1;
  globalThis.GM_removeValueChangeListener = () => {};
  globalThis.GM_xmlhttpRequest = () => {};
  globalThis.GM_cookie = { list: () => [], set: () => {}, delete: () => {} };
  globalThis.GM_setCookie = () => {};
  globalThis.GM_info = { script: { version: 'test' } };

  let panelMod = null;
  let loadErr = '';
  try {
    const res = await esbuild.build({
      entryPoints: [path.join(ROOT, 'src/ui/panel.js')],
      bundle: true,
      format: 'esm',
      write: false,
      platform: 'neutral',
      target: 'es2022',
      logLevel: 'silent'
    });
    panelMod = await import(
      'data:text/javascript;base64,' + Buffer.from(res.outputFiles[0].text, 'utf8').toString('base64')
    );
  } catch (e) {
    loadErr = String((e && e.message) || e);
  }

  if (!panelMod) {
    check('panel.js 可在最小 DOM stub 下加载', false, loadErr);
  } else {
    // 1) 三个挂载点全为 null：必须返回 false，绝不抛错
    let nullHostThrew = '';
    let nullHostRet;
    try {
      nullHostRet = panelMod.mountPanel();
    } catch (e) {
      nullHostThrew = String((e && e.message) || e);
    }
    check('挂载点全为 null 时不抛错（否则 boot() 后半段全废）', nullHostThrew === '', nullHostThrew);
    check('挂载点全为 null 时返回 false，交给调用方重试', nullHostRet === false, String(nullHostRet));

    // 2) body 出现后重试必须成功
    doc.body = makeEl('body');
    doc.body.isConnected = true;
    doc.documentElement = doc.body;
    doc.head = makeEl('head');
    doc.head.isConnected = true;

    let retryThrew = '';
    let retryRet;
    try {
      retryRet = panelMod.mountPanel();
    } catch (e) {
      retryThrew = String((e && e.message) || e);
    }
    check('body 就绪后重试成功挂载', retryThrew === '' && retryRet === true, retryThrew || String(retryRet));

    // 3) 重复调用幂等
    let dupThrew = '';
    let dupRet;
    try {
      dupRet = panelMod.mountPanel();
    } catch (e) {
      dupThrew = String((e && e.message) || e);
    }
    check('重复挂载幂等，不产生第二个根节点', dupThrew === '' && dupRet === true, dupThrew);

    // 4) 挂载后的常规入口不能因新增的守卫而抛错
    let afterThrew = '';
    try {
      panelMod.refreshPanel();
      panelMod.openPanel();
    } catch (e) {
      afterThrew = String((e && e.message) || e);
    }
    check('挂载后 refreshPanel / openPanel 正常', afterThrew === '', afterThrew);
  }

  // 还原全局，避免污染后续测试
  globalThis.document = saved.document;
  globalThis.window = saved.window;
  globalThis.location = saved.location;
  globalThis.sessionStorage = saved.sessionStorage;
  globalThis.setInterval = saved.setInterval;
  globalThis.setTimeout = saved.setTimeout;
  globalThis.GM_getValue = saved.GM_getValue;
  globalThis.GM_setValue = saved.GM_setValue;
  globalThis.GM_addValueChangeListener = saved.GM_addValueChangeListener;
  globalThis.GM_removeValueChangeListener = saved.GM_removeValueChangeListener;
  globalThis.GM_xmlhttpRequest = saved.GM_xmlhttpRequest;
  globalThis.GM_cookie = saved.GM_cookie;
  globalThis.GM_setCookie = saved.GM_setCookie;
  globalThis.GM_info = saved.GM_info;
}

console.log('');
if (failed) {
  console.error(`\x1b[31m${failed} 项失败\x1b[0m`);
  process.exit(1);
}
console.log('\x1b[32m全部通过\x1b[0m');
