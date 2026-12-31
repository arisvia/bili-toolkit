/**
 * 多账号池测试：池的形状、迁移、借用来源的自动解析、切换时的字段整组替换。
 *   node test/accounts.test.mjs
 */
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

/* ---------------- mock 沙箱 ---------------- */

// 账号池里存的应该是「最小字段集」：只有身份字段，没有设备字段。
// 设备字段属于浏览器这台设备，不属于任何账号（实测见 findings §16）。
const A_COOKIE = 'SESSDATA=a-sess; DedeUserID=111; bili_jct=a-csrf; sid=a-sid';
const B_COOKIE = 'SESSDATA=b-sess; DedeUserID=222; bili_jct=b-csrf; sid=b-sid';
/** 带设备字段的账号（从 DevTools 原样粘贴会是这样），用来验证切号不会误删设备字段 */
const B_WITH_DEVICE = B_COOKIE + '; buvid3=b-dev3; buvid4=b-dev4; bili_ticket=b-ticket';

/** 浏览器里当前真实存在的 Cookie（GM.cookie.set 会写进来） */
function makeContext(seed = {}) {
  const storeMap = new Map(Object.entries(seed));
  const browserCookies = new Map();

  const ctx = {
    console: { log() {}, info() {}, warn() {}, error() {}, debug() {} },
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
    document: { cookie: 'buvid3=page-dev3; DedeUserID=111' },
    location: { href: 'https://www.bilibili.com/video/BV1', reload() {} },

    GM_getValue: (k, d) => (storeMap.has(k) ? storeMap.get(k) : d),
    GM_setValue: (k, v) => storeMap.set(k, v),
    GM_deleteValue: (k) => storeMap.delete(k),
    GM_setCookie: (str, details, cb) => {
      const [pair] = String(str).split(';');
      const i = pair.indexOf('=');
      browserCookies.set(pair.slice(0, i).trim(), {
        value: pair.slice(i + 1).trim(),
        domain: (details && details.domain) || ''
      });
      if (cb) cb();
    },
    GM: {
      cookie: {
        set(details, cb) {
          browserCookies.set(details.name, {
            value: details.value,
            domain: details.domain,
            httpOnly: !!details.httpOnly,
            expirationDate: details.expirationDate
          });
          if (cb) cb();
        },
        delete(details, cb) {
          browserCookies.delete(details.name);
          if (cb) cb();
        },
        list(details, cb) {
          cb(
            [...browserCookies].map(([name, v]) => ({ name, value: v.value, domain: v.domain })),
            null
          );
        }
      }
    },
    GM_xmlhttpRequest: () => {},
    window: null,
    globalThis: null
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  ctx.window.postMessage = () => {};
  ctx.window.addEventListener = () => {};
  ctx.__store = storeMap;
  ctx.__browserCookies = browserCookies;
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
  // 放进函数作用域：同一 ctx 里要能反复 load 不同模块，
  // 否则第二个模块的 `const module` 会与第一个撞出语法错误
  vm.runInContext(
    `globalThis.__api = (function(){ const module = {exports:{}}; const exports = module.exports;\n${res.outputFiles[0].text}\n;return module.exports; })();`,
    ctx,
    { filename: rel.replace(/[\\/]/g, '_') + '.cjs' }
  );
  return ctx.__api;
}

function seedPool(accounts, extra = {}) {
  return { 'b.accounts': { v: 1, accounts, ...extra } };
}

function acc(id, cookie, over = {}) {
  return {
    id,
    cookie,
    mid: '',
    uname: '',
    vipStatus: 0,
    vipType: 0,
    checkedAt: Date.now(),
    addedAt: Date.now(),
    ...over
  };
}

/* ---------------- 用例 ---------------- */

console.log('\n[1] 账号池基本形状与旧数据迁移');
{
  const ctx = makeContext({
    'b.cookie': A_COOKIE,
    'b.lastAccount': { mid: '111', uname: 'A', vipStatus: 1, vipType: 2, at: 1000 }
  });
  const api = await load('src/core/accounts.js', ctx);
  const list = api.list();
  check('旧单账号被收编进池子', list.length === 1, list.length);
  check('昵称与会员状态都带过来了', list[0].uname === 'A' && list[0].vipStatus === 1, list[0]);
  check('探测时间沿用旧的（不重复发 nav）', list[0].checkedAt === 1000, list[0].checkedAt);
  check('没有丢 mid', list[0].mid === '111', list[0].mid);
  check('池子落盘了', !!ctx.__store.get('b.accounts'));

  // 空池不应反复触发迁移读旧键
  const ctx2 = makeContext({});
  const api2 = await load('src/core/accounts.js', ctx2);
  check('无旧数据时池子为空', api2.list().length === 0);
  check('无旧数据时不写空池（避免首屏 GM 存储未就绪时覆盖真实账号池）', !ctx2.__store.has('b.accounts'));
}

console.log('\n[2] 重复粘贴同一账号不会产生第二条');
{
  const ctx = makeContext();
  const api = await load('src/core/accounts.js', ctx);
  const r1 = api.addAccount(A_COOKIE);
  const r2 = api.addAccount(A_COOKIE);
  check('第一次是新增', r1.isNew === true && r1.ok);
  check('第二次识别为已有', r2.isNew === false && r2.ok);
  check('id 相同（同一 SESSDATA）', r1.id === r2.id, [r1.id, r2.id]);
  check('池里仍然只有一个', api.list().length === 1);
  check('id 不含 SESSDATA 内容', !r1.id.includes('a-sess') && r1.id.length <= 8, r1.id);

  check('缺 SESSDATA 的 Cookie 被拒', api.addAccount('buvid3=x; DedeUserID=9').reason === 'noSessdata');
  check('空输入被拒', api.addAccount('').reason === 'empty');
}

console.log('\n[3] 借用来源：当前号有会员就用自己的');
{
  const ctx = makeContext();
  const api = await load('src/core/accounts.js', ctx);
  const a = api.addAccount(A_COOKIE);
  const b = api.addAccount(B_COOKIE);
  api.markProbed(a.id, { mid: '111', uname: 'A', vipStatus: 1, vipType: 2 });
  api.markProbed(b.id, { mid: '222', uname: 'B', vipStatus: 1, vipType: 2 });
  api.setActiveId(a.id);
  const r = api.resolveBorrow();
  check('借的是当前登录号', r.account.id === a.id, r.account.id);
  check('模式为自动', r.mode === 'auto');
}

console.log('\n[4] 切到无权益号时自动借用有权益号（核心诉求）');
{
  const ctx = makeContext();
  const api = await load('src/core/accounts.js', ctx);
  const a = api.addAccount(A_COOKIE);
  const b = api.addAccount(B_COOKIE);
  api.markProbed(a.id, { mid: '111', uname: 'A', vipStatus: 0 });
  api.markProbed(b.id, { mid: '222', uname: 'B', vipStatus: 1 });
  api.setActiveId(a.id);

  const r = api.resolveBorrow();
  check('借到了有大会员的号', r.account.id === b.id, r.account.id);
  check('且不是当前登录号', r.account.id !== a.id);
  check('给出了可解释的原因', r.reason.length > 0, r.reason);
  check('borrowCookie 返回的是 B 的 Cookie', api.borrowCookie() === B_COOKIE);

  const active = api.activeAccount();
  check('当前身份仍然是 A（互动归属不变）', active.id === a.id);
}

console.log('\n[5] 手动指定借用来源优先于自动');
{
  const ctx = makeContext();
  const api = await load('src/core/accounts.js', ctx);
  const a = api.addAccount(A_COOKIE);
  const b = api.addAccount(B_COOKIE);
  api.markProbed(a.id, { mid: '111', uname: 'A', vipStatus: 1 });
  api.markProbed(b.id, { mid: '222', uname: 'B', vipStatus: 0 });
  api.setActiveId(a.id);

  api.setBorrowId(b.id);
  const manual = api.resolveBorrow();
  check('手动指定生效（哪怕它没会员）', manual.mode === 'manual' && manual.account.id === b.id, manual);

  api.setBorrowId(null);
  const auto = api.resolveBorrow();
  check('清空后恢复自动，回到有会员的号', auto.mode === 'auto' && auto.account.id === a.id, auto);
}

console.log('\n[6] 池内都没有大会员时不乱挑');
{
  const ctx = makeContext();
  const api = await load('src/core/accounts.js', ctx);
  const a = api.addAccount(A_COOKIE);
  const b = api.addAccount(B_COOKIE);
  api.markProbed(a.id, { mid: '111', uname: 'A', vipStatus: 0 });
  api.markProbed(b.id, { mid: '222', uname: 'B', vipStatus: 0 });
  api.setActiveId(b.id);
  const r = api.resolveBorrow();
  check('退回用自己的', r.account.id === b.id && r.mode === 'self', r);
  check('说明原因', r.reason.includes('没有大会员'), r.reason);

  // 未探测过的号不算「确认没有会员」，但也不能凭空被选中
  const ctx2 = makeContext();
  const api2 = await load('src/core/accounts.js', ctx2);
  const a2 = api2.addAccount(A_COOKIE);
  const b2 = api2.addAccount(B_COOKIE);
  api2.markProbed(a2.id, { mid: '111', uname: 'A', vipStatus: 0 });
  api2.setActiveId(a2.id);
  const r2 = api2.resolveBorrow();
  check('未探测的号不会被当成借用源', r2.account.id === a2.id, r2.account.id);
}

console.log('\n[7] 池结构自愈：悬空 id、无 SESSDATA 条目');
{
  const ctx = makeContext(
    seedPool(
      [
        acc('good', A_COOKIE, { mid: '111' }),
        acc('nosess', 'buvid3=x; DedeUserID=9'), // 没有 SESSDATA 的废条目
        acc('good', B_COOKIE) // 重复 id
      ],
      { activeId: 'nosess', borrowId: 'ghost' }
    )
  );
  const api = await load('src/core/accounts.js', ctx);
  const list = api.list();
  check(
    '没有 SESSDATA 的条目被丢弃',
    !list.some((a) => a.id === 'nosess'),
    list.map((a) => a.id)
  );
  check('重复 id 只留一个', list.filter((a) => a.id === 'good').length === 1);
  check(
    'activeId 指向已删除的条目时被重置到有效值',
    list.some((a) => a.id === api.pool().activeId),
    api.pool().activeId
  );
  check('悬空的 borrowId 被清空', api.pool().borrowId === '');
}

console.log('\n[8] 删除账号后引用被清理');
{
  const ctx = makeContext();
  const api = await load('src/core/accounts.js', ctx);
  const a = api.addAccount(A_COOKIE);
  const b = api.addAccount(B_COOKIE);
  api.markProbed(a.id, { mid: '111', vipStatus: 0 });
  api.markProbed(b.id, { mid: '222', vipStatus: 1 });
  api.setActiveId(a.id);
  api.setBorrowId(b.id);

  api.removeAccount(b.id);
  check('借用的号被删后 borrowId 清空', api.pool().borrowId === '');
  check('自动回落到当前号', api.borrowAccountId() === a.id, api.borrowAccountId());
  check('删不存在的账号不报错', api.removeAccount('nope').ok === false);
}

console.log('\n[9] 探测缓存过期判定');
{
  const ctx = makeContext();
  const api = await load('src/core/accounts.js', ctx);
  const a = api.addAccount(A_COOKIE);
  // 刚加入、还没探过 → 必须探一次，否则借用的自动挑选无从判断
  check('未探测过的号需要重探', api.needsProbe(api.byId(a.id)) === true);
  api.markProbed(a.id, { mid: '111', uname: 'A', vipStatus: 1 });
  check('探测后写入 checkedAt', api.byId(a.id).checkedAt > 0);
  check('刚探过 → 不需要重探', api.needsProbe(api.byId(a.id)) === false);
  const old = { ...api.byId(a.id), checkedAt: Date.now() - 25 * 3600 * 1000 };
  check('超过 24h 需要重探', api.needsProbe(old) === true);
  check('null 不需要重探', api.needsProbe(null) === false);
}

console.log('\n[10] 切换登录态：SESSDATA / bili_jct / DedeUserID 一起换，临时 sid 仅清理不写入');
{
  const ctx = makeContext(
    seedPool([acc('idA', A_COOKIE, { mid: '111', uname: 'A', vipStatus: 0 })], { activeId: 'idA' })
  );
  const accApi = await load('src/core/accounts.js', ctx);
  const added = accApi.addAccount(B_COOKIE, { mid: '222', uname: 'B', vipStatus: 1 });
  const sw = await load('src/core/switcher.js', ctx);

  const r = await sw.switchLoginTo(added.id);
  check('切换成功', r.ok === true, r.reason);
  check('需要刷新页面', r.needReload === true);
  check('登录记录已切到新号', accApi.pool().activeId === added.id);

  const bc = ctx.__browserCookies;
  check('SESSDATA 已换成 B', bc.get('SESSDATA').value === 'b-sess', bc.get('SESSDATA'));
  check('bili_jct 跟着换（不能留 A 的）', bc.get('bili_jct').value === 'b-csrf', bc.get('bili_jct'));
  check('临时 sid 不写入浏览器（由服务端自动重发）', !bc.has('sid'), [...bc.keys()]);
  check('DedeUserID 跟着换', bc.get('DedeUserID').value === '222');
  check('SESSDATA 保持 HttpOnly', bc.get('SESSDATA').httpOnly === true);
  // bili_jct 必须是**可读**的：前端投币/点赞/评论的 csrf 参数从 document.cookie 读，
  // 写成 HttpOnly 会让这些请求带空 csrf，服务端一律 -111。
  check(
    'bili_jct 不能标 HttpOnly（否则投币/点赞/评论 -111）',
    bc.get('bili_jct').httpOnly !== true,
    bc.get('bili_jct')
  );
  check('DedeUserID 不该被标 HttpOnly（站点本来就不是）', bc.get('DedeUserID').httpOnly !== true);
  check(
    'SESSDATA 包含持久有效期(非 Session Cookie)',
    bc.get('SESSDATA').expirationDate > Math.floor(Date.now() / 1000)
  );
  check(
    'bili_jct 包含持久有效期(非 Session Cookie)',
    bc.get('bili_jct').expirationDate > Math.floor(Date.now() / 1000)
  );
  check(
    'DedeUserID 包含持久有效期(非 Session Cookie)',
    bc.get('DedeUserID').expirationDate > Math.floor(Date.now() / 1000)
  );
  check(
    'bili_jct 不进删除名单且临时 sid 进删除名单',
    !r.stale.includes('bili_jct') && r.stale.includes('sid'),
    r.stale
  );

  // 再切到一个**没有 sid** 的号：浏览器里不能残留上一个号的 sid
  ctx.__browserCookies.clear();
  const added2 = accApi.addAccount('SESSDATA=c-sess; DedeUserID=333; bili_jct=c-csrf', { mid: '333' });
  const r2 = await sw.switchLoginTo(added2.id);
  check('新号没有的旧字段被删掉（sid 不残留）', !ctx.__browserCookies.has('sid'), [
    ...ctx.__browserCookies.keys()
  ]);
  check('删除名单里确实有 sid', r2.stale.includes('sid'), r2.stale);
  check('新号有值时不会被误删', ctx.__browserCookies.get('bili_jct').value === 'c-csrf');
}

console.log('\n[10b] Violentmonkey 无 HttpOnly 权限时退回非 HttpOnly 写 SESSDATA');
{
  const ctx = makeContext(
    seedPool([acc('idA', A_COOKIE, { mid: '111', uname: 'A', vipStatus: 0 })], { activeId: 'idA' })
  );
  ctx.GM_info = { scriptHandler: 'Violentmonkey', version: '2.50.0' };
  // 模拟 VM 未授予 httpOnly 权限：list 会把 HttpOnly Cookie 过滤掉
  ctx.GM.cookie.list = async () =>
    [...ctx.__browserCookies]
      .filter(([, v]) => !v.httpOnly)
      .map(([name, v]) => ({ name, value: v.value, domain: v.domain, httpOnly: false }));

  const accApi = await load('src/core/accounts.js', ctx);
  const added = accApi.addAccount(B_COOKIE, { mid: '222', uname: 'B', vipStatus: 1 });
  const sw = await load('src/core/switcher.js', ctx);
  const r = await sw.switchLoginTo(added.id);

  check('切换成功', r.ok === true, r.reason);
  check('SESSDATA 已换成 B', ctx.__browserCookies.get('SESSDATA').value === 'b-sess');
  check('VM 无权限时 SESSDATA 以非 HttpOnly 写入', ctx.__browserCookies.get('SESSDATA').httpOnly === false);
}

console.log('\n[10c] 未登录态下若管理器支持 HttpOnly，不应误降级为非 HttpOnly');
{
  const ctx = makeContext(seedPool([], {}));
  ctx.GM_info = { scriptHandler: 'Violentmonkey', version: '2.50.0' };
  ctx.GM.cookie.list = async () =>
    [...ctx.__browserCookies].map(([name, v]) => ({
      name,
      value: v.value,
      domain: v.domain,
      httpOnly: !!v.httpOnly
    }));

  const accApi = await load('src/core/accounts.js', ctx);
  const added = accApi.addAccount(B_COOKIE, { mid: '222', uname: 'B', vipStatus: 1 });
  const sw = await load('src/core/switcher.js', ctx);
  const r = await sw.switchLoginTo(added.id);

  check('切换成功', r.ok === true, r.reason);
  check('SESSDATA 保持 HttpOnly', ctx.__browserCookies.get('SESSDATA').httpOnly === true);
}

console.log('\n[10d] SESSDATA 写入后读回始终不一致时应明确失败且不删旧字段');
{
  const ctx = makeContext(
    seedPool([acc('idA', A_COOKIE, { mid: '111', uname: 'A', vipStatus: 0 })], { activeId: 'idA' })
  );
  // 模拟管理器静默丢弃所有 SESSDATA 写入
  ctx.GM.cookie.list = async () => [
    { name: 'SESSDATA', value: 'a-sess', domain: '.bilibili.com', httpOnly: true }
  ];
  const accApi = await load('src/core/accounts.js', ctx);
  const added = accApi.addAccount('SESSDATA=c-sess; DedeUserID=333; bili_jct=c-csrf', { mid: '333' });
  const sw = await load('src/core/switcher.js', ctx);
  const r = await sw.switchLoginTo(added.id);

  check('读回不一致时返回失败', r.ok === false, r);
  check('报错信息包含读回不一致说明', /读回不一致/.test(r.reason), r.reason);
}

console.log('\n[11] 设备字段不会被切号误删（回归：曾把设备字段写进白名单）');
{
  // 场景：浏览器里已有设备字段（属于这台设备），账号池里存的是最小字段集。
  // 若白名单里含设备字段，每次切号都会把它们算成「旧号残留」删掉。
  const ctx = makeContext(
    seedPool([acc('idA', A_COOKIE, { mid: '111', vipStatus: 0 })], { activeId: 'idA' })
  );
  ctx.document.cookie = 'buvid3=page-dev3; buvid4=page-dev4; bili_ticket=page-ticket';
  const accApi = await load('src/core/accounts.js', ctx);
  const added = accApi.addAccount(B_COOKIE, { mid: '222', vipStatus: 1 });
  const sw = await load('src/core/switcher.js', ctx);

  const r = await sw.switchLoginTo(added.id);
  check('切换成功', r.ok === true, r.reason);
  check('设备字段不在删除名单里', !r.stale.includes('buvid3') && !r.stale.includes('bili_ticket'), r.stale);
  check(
    '浏览器里的设备字段没被动过',
    !ctx.__browserCookies.has('buvid3') && !ctx.__browserCookies.has('bili_ticket'),
    [...ctx.__browserCookies.keys()]
  );
  check('身份字段照常写入', ctx.__browserCookies.get('SESSDATA').value === 'b-sess');

  // 反向：即使账号自己存了设备字段，切号时也不写进浏览器 ——
  // 那会把某个账号的设备指纹盖到这台设备上
  const ctx2 = makeContext(
    seedPool([acc('idA', A_COOKIE, { mid: '111', vipStatus: 0 })], { activeId: 'idA' })
  );
  const accApi2 = await load('src/core/accounts.js', ctx2);
  const added2 = accApi2.addAccount(B_WITH_DEVICE, { mid: '222', vipStatus: 1 });
  const sw2 = await load('src/core/switcher.js', ctx2);
  await sw2.switchLoginTo(added2.id);
  check('账号自带的设备字段也不写进浏览器', !ctx2.__browserCookies.has('buvid3'), [
    ...ctx2.__browserCookies.keys()
  ]);
  check(
    '真实身份字段仍全部写入且不含临时 sid',
    ctx2.__browserCookies.has('bili_jct') &&
      ctx2.__browserCookies.has('DedeUserID') &&
      !ctx2.__browserCookies.has('sid')
  );
}

console.log('\n[12] 借用来源切换不会改浏览器登录态');
{
  const ctx = makeContext(
    seedPool([acc('idA', A_COOKIE, { mid: '111', vipStatus: 0 })], { activeId: 'idA' })
  );
  const accApi = await load('src/core/accounts.js', ctx);
  const added = accApi.addAccount(B_COOKIE, { mid: '222', uname: 'B', vipStatus: 1 });
  const sw = await load('src/core/switcher.js', ctx);

  const r = sw.useAsBorrowSource(added.id);
  check('改借用来源成功', r.ok === true);
  check('当前身份不变', accApi.pool().activeId === 'idA');
  check('借用源已改', accApi.borrowAccountId() === added.id);
  check('没有碰浏览器 Cookie', ctx.__browserCookies.size === 0, [...ctx.__browserCookies.keys()]);
  check('自动恢复也可用', sw.useAutoBorrowSource().ok === true);
}

console.log('\n[12b] 不支持写 Cookie 的管理器如实报告');
{
  const ctx = makeContext(seedPool([acc('idA', A_COOKIE)], { activeId: 'idA' }));
  delete ctx.GM_setCookie;
  delete ctx.GM;
  const accApi = await load('src/core/accounts.js', ctx);
  const added = accApi.addAccount(B_COOKIE, { mid: '222', vipStatus: 1 });
  const sw = await load('src/core/switcher.js', ctx);

  check('overview 报告不可写', sw.overview().canWrite === false);
  const r = await sw.switchLoginTo(added.id);
  check('切换返回 unsupported 而非假装成功', r.ok === false && r.reason === 'unsupported', r);
  check('也不会误改当前身份', accApi.pool().activeId === 'idA');
}

console.log('\n[12c] 账号缺 bili_jct 时拒绝切号（写进去就是互动全 -111）');
{
  // 池里那条有 DedeUserID 但没 csrf —— 典型是用户只复制了 SESSDATA
  const NO_CSRF = 'SESSDATA=nj-sess; DedeUserID=444; sid=nj-sid';
  const ctx = makeContext(seedPool([acc('idA', A_COOKIE, { mid: '111' })], { activeId: 'idA' }));
  const accApi = await load('src/core/accounts.js', ctx);
  const added = accApi.addAccount(NO_CSRF, { mid: '444', vipStatus: 1 });
  const sw = await load('src/core/switcher.js', ctx);

  const r = await sw.switchLoginTo(added.id);
  check('拒绝切号并给出原因', r.ok === false && !!r.reason, r);
  check('不刷新页面（否则用户以为成功了）', r.needReload === false);
  check('一个 Cookie 都没写', ctx.__browserCookies.size === 0, [...ctx.__browserCookies.keys()]);
  check('当前身份没变', accApi.pool().activeId === 'idA', accApi.pool().activeId);
}

console.log('\n[13] 重复添加同一账号：去重而非新增');
{
  const ctx = makeContext();
  const api = await load('src/core/accounts.js', ctx);
  const a = api.addAccount(A_COOKIE);
  api.markProbed(a.id, { mid: '111', uname: 'A号', vipStatus: 1 });
  api.renameAccount(a.id, '我的大会员号');

  const again = api.addAccount(A_COOKIE);
  check('第二次识别为已存在（isNew=false）', again.isNew === false && again.ok === true, again);
  check('不会产生第二条', api.list().length === 1, api.list().length);
  check('id 与第一次相同（同一 SESSDATA）', again.id === a.id, [a.id, again.id]);
  check('用户起的名字保住了', api.byId(a.id).label === '我的大会员号', api.byId(a.id).label);
  check('探测结论保留（Cookie 没变）', api.byId(a.id).checkedAt > 0);

  // Cookie 内容变了（重新复制，多带了设备字段）→ 凭证换了，结论必须一起作废
  const changed = api.addAccount(A_COOKIE + '; buvid3=dev3');
  check('内容变化仍算已存在（同一 SESSDATA）', changed.isNew === false);
  check('池里依然只有一条', api.list().length === 1);
  const after = api.byId(a.id);
  check('探测时间归零（凭证已换）', after.checkedAt === 0, after.checkedAt);
  // 回归：只清 checkedAt 而留着 vipStatus，会让面板把「未证实的结论」显示成事实
  check('会员结论一并作废，不能沿用旧的', after.vipStatus === 0, after.vipStatus);
  check('但名字仍然保住', after.label === '我的大会员号');

  // 同人刷新（mid 相同但换了新 SESSDATA，如重新扫码或过期后再次登录）：
  // 应识别为已有账号、更新条目、不产生第二条，并将 activeId 迁移到新 id
  const newSessCookie = 'SESSDATA=brand-new-sess; DedeUserID=111; bili_jct=new-jct';
  const refreshed = api.addAccount(newSessCookie);
  check('新 SESSDATA 但相同 mid 识别为更新已存在账号 (isNew=false)', refreshed.isNew === false, refreshed);
  check('池里依然只有一条（不产生幽灵孤立条目）', api.list().length === 1, api.list().length);
  check('id 更新为新凭证的指纹', refreshed.id === api.fingerprintId(newSessCookie));
  check('activeId 引用同步迁移到新 id', api.pool().activeId === refreshed.id);
  check('原来自定义名字仍然保住', api.byId(refreshed.id).label === '我的大会员号');
}

console.log('\n[14] 浏览器已登录时：能认人，认不到 Cookie');
{
  // nav 用浏览器自身 Cookie 请求 → 返回的是登录者的 mid/uname。
  // 但 SESSDATA 是 HttpOnly，脚本读不到，所以「认人」≠「能入池」。
  const ctx = makeContext();
  const navText = JSON.stringify({ code: 0, data: { mid: 111, uname: '登录着的号', vipStatus: 1 } });
  ctx.GM_xmlhttpRequest = (opts) =>
    setTimeout(
      () => opts.onload({ status: 200, statusText: 'OK', responseText: navText, responseHeaders: '' }),
      0
    );

  const sess = await load('src/core/session.js', ctx);
  const who = await sess.identifyBrowserAccount();
  check('能认出浏览器当前登录的是谁', who.mid === '111' && who.uname === '登录着的号', who);
  check('也能读出它的会员状态', who.vipStatus === 1);

  // 认到人 ≠ 拿得到 Cookie：document.cookie 里没有 SESSDATA
  check(
    '浏览器 Cookie 里确实没有 SESSDATA（所以无法自动入池）',
    !(await load('src/core/cookie.js', ctx)).parseCookie(ctx.document.cookie).SESSDATA,
    ctx.document.cookie
  );

  // 该号已在池中 → overviewAsync 直接判定 inPool，凭证现成
  const ctx2 = makeContext(
    seedPool([acc('idA', A_COOKIE, { mid: '111', uname: '登录着的号', vipStatus: 0 })], { activeId: 'idA' })
  );
  ctx2.document.cookie = 'buvid3=dev3';
  ctx2.GM_xmlhttpRequest = (opts) =>
    setTimeout(
      () => opts.onload({ status: 200, statusText: 'OK', responseText: navText, responseHeaders: '' }),
      0
    );
  const accApi = await load('src/core/accounts.js', ctx2);
  const sw = await load('src/core/switcher.js', ctx2);
  accApi.pool();
  const o = await sw.overviewAsync();
  check('池里已有这个号 → inPool', o.inPool === true && o.inPoolId === 'idA', o);
  check('给出 mid 与昵称', o.browserMid === '111' && o.browserUname === '登录着的号', o);
  check('已在池中就不需要一键导入', o.canAutoImport === false);

  // 不在池中 + 读得到 SESSDATA → 可以一键导入
  // 关键：这条曾被写成「SESSDATA 是 HttpOnly 所以读不到」，而那个结论只有 mock 支撑，
  // 等于循环论证。改成运行时探测后，两种环境都能正确处理。
  const ctx3 = makeContext();
  ctx3.document.cookie = 'SESSDATA=auto-import-sess; DedeUserID=111; bili_jct=auto-jct';
  ctx3.GM_xmlhttpRequest = (opts) =>
    setTimeout(
      () => opts.onload({ status: 200, statusText: 'OK', responseText: navText, responseHeaders: '' }),
      0
    );
  const accApi3 = await load('src/core/accounts.js', ctx3);
  accApi3.pool();
  const sw3 = await load('src/core/switcher.js', ctx3);
  const o3 = await sw3.overviewAsync();
  check('读得到 SESSDATA → canAutoImport', o3.canAutoImport === true, o3);
  check('此时不再要求手动复制', o3.needsManualCopy === false);
  check('仍认出浏览器是谁', o3.browserMid === '111');

  // 真去导入：应当入池、探出昵称与会员状态
  const imported = await sw3.importBrowserAccount();
  check('一键导入成功', imported.ok === true, imported);
  const pool3 = accApi3.list();
  check('导入后池里有一条', pool3.length === 1, pool3.length);
  check('导入的是浏览器当前登录的号', pool3[0].mid === '111' && pool3[0].uname === '登录着的号', pool3[0]);
  check('导入后带上了会员状态', pool3[0].vipStatus === 1, pool3[0]);
  check('导入的是同一份 SESSDATA', pool3[0].cookie.includes('auto-import-sess'));

  // 读不到 SESSDATA → 明确要求手动复制，且**不**拼一个假 Cookie 进来
  const ctx3b = makeContext();
  ctx3b.document.cookie = 'buvid3=dev3; DedeUserID=111';
  ctx3b.GM_xmlhttpRequest = (opts) =>
    setTimeout(
      () => opts.onload({ status: 200, statusText: 'OK', responseText: navText, responseHeaders: '' }),
      0
    );
  const accApi3b = await load('src/core/accounts.js', ctx3b);
  accApi3b.pool();
  const sw3b = await load('src/core/switcher.js', ctx3b);
  const o3b = await sw3b.overviewAsync();
  check('读不到 → needsManualCopy', o3b.needsManualCopy === true, o3b);
  check('不给一键导入的假象', o3b.canAutoImport === false);
  const bad = await sw3b.importBrowserAccount();
  check('导入请求被明确拒绝', bad.ok === false && bad.reason === 'needManualCopy', bad);
  check('池子仍然是空的（没拼假 Cookie）', accApi3b.list().length === 0, accApi3b.list());

  // nav 挂了也不能影响面板：读不到就静默降级
  const ctx4 = makeContext(seedPool([acc('idA', A_COOKIE, { mid: '111' })], { activeId: 'idA' }));
  ctx4.GM_xmlhttpRequest = (opts) => setTimeout(() => opts.onerror({ status: 0 }), 0);
  const accApi4 = await load('src/core/accounts.js', ctx4);
  accApi4.pool();
  const sw4 = await load('src/core/switcher.js', ctx4);
  const o4 = await sw4.overviewAsync();
  check('nav 不可用时静默降级，不抛错', o4.inPool === false && o4.browserMid === '');

  // 认不出浏览器是谁时不能报「不一致」—— 那是在没有证据的情况下指控用户改过登录。
  check('认不出身份时不误报 mismatch', o4.browserMismatch === false, o4);
}

console.log('\n[15] browserMismatch：池里记的当前号与浏览器实际登录的对不上');
{
  // nav 固定返回 mid=999（浏览器实际登录的是 999），池里 activeId 指向 111。
  const nav = JSON.stringify({ code: 0, data: { mid: 999, uname: '实际登录的号', vipStatus: 1 } });
  const navPooled = JSON.stringify({ code: 0, data: { mid: 111, uname: '池里记的号', vipStatus: 1 } });
  const mk = () => {
    const c = makeContext(
      seedPool([acc('idA', A_COOKIE, { mid: '111', uname: '池里记的号' })], { activeId: 'idA' })
    );
    c.GM_xmlhttpRequest = (o) =>
      setTimeout(
        () => o.onload({ status: 200, statusText: 'OK', responseText: nav, responseHeaders: '' }),
        0
      );
    return c;
  };

  // 1) 池里记 111，浏览器实际是 999 → 确实不一致
  const c1 = mk();
  const a1 = await load('src/core/accounts.js', c1);
  a1.pool();
  const o1 = await (await load('src/core/switcher.js', c1)).overviewAsync();
  check('浏览器登录的不是池里记的那个号 → browserMismatch', o1.browserMismatch === true, o1);
  check('仍能认出浏览器是谁（否则无法提示）', o1.browserMid === '999', o1);
  check('不影响 inPool / 借用逻辑', o1.inPool === false && o1.borrowId === 'idA', o1);

  // 2) 浏览器实际就是池里记的那个号 → 不该报
  const c2 = makeContext(
    seedPool([acc('idA', A_COOKIE, { mid: '111', uname: '池里记的号' })], { activeId: 'idA' })
  );
  c2.GM_xmlhttpRequest = (o) =>
    setTimeout(
      () => o.onload({ status: 200, statusText: 'OK', responseText: navPooled, responseHeaders: '' }),
      0
    );
  const a2 = await load('src/core/accounts.js', c2);
  a2.pool();
  const o2 = await (await load('src/core/switcher.js', c2)).overviewAsync();
  check('一致时不报 mismatch', o2.browserMismatch === false, o2);

  // 3) 池非空时 activeId 一定会被补上（accounts.js 的迁移逻辑），
  //    所以「记着 A、实际是 B」在池非空时是常态而不是边缘情况 —— 确认这条不变量成立，
  //    否则上面的 mismatch 分支在正常使用中永远不会触发，测了也说明不了什么。
  const c3 = makeContext(seedPool([acc('idA', A_COOKIE, { mid: '111' })], { activeId: '' }));
  const a3 = await load('src/core/accounts.js', c3);
  a3.pool();
  check('池非空而 activeId 为空时会被补上', a3.pool().activeId === 'idA', a3.pool());
}

console.log('\n[16] 防串号检查不能误伤「导入当前登录账号」');
{
  // probeIdentity 靠「返回的 mid 是否等于页面那个号」判断发送方式有没有生效。
  // 但导入当前登录账号时，待测 Cookie 就是页面那个号的，mid 相同是正确结果。
  // 不区分的话一键导入永远失败 —— 而这是最常见的第一个动作。
  const nav = JSON.stringify({ code: 0, data: { mid: 111, uname: '当前号', vipStatus: 1 } });

  // 1) 待测 Cookie == 浏览器当前 Cookie → 应判为成功
  const ctxA = makeContext();
  ctxA.document.cookie = 'SESSDATA=same-sess; DedeUserID=111; bili_jct=j';
  ctxA.GM_xmlhttpRequest = (o) =>
    setTimeout(() => o.onload({ status: 200, statusText: 'OK', responseText: nav, responseHeaders: '' }), 0);
  const sA = await load('src/core/session.js', ctxA);
  const rA = await sA.probeIdentity('SESSDATA=same-sess; DedeUserID=111; bili_jct=j', { adopt: false });
  check('导入当前号不会被误判为「没送出去」', rA.ok === true, rA.reason);
  check('认出的就是当前号', rA.account && rA.account.mid === '111', rA.account);

  // 2) 待测 Cookie 是**另一个**号，但服务端仍返回页面的 mid → 仍要判为串号
  const ctxB = makeContext();
  ctxB.document.cookie = 'SESSDATA=browser-sess; DedeUserID=111';
  ctxB.GM_xmlhttpRequest = (o) =>
    setTimeout(() => o.onload({ status: 200, statusText: 'OK', responseText: nav, responseHeaders: '' }), 0);
  const sB = await load('src/core/session.js', ctxB);
  const rB = await sB.probeIdentity('SESSDATA=other-sess; DedeUserID=222; bili_jct=j', { adopt: false });
  check('另一个号仍会被防串号检查拦下', rB.ok === false, rB);
  check('并给出「都是浏览器账号」的明确原因', rB.reason.includes('当前浏览器账号'), rB.reason);

  // 3) 真实浏览器 HttpOnly 场景：document.cookie 读不到 SESSDATA（只有 DedeUserID），
  //    但待测 Cookie 明确是当前号（DedeUserID=111）→ 应成功，且不伪造策略认证
  const ctxC = makeContext({ 'b.strategy': 2 });
  ctxC.document.cookie = 'buvid3=page-dev3; DedeUserID=111'; // 无 SESSDATA
  ctxC.GM_xmlhttpRequest = (o) =>
    setTimeout(() => o.onload({ status: 200, statusText: 'OK', responseText: nav, responseHeaders: '' }), 0);
  const sC = await load('src/core/session.js', ctxC);
  const rC = await sC.probeIdentity('SESSDATA=real-a-sess; DedeUserID=111; bili_jct=j', { adopt: false });
  check('真实浏览器 HttpOnly 环境下手动导入当前号成功', rC.ok === true, rC.reason);
  check('认出当前号 mid=111', rC.account && rC.account.mid === '111');
  check(
    '同号验证不持久化发送策略（避免伪认证）',
    ctxC.__store.get('b.strategy') === 2,
    ctxC.__store.get('b.strategy')
  );

  // 4) 真实浏览器 HttpOnly 环境下，待测 Cookie 是另一个号（DedeUserID=222）→ 仍被正确拦截
  const ctxD = makeContext();
  ctxD.document.cookie = 'buvid3=page-dev3; DedeUserID=111';
  ctxD.GM_xmlhttpRequest = (o) =>
    setTimeout(() => o.onload({ status: 200, statusText: 'OK', responseText: nav, responseHeaders: '' }), 0);
  const sD = await load('src/core/session.js', ctxD);
  const rD = await sD.probeIdentity('SESSDATA=real-b-sess; DedeUserID=222; bili_jct=j', { adopt: false });
  check('真实浏览器 HttpOnly 环境下另一个号串号仍被拦截', rD.ok === false, rD);
}

console.log('\n[17] 旧版单账号数据的镜像与清理');
{
  const ctx = makeContext({
    'b.cookie': A_COOKIE,
    'b.lastAccount': { mid: '111', uname: 'A', vipStatus: 1, at: 5 }
  });
  const api = await load('src/core/accounts.js', ctx);
  const sess = await load('src/core/session.js', ctx);

  api.pool(); // 触发迁移
  api.markProbed(api.pool().activeId, { mid: '111', uname: 'A', vipStatus: 1 });
  sess.syncLegacyMirror();
  check(
    '镜像回写的 Cookie 仍可用（旧版脚本降级不丢设置）',
    ctx.__store.get('b.cookie') === A_COOKIE,
    ctx.__store.get('b.cookie')
  );
  check('身份也一并镜像', (ctx.__store.get('b.lastAccount') || {}).uname === 'A');

  api.clearPool();
  check('清空池子后旧键也一并清掉', api.list().length === 0 && ctx.__store.get('b.cookie') === '');
}

console.log('\n[18] overview 与代理取值同源');
{
  const ctx = makeContext(
    seedPool(
      [
        acc('idA', A_COOKIE, { mid: '111', uname: 'A', vipStatus: 0 }),
        acc('idB', B_COOKIE, { mid: '222', uname: 'B', vipStatus: 1 })
      ],
      { activeId: 'idA' }
    )
  );
  const accApi = await load('src/core/accounts.js', ctx);
  const sw = await load('src/core/switcher.js', ctx);
  const sess = await load('src/core/session.js', ctx);

  const o = sw.overview();
  check('借用的不是当前登录号', o.borrowedFromOther === true);
  check('csrf 来自借用源', o.hasCsrf === true);
  check(
    '脱敏摘要不含完整 SESSDATA',
    !o.effectiveMasked.includes('b-sess') && o.effectiveMasked.includes('b-sess'.slice(0, 4))
  );
  check('session 取到的正是借用源 Cookie', sess.getEffectiveCookie().includes('SESSDATA=b-sess'));
  check('csrf 取的是 B 的', sess.getBCsrf() === 'b-csrf', sess.getBCsrf());
  check('指纹随借用源变化', sess.fingerprint() === accApi.fingerprintId(B_COOKIE));
  void accApi;
}

console.log('\n[19] 软登出：仅清空浏览器本地会话，保留账号池凭据');
{
  const ctx = makeContext(
    seedPool(
      [
        acc('idA', A_COOKIE, { mid: '111', uname: 'A', vipStatus: 0 }),
        acc('idB', B_COOKIE, { mid: '222', uname: 'B', vipStatus: 1 })
      ],
      { activeId: 'idA' }
    )
  );
  ctx.__browserCookies.set('SESSDATA', { value: 'a-sess', domain: '.bilibili.com' });
  ctx.__browserCookies.set('bili_jct', { value: 'a-csrf', domain: '.bilibili.com' });
  ctx.__browserCookies.set('DedeUserID', { value: '111', domain: '.bilibili.com' });
  ctx.__browserCookies.set('sid', { value: 'a-sid', domain: '.bilibili.com' });

  const accApi = await load('src/core/accounts.js', ctx);
  const sw = await load('src/core/switcher.js', ctx);

  check('软登出前 activeAccount 存在', accApi.activeAccount()?.id === 'idA');
  const res = await sw.softLogout();
  check('软登出返回 ok', res.ok === true);
  check('浏览器 SESSDATA 已被清理', !ctx.__browserCookies.has('SESSDATA'));
  check('浏览器 bili_jct 已被清理', !ctx.__browserCookies.has('bili_jct'));
  check('浏览器 DedeUserID 已被清理', !ctx.__browserCookies.has('DedeUserID'));
  check('浏览器 sid 已被清理', !ctx.__browserCookies.has('sid'));
  const oAfter = await sw.overviewAsync();
  check('软登出后浏览器身份处于未登录访客态 (who.mid 为空)', oAfter.browserMid === '');
  check('账号池仍然完整保留 2 个账号', accApi.list().length === 2);
  check('被退出的账号凭据完好无损', accApi.byId('idA')?.cookie === A_COOKIE);
  check('副号凭据完好无损', accApi.byId('idB')?.cookie === B_COOKIE);
  // 随时可以一键重新登回
  const relog = await sw.switchLoginTo('idA');
  check('软登出后可秒级重新登回', relog.ok === true);
  check('登回后浏览器 SESSDATA 恢复', ctx.__browserCookies.get('SESSDATA')?.value === 'a-sess');

  // 管理器无 Cookie 写入/删除特权时：软登出如实返回失败，绝不伪造成功
  const ctxNoPriv = makeContext(seedPool([acc('idA', A_COOKIE, { mid: '111' })], { activeId: 'idA' }));
  delete ctxNoPriv.GM_cookie;
  delete ctxNoPriv.GM;
  delete ctxNoPriv.GM_setCookie;
  const swNoPriv = await load('src/core/switcher.js', ctxNoPriv);
  const failRes = await swNoPriv.softLogout();
  check('不支持删 Cookie 的管理器如实返回失败', failRes.ok === false);
}
console.log('\n[20] 账号凭据失效标记 (markInvalid) 与状态隔离');
{
  const ctx = makeContext(
    seedPool(
      [
        acc('idA', A_COOKIE, { mid: '111', uname: '普通号' }),
        acc('idB', B_COOKIE, { mid: '222', uname: '大会员号', vipStatus: 1, vipType: 2 })
      ],
      { activeId: 'idA' }
    )
  );
  const accApi = await load('src/core/accounts.js', ctx);
  const sw = await load('src/core/switcher.js', ctx);

  check('初始状态下借用源自动解析为大会员号 idB', accApi.resolveBorrow().account?.id === 'idB');
  check('idB 初始拥有会员权益', accApi.hasVip(accApi.byId('idB')));

  // 模拟接口返回 -101 或 -10403 触发失效标记
  accApi.markInvalid('idB', '-101 账号未登录');
  const bAfter = accApi.byId('idB');
  check('标记失效后 invalid 属性为 true', bAfter.invalid === true);
  check('标记失效后 vipStatus 被置 0', bAfter.vipStatus === 0);
  check('标记失效后 hasVip 返回 false', accApi.hasVip(bAfter) === false);

  // 借用解析自动跳过失效账号
  const borrowAfter = accApi.resolveBorrow();
  check('失效后借用源不再推荐 idB (退回自身或无会员)', borrowAfter.account?.id !== 'idB');

  // overview 正常暴露 invalid 状态
  const o = sw.overview();
  const rowB = o.rows.find((r) => r.id === 'idB');
  check('overview 中该账号 invalid 为 true', rowB?.invalid === true);

  // 重新探活成功后清除 invalid 标记
  accApi.markProbed('idB', { mid: '222', uname: '大会员号', vipStatus: 1, vipType: 2 });
  const bRechecked = accApi.byId('idB');
  check('重新探测成功后 invalid 被清除', bRechecked.invalid === false);
  check('重新探测成功后 vipStatus 恢复', bRechecked.vipStatus === 1);
}

console.log('\n[21] 切号播放进度记忆与热恢复');
{
  const sessionMap = new Map();
  const mockVideo = { currentTime: 156.4, duration: 300, paused: false, play: () => Promise.resolve() };
  const ctx = makeContext(seedPool([acc('idB', B_COOKIE, { mid: '222' })], { activeId: 'idA' }));
  ctx.sessionStorage = {
    setItem: (k, v) => sessionMap.set(k, String(v)),
    getItem: (k) => sessionMap.get(k) || null,
    removeItem: (k) => sessionMap.delete(k)
  };
  ctx.document.querySelector = (sel) => (sel === 'video' ? mockVideo : null);

  const sw = await load('src/core/switcher.js', ctx);
  sw.savePlaybackProgress();
  const savedRaw = sessionMap.get('__bili_vip_resume_progress__');
  check('播放进度被安全序列化写入 sessionStorage', !!savedRaw);
  const parsed = JSON.parse(savedRaw || '{}');
  check('记录的播放时间精确一致', parsed.time === 156.4);
  check('记录的播放状态为非暂停', parsed.paused === false);
}

console.log('\n[22] 当前登录号 A 与借用号 B 不同时，切到 C 仍按 A 计算待删旧字段');
{
  const A_WITH_SID = 'SESSDATA=a-sess; bili_jct=a-csrf; DedeUserID=111; sid=a-only-sid';
  const B_NO_SID = 'SESSDATA=b-sess; bili_jct=b-csrf; DedeUserID=222';
  const C_NO_SID = 'SESSDATA=c-sess; bili_jct=c-csrf; DedeUserID=333';
  const ctx = makeContext(
    seedPool(
      [
        acc('idA', A_WITH_SID, { mid: '111', vipStatus: 0 }),
        acc('idB', B_NO_SID, { mid: '222', vipStatus: 1 }),
        acc('idC', C_NO_SID, { mid: '333', vipStatus: 0 })
      ],
      { activeId: 'idA', borrowId: 'idB' }
    ),
    { writable: true }
  );
  const sw = await load('src/core/switcher.js', ctx);
  const res = await sw.switchLoginTo('idC');
  check('切到 C 成功', res.ok === true && res.needReload === true);
  check('A 独有的 sid 被正确识别并删除（即使借用号 B 没有 sid）', res.stale.includes('sid'), res.stale);
}

console.log('\n[23] 加密备份导出与安全合并导入');
{
  const ctx1 = makeContext(
    seedPool([acc('idB', B_COOKIE, { mid: '222', uname: '大会员B', vipStatus: 1, label: '我的主力VIP' })], {
      activeId: 'idB'
    })
  );
  ctx1.crypto = globalThis.crypto;
  ctx1.btoa = globalThis.btoa;
  ctx1.atob = globalThis.atob;
  ctx1.TextEncoder = globalThis.TextEncoder;
  ctx1.TextDecoder = globalThis.TextDecoder;
  ctx1.Uint8Array = globalThis.Uint8Array;
  const sw1 = await load('src/core/switcher.js', ctx1);
  const exported = await sw1.exportEncryptedBackup('secret-2026');
  check(
    '导出加密备份成功',
    exported.ok === true && exported.count === 1 && !exported.text.includes('b-sess')
  );

  const ctx2 = makeContext({});
  ctx2.crypto = globalThis.crypto;
  ctx2.btoa = globalThis.btoa;
  ctx2.atob = globalThis.atob;
  ctx2.TextEncoder = globalThis.TextEncoder;
  ctx2.TextDecoder = globalThis.TextDecoder;
  ctx2.Uint8Array = globalThis.Uint8Array;
  const sw2 = await load('src/core/switcher.js', ctx2);
  const imported = await sw2.importEncryptedBackup(exported.text, 'secret-2026', { applySettings: true });
  check('新环境成功解密并导入 1 个账号', imported.ok === true && imported.added === 1, imported);
  const o2 = sw2.overview();
  check(
    '导入账号保留备注名与大会员状态',
    o2.rows.length === 1 && o2.rows[0].label === '我的主力VIP' && o2.rows[0].vip === true,
    o2.rows
  );
}

console.log('\n[24] 扫码登录携带 source=main_web 与 b_ret，且风控获取失败不永久缓存');
{
  const ctx = makeContext({});
  const requestedUrls = [];
  let tokenCalls = 0;
  ctx.unsafeWindow = {
    SecureCollectSDK: {
      async getEnvToken() {
        tokenCalls++;
        if (tokenCalls === 1) throw new Error('temporary-fail');
        return 'RISK_TOKEN_OK';
      }
    }
  };
  ctx.GM_xmlhttpRequest = (opts) => {
    requestedUrls.push(opts.url);
    if (opts.url.includes('/qrcode/generate')) {
      opts.onload({
        status: 200,
        responseText: JSON.stringify({
          code: 0,
          data: { url: 'https://account.bilibili.com/h5/scan?k=1', qrcode_key: 'KEY_1' }
        }),
        responseHeaders: ''
      });
      return;
    }
    opts.onload({
      status: 200,
      responseText: JSON.stringify({ code: 0, data: { code: 86101, message: '未扫码' } }),
      responseHeaders: ''
    });
  };
  const qr = await load('src/core/qr-login.js', ctx);
  const gen = await qr.fetchQrCode();
  check('生成二维码成功', gen.ok === true && gen.qrcodeKey === 'KEY_1');
  check('生成请求带 source=main_web', requestedUrls[0].includes('source=main_web'), requestedUrls[0]);

  const poll1 = await qr.pollQrCode('KEY_1');
  check('首次风控失败仍正常轮询不阻断', poll1.ok === true && poll1.state === 'waiting');
  check('首次失败时不拼空 b_ret', !requestedUrls[1].includes('b_ret='), requestedUrls[1]);

  const poll2 = await qr.pollQrCode('KEY_1');
  check(
    '第二次轮询重试风控并成功带上 b_ret',
    poll2.ok === true && requestedUrls[2].includes('b_ret=RISK_TOKEN_OK'),
    requestedUrls[2]
  );
  check('轮询请求带 source=main_web', requestedUrls[2].includes('source=main_web'), requestedUrls[2]);
}

console.log('\n[26] 大会员到期时间戳 vipDueDate 回写与视图暴露');
{
  const ctx = makeContext();
  const accApi = await load('src/core/accounts.js', ctx);
  const swApi = await load('src/core/switcher.js', ctx);
  const added = accApi.addAccount(B_COOKIE);
  const due = Date.now() + 15 * 24 * 3600 * 1000;
  accApi.markProbed(added.id, { mid: '222', uname: 'VIP_B', vipStatus: 1, vipType: 2, vipDueDate: due });
  const row = swApi.overview().rows.find((r) => r.id === added.id);
  check('markProbed 持久化 vipDueDate', accApi.byId(added.id).vipDueDate === due);
  check('overview 暴露 vipDueDate 供面板显示倒计时', row && row.vipDueDate === due, row);
}

console.log('\n[27] 启动期静默自愈：失效 / 未探测 / 过期账号自动重探');
{
  // nav 用指定 Cookie 请求时返回什么，由这里控制
  const navReply = (opts) => {
    const cookie = opts.cookie || '';
    if (cookie.includes('b-sess')) {
      return {
        status: 200,
        statusText: 'OK',
        responseText: JSON.stringify({
          code: 0,
          data: {
            mid: 222,
            uname: 'VIP_B',
            vipStatus: 1,
            vipType: 2,
            wbi_img: {
              img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
              sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png'
            }
          }
        }),
        responseHeaders: ''
      };
    }
    // 浏览器当前身份（对照组）
    return {
      status: 200,
      statusText: 'OK',
      responseText: JSON.stringify({
        code: 0,
        data: {
          mid: 111,
          uname: 'A',
          vipStatus: 0,
          vipType: 0,
          wbi_img: {
            img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
            sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png'
          }
        }
      }),
      responseHeaders: ''
    };
  };

  const ctx = makeContext(
    seedPool(
      [
        // 被标失效，但 Cookie 其实还活着 → 应当自愈
        acc('vip-dead', B_COOKIE, { mid: '222', uname: 'VIP_B', vipStatus: 0, invalid: true }),
        // 从未探过 → 应当被探到并进入借用候选
        acc('vip-unprobed', B_COOKIE + '2', { mid: '', uname: '', vipStatus: 0, checkedAt: 0 }),
        // 刚探过且正常 → 不该被重探
        acc('vip-fresh', B_COOKIE + '3', { mid: '333', uname: 'FRESH', vipStatus: 1 })
      ],
      { activeId: 'vip-fresh', borrowId: '' }
    )
  );
  let navCalls = 0;
  ctx.GM_xmlhttpRequest = (opts) => {
    navCalls++;
    setTimeout(() => opts.onload(navReply(opts)), 0);
  };

  const accApi = await load('src/core/accounts.js', ctx);
  const swApi = await load('src/core/switcher.js', ctx);
  swApi.resetAutoProbeForTest();

  check('自愈前：失效账号不被当作借用源', accApi.hasVip(accApi.byId('vip-dead')) === false);

  const res = await swApi.autoReprobe();

  check('只重探需要重探的 2 个账号', res.probed === 2, res);
  check(
    '失效账号被探回来并恢复会员身份',
    accApi.byId('vip-dead').invalid === false && accApi.byId('vip-dead').vipStatus === 1,
    accApi.byId('vip-dead')
  );
  check('未探测账号拿到了探测结论', accApi.byId('vip-unprobed').checkedAt > 0, accApi.byId('vip-unprobed'));
  check('刚探过的账号没有被重复探测', accApi.byId('vip-fresh').uname === 'FRESH');
  check('确实发起了 nav 请求', navCalls > 0, navCalls);

  // 只跑一次：再次调用不应重复探测
  const before = navCalls;
  const res2 = await swApi.autoReprobe();
  check('同一页面只自愈一次（不重复探测）', navCalls === before && res2.probed === res.probed, {
    before,
    after: navCalls
  });
}
{
  // 探测失败时不得抛错，也不得把账号状态改坏
  const ctx = makeContext(
    seedPool([acc('vip-dead', B_COOKIE, { mid: '222', uname: 'VIP_B', vipStatus: 0, invalid: true })], {
      activeId: 'vip-dead',
      borrowId: ''
    })
  );
  ctx.GM_xmlhttpRequest = (opts) => {
    setTimeout(() => opts.onerror({ status: 0 }), 0);
  };
  const accApi = await load('src/core/accounts.js', ctx);
  const swApi = await load('src/core/switcher.js', ctx);
  swApi.resetAutoProbeForTest();

  let threw = false;
  let res = null;
  try {
    res = await swApi.autoReprobe();
  } catch (e) {
    threw = true;
  }
  check('探测失败不抛错（不影响正在播放的视频）', threw === false, threw);
  check('探测失败计入 failed', res && res.failed === 1, res);
  check('探测失败不改动账号原有状态', accApi.byId('vip-dead').invalid === true, accApi.byId('vip-dead'));
}
{
  // 全部账号都健康时不发任何请求
  const ctx = makeContext(
    seedPool([acc('vip-ok', B_COOKIE, { mid: '222', uname: 'VIP', vipStatus: 1 })], {
      activeId: 'vip-ok',
      borrowId: ''
    })
  );
  let navCalls = 0;
  ctx.GM_xmlhttpRequest = (opts) => {
    navCalls++;
    setTimeout(() => opts.onerror({ status: 0 }), 0);
  };
  await load('src/core/accounts.js', ctx);
  const swApi = await load('src/core/switcher.js', ctx);
  swApi.resetAutoProbeForTest();
  const res = await swApi.autoReprobe();
  check('全部健康时不发任何探测请求', res.probed === 0 && navCalls === 0, { res, navCalls });
}

console.log('\n[28] 手动锁定借用源时如实说明无权益（不静默失效）');
{
  const ctx = makeContext();
  const api = await load('src/core/accounts.js', ctx);
  const a = api.addAccount(A_COOKIE);
  const b = api.addAccount(B_COOKIE);
  api.markProbed(a.id, { mid: '111', uname: 'A', vipStatus: 1 });
  api.markProbed(b.id, { mid: '222', uname: 'B', vipStatus: 0 });
  api.setActiveId(a.id);

  // 锁定非会员：保留锁定（这是刻意的优先级），但 reason 必须说出来
  api.setBorrowId(b.id);
  const r = api.resolveBorrow();
  check('锁定非会员仍保留 manual 模式', r.mode === 'manual' && r.account.id === b.id, r);
  check('锁定非会员时给出明确警告', r.reason.includes('不是大会员'), r.reason);

  // 锁定失效账号：同样要说明
  api.markInvalid(b.id, 'test');
  const r2 = api.resolveBorrow();
  check('锁定失效账号给出失效警告', r2.mode === 'manual' && r2.reason.includes('失效'), r2.reason);

  // 锁定正常会员：无警告
  api.setBorrowId(a.id);
  const r3 = api.resolveBorrow();
  check('锁定大会员时不带警告', r3.mode === 'manual' && r3.reason === '', r3.reason);
}

console.log('\n[29] activeId 与浏览器真实登录态自动对齐（双向同步）');
{
  // 池里记着 A，浏览器实际登录的是 B（也在池里）→ 应回写到 B
  const ctx = makeContext(
    seedPool(
      [
        acc('idA', A_COOKIE, { mid: '111', uname: 'A' }),
        acc('idB', B_COOKIE, { mid: '222', uname: 'B', vipStatus: 1 })
      ],
      { activeId: 'idA' }
    )
  );
  const navB = JSON.stringify({ code: 0, data: { mid: 222, uname: 'B', vipStatus: 1 } });
  // isActive 以 document.cookie 的 DedeUserID 为准（它比 nav 更权威），夹具默认写死 111，
  // 这里必须与「浏览器实际登录 B」保持一致，否则测的是夹具而不是产品逻辑。
  ctx.document.cookie = 'DedeUserID=222; buvid3=x';
  ctx.GM_xmlhttpRequest = (o) =>
    setTimeout(() => o.onload({ status: 200, statusText: 'OK', responseText: navB, responseHeaders: '' }), 0);
  const accApi = await load('src/core/accounts.js', ctx);
  accApi.pool();
  const swApi = await load('src/core/switcher.js', ctx);
  swApi.invalidateBrowserWho();

  const before = accApi.pool().activeId;
  const o = await swApi.overviewAsync();
  check('同步前 activeId 指向旧号', before === 'idA', before);
  check('同步后 activeId 指向浏览器真实登录的号', accApi.pool().activeId === 'idB', accApi.pool().activeId);
  check('界面标记该号为「登录中」', o.rows.find((r) => r.id === 'idB').isActive === true, o.rows);
  check('回写后不再报 mismatch', o.browserMismatch === false, o.browserMismatch);
  check('inPool 命中同步后的号', o.inPool === true && o.inPoolId === 'idB', o.inPoolId);
}
{
  // 浏览器登录的号不在池里 → 绝不能清空 activeId（会让借用链消失并误报「账号池为空」）
  const ctx = makeContext(
    seedPool([acc('idA', A_COOKIE, { mid: '111', uname: 'A', vipStatus: 1 })], { activeId: 'idA' })
  );
  const navOut = JSON.stringify({ code: 0, data: { mid: 999, uname: '池外的号', vipStatus: 1 } });
  ctx.GM_xmlhttpRequest = (o) =>
    setTimeout(
      () => o.onload({ status: 200, statusText: 'OK', responseText: navOut, responseHeaders: '' }),
      0
    );
  const accApi = await load('src/core/accounts.js', ctx);
  accApi.pool();
  const swApi = await load('src/core/switcher.js', ctx);
  swApi.invalidateBrowserWho();

  const o = await swApi.overviewAsync();
  check('池外登录时保留 activeId（不清空）', accApi.pool().activeId === 'idA', accApi.pool().activeId);
  check('借用链不受影响（仍能借到会员号）', o.borrowId === 'idA', o.borrowId);
  check('借用原因不误报「账号池为空」', !/为空/.test(o.borrowReason || ''), o.borrowReason);
  check('如实报告 mismatch', o.browserMismatch === true, o.browserMismatch);
  check('inPool 为 false', o.inPool === false, o.inPool);
}
{
  // 浏览器未登录 → 不动 activeId（登出不该改动池子记录）
  const ctx = makeContext(
    seedPool([acc('idA', A_COOKIE, { mid: '111', uname: 'A', vipStatus: 1 })], { activeId: 'idA' })
  );
  const navLoggedOut = JSON.stringify({ code: -101, message: '账号未登录' });
  ctx.GM_xmlhttpRequest = (o) =>
    setTimeout(
      () => o.onload({ status: 200, statusText: 'OK', responseText: navLoggedOut, responseHeaders: '' }),
      0
    );
  const accApi = await load('src/core/accounts.js', ctx);
  accApi.pool();
  const swApi = await load('src/core/switcher.js', ctx);
  swApi.invalidateBrowserWho();

  await swApi.overviewAsync();
  check('未登录时不动 activeId', accApi.pool().activeId === 'idA', accApi.pool().activeId);
}
{
  // 已经一致时不得重复写存储（面板每次渲染都调 overviewAsync）
  const ctx = makeContext(
    seedPool([acc('idA', A_COOKIE, { mid: '111', uname: 'A', vipStatus: 1 })], { activeId: 'idA' })
  );
  const navSame = JSON.stringify({ code: 0, data: { mid: 111, uname: 'A', vipStatus: 1 } });
  ctx.GM_xmlhttpRequest = (o) =>
    setTimeout(
      () => o.onload({ status: 200, statusText: 'OK', responseText: navSame, responseHeaders: '' }),
      0
    );
  const accApi = await load('src/core/accounts.js', ctx);
  accApi.pool();
  const swApi = await load('src/core/switcher.js', ctx);
  swApi.invalidateBrowserWho();

  let writes = 0;
  const origSet = ctx.GM_setValue;
  ctx.GM_setValue = (k, v) => {
    if (k === 'b.accounts') writes++;
    return origSet(k, v);
  };
  await swApi.overviewAsync();
  await swApi.overviewAsync();
  check('已一致时不重复写存储', writes === 0, writes);
}
{
  // 两个标签页来回覆盖（评审 6c）：browserWhoCache 是每页各自、TTL 30 秒。
  // 本页握着旧的 who.mid = 111，但 Cookie 此刻已经是 222（别的标签页切了号）——
  // 此时绝不能把 activeId 写回 111，否则会把对方的切换撤销，双方互相覆盖并反复清缓存。
  const ctx = makeContext(
    seedPool(
      [
        acc('idA', A_COOKIE, { mid: '111', uname: 'A' }),
        acc('idB', B_COOKIE, { mid: '222', uname: 'B', vipStatus: 1 })
      ],
      { activeId: 'idB' } // 另一个标签页已经切到 B
    )
  );
  // nav 仍回旧号 111（缓存未过期），但 Cookie 已经是 222 —— Cookie 才是此刻的真相
  const navStale = JSON.stringify({ code: 0, data: { mid: 111, uname: 'A', vipStatus: 1 } });
  ctx.document.cookie = 'DedeUserID=222; buvid3=x';
  ctx.GM_xmlhttpRequest = (o) =>
    setTimeout(
      () => o.onload({ status: 200, statusText: 'OK', responseText: navStale, responseHeaders: '' }),
      0
    );
  const accApi = await load('src/core/accounts.js', ctx);
  accApi.pool();
  const swApi = await load('src/core/switcher.js', ctx);
  swApi.invalidateBrowserWho();

  const o = await swApi.overviewAsync();
  check(
    '缓存里的 who 与 Cookie 不符时不回写（防两个标签页互相覆盖）',
    accApi.pool().activeId === 'idB',
    accApi.pool().activeId
  );
  /*
   * 返回值必须**内部一致**：判定 who 过期之后，不能再拿它去覆盖 overview() 算对的
   * browserMid。实测早先 browserMid/inPoolId 仍是旧号 111，而 rows 里 isActive
   * 已经是 222 —— 同一个返回值自相矛盾，面板会把**错误的账号**标成「登录中」，
   * 正是这批改动要消灭的症状。
   */
  const activeRow = o.rows.find((r) => r.isActive);
  check('过期 who 不覆盖 browserMid（不把旧号标成「登录中」）', o.browserMid === '222', {
    browserMid: o.browserMid,
    cookie: '222'
  });
  check(
    'inPoolId 与 isActive 指向同一个号（返回值内部一致）',
    !!activeRow && o.inPoolId === activeRow.id && o.inPoolId === 'idB',
    { inPoolId: o.inPoolId, isActive: activeRow && activeRow.id }
  );
}
{
  // 回写 activeId 若改变了借用源，必须清播放缓存（评审 6b）。
  // 否则缓存里旧借用源取回来的播放地址会继续供出去最多一个 TTL。
  const ctx = makeContext(
    seedPool(
      [
        acc('idA', A_COOKIE, { mid: '111', uname: 'A', vipStatus: 0 }),
        acc('idB', B_COOKIE, { mid: '222', uname: 'B', vipStatus: 1 }),
        acc('idC', 'SESSDATA=c-sess; bili_jct=c-csrf; DedeUserID=333', {
          mid: '333',
          uname: 'C',
          vipStatus: 1
        })
      ],
      { activeId: 'idA' } // A 非会员 → 自动借用 B
    )
  );
  const navC = JSON.stringify({ code: 0, data: { mid: 333, uname: 'C', vipStatus: 1 } });
  ctx.document.cookie = 'DedeUserID=333; buvid3=x'; // 浏览器实际登录 C（大会员）
  ctx.GM_xmlhttpRequest = (o) =>
    setTimeout(() => o.onload({ status: 200, statusText: 'OK', responseText: navC, responseHeaders: '' }), 0);
  const accApi = await load('src/core/accounts.js', ctx);
  accApi.pool();
  const swApi = await load('src/core/switcher.js', ctx);
  swApi.invalidateBrowserWho();

  const borrowBefore = accApi.resolveBorrow().account.id;
  await swApi.overviewAsync();
  const borrowAfter = accApi.resolveBorrow().account.id;
  check('回写后借用源跟着激活号改变', borrowBefore === 'idB' && borrowAfter === 'idC', {
    borrowBefore,
    borrowAfter
  });
}

console.log('\n[30] 悬浮窗在各种登录状态下都必须看得见（曾整片消失）');
{
  /*
   * 真实缺陷（已修）：renderDot 旧写法是 `if (cur && cur.face)`，
   * 只在「浏览器登录的号在池里命中 **且** 它有头像」时才显示内容，
   * 其余一律走 else 删掉头像与会员徽标 → dock 退化成 34×34 半透明圆里一个 15×15 小点，
   * 浅色主题下 --bg 是 rgba(255,255,255,.56)，压在白底上几乎看不见。
   *
   * 而 cur 为 undefined 恰恰发生在「登录号不在池里 / 已登出」时 ——
   * 用户最需要信号的状态，却渲染成最不可见的样子。用户报的就是「悬浮窗消失了」。
   *
   * 这里用仓库自己的 vm harness 真跑 renderDot，断言 DOM 产出。
   */
  function makeEl(tag, cls, text) {
    const e = {
      tagName: String(tag).toUpperCase(),
      className: cls || '',
      textContent: text === undefined ? '' : text,
      style: {},
      dataset: {},
      children: [],
      parentElement: null,
      title: '',
      src: '',
      referrerPolicy: '',
      classList: {
        _s: new Set(),
        add(c) {
          this._s.add(c);
        },
        remove(c) {
          this._s.delete(c);
        },
        toggle(c, f) {
          if (f) this._s.add(c);
          else this._s.delete(c);
        },
        contains(c) {
          return this._s.has(c);
        }
      },
      appendChild(c) {
        c.parentElement = this;
        this.children.push(c);
        return c;
      },
      insertBefore(c) {
        c.parentElement = this;
        this.children.unshift(c);
        return c;
      },
      remove() {
        if (this.parentElement)
          this.parentElement.children = this.parentElement.children.filter((x) => x !== this);
      },
      addEventListener() {},
      querySelector(sel) {
        const cls = sel.replace('.', '');
        const find = (n) => {
          if (String(n.className).split(' ').includes(cls)) return n;
          for (const c of n.children || []) {
            const r = find(c);
            if (r) return r;
          }
          return null;
        };
        return find(this);
      },
      querySelectorAll() {
        return [];
      }
    };
    return e;
  }

  /** 搭一个只含 .dock-wrap > .dot > .face 的最小 root，并让 root.querySelector 能按类找 */
  function makeRoot() {
    const dot = makeEl('div', 'dot glass');
    dot.appendChild(makeEl('div', 'face'));
    const wrap = makeEl('div', 'dock-wrap');
    wrap.appendChild(makeEl('div', 'dock-tray glass'));
    wrap.appendChild(dot);
    const root = makeEl('div', '');
    root.appendChild(wrap);
    root.querySelector = (sel) => {
      const all = [];
      const walk = (n) => {
        all.push(n);
        (n.children || []).forEach(walk);
      };
      walk(root);
      const cls = sel.replace('.', '');
      return all.find((n) => String(n.className).split(' ').includes(cls)) || null;
    };
    return { root, dot };
  }

  // 用真实存储 seed 驱动真实的 overview()，覆盖四种登录状态
  const VIP_COOKIE = 'SESSDATA=v-sess; DedeUserID=4243790; bili_jct=v-csrf';
  const PLAIN_COOKIE = 'SESSDATA=p-sess; DedeUserID=3494360517708524; bili_jct=p-csrf';

  async function renderSeeded({ accounts, browserMid, activeId = '', borrowId = '' }) {
    const ctx = makeContext({ 'b.accounts': { v: 1, accounts, activeId, borrowId } });
    ctx.document.cookie = 'buvid3=page-dev3' + (browserMid ? '; DedeUserID=' + browserMid : '');
    // dock.js 里的 el() 走 document.createElement；makeContext 的 document 只有 cookie
    ctx.document.createElement = (tag) => makeEl(tag);
    const res = await esbuild.build({
      entryPoints: [path.join(ROOT, 'src/ui/dock.js')],
      bundle: true,
      format: 'cjs',
      platform: 'neutral',
      target: 'es2022',
      write: false,
      logLevel: 'silent'
    });
    let code = res.outputFiles[0].text;
    code = code.replace(/function renderDockTray\(\)[\s\S]*?\n  \}\n/, 'function renderDockTray(){}\n');
    vm.createContext(ctx);
    vm.runInContext(
      `globalThis.__api = (function(){ const module={exports:{}}; const exports=module.exports;\n${code}\n;return module.exports; })();`,
      ctx,
      { filename: 'dock.cjs' }
    );
    const { root, dot } = makeRoot();
    ctx.__api
      .createDockRenderer({
        getRoot: () => root,
        getState: () => ({ ok: true, dot: '', note: '' }),
        onToggleBorrow() {},
        onBorrowChanged() {}
      })
      .renderDot();
    const av = dot.querySelector('dot-avatar');
    const ini = dot.querySelector('dot-initial');
    const vip = dot.querySelector('dot-vip-badge');
    return {
      hasAvatar: dot.classList.contains('has-avatar'),
      img: av ? { referrerPolicy: av.referrerPolicy, src: av.src } : null,
      initial: ini ? ini.textContent : null,
      vip: !!vip
    };
  }

  const withFace = acc('vip-1', VIP_COOKIE, {
    mid: '4243790',
    uname: '绫桜ミク',
    face: 'https://i2.hdslb.com/bfs/face/x.jpg',
    vipStatus: 1
  });
  const noFace = acc('vip-2', VIP_COOKIE, { mid: '4243790', uname: '绫桜ミク', vipStatus: 1 });
  const noName = acc('plain-1', PLAIN_COOKIE, { mid: '3494360517708524', uname: '', vipStatus: 0 });

  const s1 = await renderSeeded({ accounts: [withFace], browserMid: '4243790' });
  check('登录号在池中且有头像 → 显示头像与会员徽标', s1.hasAvatar && !!s1.img && s1.vip, s1);
  check(
    'dock 头像带 no-referrer（与面板账号卡片一致）',
    s1.img && s1.img.referrerPolicy === 'no-referrer',
    s1.img
  );

  const s2 = await renderSeeded({ accounts: [noFace], browserMid: '4243790' });
  check('nav 没返回 face 时退回首字母，绝不留空圆', s2.hasAvatar && !s2.img && s2.initial === '绫', s2);

  const s3 = await renderSeeded({ accounts: [noName], browserMid: '3494360517708524' });
  check('无头像且无昵称时退到 mid 首字符', s3.hasAvatar && !s3.img && s3.initial === '3', s3);

  const s4 = await renderSeeded({ accounts: [withFace], browserMid: '' });
  check(
    '已登出（无 cur）时仍可见：保留圆点本体，不渲染头像',
    !s4.hasAvatar && !s4.img && s4.initial === null,
    s4
  );
}

console.log('\n[32] 删除最后一个账号清理旧版镜像，不再 via migrateLegacy 复活');
{
  const ctx = makeContext({
    'b.cookie': B_COOKIE,
    'b.lastAccount': { mid: '222', uname: 'VIP_B', vipStatus: 1, at: Date.now() },
    ...seedPool([acc('idB', B_COOKIE, { mid: '222', uname: 'VIP_B', vipStatus: 1 })], { activeId: 'idB' })
  });
  const sw = await load('src/core/switcher.js', ctx);
  const res = sw.forgetAccount('idB');
  check('删除最后一个账号成功', res.ok === true && res.wasBorrow === true, res);
  check('旧版 b.cookie 镜像已被清空', !ctx.__store.get('b.cookie'), ctx.__store.get('b.cookie'));
  check('再次读取 overview 保持空池不复活', sw.overview().rows.length === 0, sw.overview().rows);
}

console.log('\n[33] 粘贴无 DedeUserID 的新 SESSDATA 探完 nav 后按 mid 自动合并去重');
{
  const ctx = makeContext(
    seedPool([acc('old-id', B_COOKIE, { mid: '222', uname: 'VIP_B', label: '主力号', vipStatus: 1 })], {
      activeId: 'old-id',
      borrowId: 'old-id'
    })
  );
  ctx.document.cookie = 'buvid3=dev3; DedeUserID=111';
  ctx.GM_xmlhttpRequest = (opts) => {
    const isB = String(opts.cookie || '').includes('b-sess-new');
    opts.onload({
      status: 200,
      responseText: JSON.stringify({
        code: 0,
        data: isB
          ? { mid: 222, uname: 'VIP_B', vipStatus: 1, vipType: 2, face: 'https://f/b.jpg' }
          : { mid: 111, uname: 'A', vipStatus: 0, vipType: 0 }
      }),
      responseHeaders: ''
    });
  };
  const sw = await load('src/core/switcher.js', ctx);
  const r = await sw.saveAccount('SESSDATA=b-sess-new; bili_jct=b-csrf-new');
  const o = sw.overview();
  check('保存并探测新 SESSDATA 成功且标记为更新已有账号', r.ok === true && r.isNew === false, r);
  check('池内按 mid 合并后仍只有 1 条记录', o.rows.length === 1, o.rows);
  check('保留原账号自定义备注与借用绑定', o.rows[0].label === '主力号' && o.borrowId === r.id, o);
}

console.log(
  '\n[34] 浏览器登录态与账号池双向同步（启动同步 / 30s 缓存失效 / GM.cookie.list 凭据回刷与一键入池）'
);
{
  const OLD_A = 'SESSDATA=a-expired; DedeUserID=111; bili_jct=a-old-csrf';
  const ctx = makeContext(
    seedPool(
      [
        acc('idA', OLD_A, { mid: '111', uname: '旧昵称', vipStatus: 0, invalid: true }),
        acc('idB', B_COOKIE, { mid: '222', uname: 'VIP_B', vipStatus: 1 })
      ],
      { activeId: 'idB' }
    )
  );
  ctx.document.cookie = 'buvid3=dev3; DedeUserID=111; bili_jct=a-fresh-csrf';
  ctx.__browserCookies.set('SESSDATA', { value: 'a-fresh-sess', domain: '.bilibili.com', httpOnly: true });
  ctx.__browserCookies.set('bili_jct', { value: 'a-fresh-csrf', domain: '.bilibili.com' });
  ctx.__browserCookies.set('DedeUserID', { value: '111', domain: '.bilibili.com' });
  ctx.__browserCookies.set('sid', { value: 'a-fresh-sid', domain: '.bilibili.com' });

  let navMid = 111;
  let navVip = 1;
  let navCalls = 0;
  ctx.GM_xmlhttpRequest = (opts) => {
    navCalls++;
    opts.onload({
      status: 200,
      responseText: JSON.stringify({
        code: 0,
        data: navMid
          ? {
              mid: navMid,
              uname: navMid === 111 ? '新昵称A' : navMid === 333 ? '新号C' : 'VIP_B',
              face: 'https://f/new.jpg',
              vipStatus: navVip,
              vipType: navVip ? 2 : 0,
              vipDueDate: navVip ? 4102444800000 : 0
            }
          : null
      }),
      responseHeaders: ''
    });
  };
  const sw = await load('src/core/switcher.js', ctx);

  // 1) 启动期同步对齐 activeId
  const bootSync = sw.syncActiveFromCookie();
  check('syncActiveFromCookie 立即对齐 activeId 到浏览器号', bootSync.changed === true, bootSync);

  // 2) overviewAsync 自动回刷浏览器新鲜凭据（含 HttpOnly SESSDATA）并自愈 invalid
  const o1 = await sw.overviewAsync();
  const rowA = o1.rows.find((r) => r.mid === '111');
  check('浏览器新鲜 SESSDATA 自动回刷并清除 invalid', !!rowA && !rowA.invalid && rowA.vip === true, rowA);
  check(
    '池内昵称同步更新且 isActive 与 browserMid 一致',
    rowA.uname === '新昵称A' && rowA.isActive === true,
    o1
  );
  const storedPool = ctx.__store.get('b.accounts');
  const storedA = storedPool.accounts.find((a) => a.mid === '111');
  check(
    '池内实际 Cookie 已更新为新鲜 SESSDATA 与 bili_jct 且不存入临时 sid',
    storedA.cookie.includes('a-fresh-sess') &&
      storedA.cookie.includes('a-fresh-csrf') &&
      !storedA.cookie.includes('sid='),
    storedA.cookie
  );

  // 3) 30 秒缓存期内浏览器原地切到不在池内的新号 C（document.cookie 变化）→ 立即破缓存并可一键入池
  navMid = 333;
  navVip = 0;
  ctx.document.cookie = 'buvid3=dev3; DedeUserID=333; bili_jct=c-csrf';
  ctx.__browserCookies.set('SESSDATA', { value: 'c-sess', domain: '.bilibili.com', httpOnly: true });
  ctx.__browserCookies.set('bili_jct', { value: 'c-csrf', domain: '.bilibili.com' });
  ctx.__browserCookies.set('DedeUserID', { value: '333', domain: '.bilibili.com' });
  const navBefore = navCalls;
  const o2 = await sw.overviewAsync();
  check('30s 内 cookie 变更立刻重查 nav', navCalls > navBefore, { navBefore, navCalls });
  check(
    '新号 C 经 GM.cookie.list 读到 HttpOnly SESSDATA 后 canAutoImport=true',
    o2.browserMid === '333' && !o2.inPool && o2.canAutoImport === true,
    o2
  );

  // 4) 30 秒内浏览器退出登录（DedeUserID 消失）→ 立即反映未登录，不残留旧 active
  ctx.document.cookie = 'buvid3=dev3';
  ctx.__browserCookies.clear();
  navMid = 0;
  const oSyncLogout = sw.overview();
  check(
    '退出登录后同步 overview 不再残留旧 browserMid',
    oSyncLogout.browserMid === '' && oSyncLogout.rows.every((r) => !r.isActive),
    oSyncLogout
  );
}

console.log('\n[35] transport 显式 anonymous:true 在未传 cookie 时仍然生效');
{
  const ctx = makeContext();
  let captured = null;
  ctx.GM_xmlhttpRequest = (opts) => {
    captured = opts;
    opts.onload({ status: 200, responseText: '{"code":0}', responseHeaders: '' });
  };
  const tr = await load('src/core/transport.js', ctx);
  await tr.httpRequest({
    method: 'GET',
    url: 'https://passport.bilibili.com/x/passport-login/web/qrcode/generate',
    anonymous: true
  });
  check(
    '未传 cookie 但显式 anonymous:true 时传递 anonymous:true',
    captured && captured.anonymous === true,
    captured
  );
}

console.log('\n[36] saveAccount / testAccount 直接解析 JSON 与 12 列 TSV（绕过 UI 防抖也能导入）');
{
  const ctx = makeContext();
  ctx.GM_xmlhttpRequest = (opts) => {
    opts.onload({
      status: 200,
      responseText: JSON.stringify({ code: 0, data: { mid: 222, uname: 'VIP_B', vipStatus: 1, vipType: 2 } }),
      responseHeaders: ''
    });
  };
  const sw = await load('src/core/switcher.js', ctx);
  const tsv =
    'SESSDATA\tb-tsv-sess\t.bilibili.com\t/\t2027-01-01\t10\t✓\t✓\tLax\tMedium\n' +
    'bili_jct\tb-tsv-csrf\t.bilibili.com\t/\t2027-01-01\t10\t\t✓\tLax\tMedium\n' +
    'DedeUserID\t222\t.bilibili.com\t/\t2027-01-01\t3\t\t✓\tLax\tMedium';
  const rTsv = await sw.saveAccount(tsv);
  const saved = ctx.__store.get('b.accounts').accounts[0];
  check(
    '12 列 TSV 直接保存成功且仅保留 Name/Value',
    rTsv.ok && saved.cookie.includes('SESSDATA=b-tsv-sess') && !saved.cookie.includes('.bilibili.com'),
    saved && saved.cookie
  );

  const jsonStr = JSON.stringify([
    { name: 'SESSDATA', value: 'b-json-sess' },
    { name: 'bili_jct', value: 'b-json-csrf' },
    { name: 'DedeUserID', value: '222' }
  ]);
  const rJson = await sw.testAccount(jsonStr);
  check('Chrome JSON 格式直接仅验证成功', rJson.ok === true && rJson.account.mid === '222', rJson);
}

console.log('\n[37] 软登出校验：GM.cookie.delete 静默失效时必须回报 ok=false 放行原生退出');
{
  const ctx = makeContext();
  ctx.__browserCookies.set('SESSDATA', { value: 'still-alive', domain: '.bilibili.com', httpOnly: true });
  ctx.GM.cookie.delete = (_details, cb) => {
    // 模拟管理器未授予 HttpOnly 权限时静默忽略 delete 但正常回调
    if (cb) cb();
  };
  const bc = await load('src/core/browser-cookie.js', ctx);
  const res = await bc.clearBrowserIdentityCookies();
  check('SESSDATA 仍存在时 clearBrowserIdentityCookies 返回 ok=false', res.ok === false, res);
}

console.log('\n[38] overviewAsync 在途期间 invalidateBrowserWho 后旧 nav 响应不得污染缓存');
{
  const ctx = makeContext(
    seedPool([acc('idA', A_COOKIE, { mid: '111', uname: 'A', vipStatus: 0 })], { activeId: 'idA' })
  );
  let resolveSlow = null;
  ctx.GM_xmlhttpRequest = (opts) => {
    if (!resolveSlow) {
      new Promise((r) => {
        resolveSlow = r;
      }).then((mid) => {
        opts.onload({
          status: 200,
          responseText: JSON.stringify({ code: 0, data: { mid, uname: 'U' + mid, vipStatus: 0 } }),
          responseHeaders: ''
        });
      });
    } else {
      opts.onload({
        status: 200,
        responseText: JSON.stringify({ code: 0, data: { mid: 222, uname: 'NewB', vipStatus: 1 } }),
        responseHeaders: ''
      });
    }
  };
  const sw = await load('src/core/switcher.js', ctx);
  const p1 = sw.overviewAsync();
  // 在第一个 nav 返回前切号并使缓存失效
  ctx.document.cookie = 'buvid3=dev3; DedeUserID=222';
  sw.invalidateBrowserWho();
  resolveSlow(111);
  await p1;
  const o2 = await sw.overviewAsync();
  check('失效后的旧响应未污染 browserWhoCache', o2.browserMid === '222', o2.browserMid);
}

console.log('\n[39] 加密备份保留并恢复 manual borrowId 与 activeId');
{
  const ctx1 = makeContext(
    seedPool(
      [
        acc('idA', A_COOKIE, { mid: '111', uname: 'A', vipStatus: 0 }),
        acc('idB', B_COOKIE, { mid: '222', uname: 'B', vipStatus: 1 })
      ],
      { activeId: 'idA', borrowId: 'idB' }
    )
  );
  Object.assign(ctx1, {
    crypto: globalThis.crypto,
    btoa: globalThis.btoa,
    atob: globalThis.atob,
    TextEncoder: globalThis.TextEncoder,
    TextDecoder: globalThis.TextDecoder,
    Uint8Array: globalThis.Uint8Array
  });
  const sw1 = await load('src/core/switcher.js', ctx1);
  const exp = await sw1.exportEncryptedBackup('pwd-1234');

  const ctx2 = makeContext({});
  Object.assign(ctx2, {
    crypto: globalThis.crypto,
    btoa: globalThis.btoa,
    atob: globalThis.atob,
    TextEncoder: globalThis.TextEncoder,
    TextDecoder: globalThis.TextDecoder,
    Uint8Array: globalThis.Uint8Array
  });
  const sw2 = await load('src/core/switcher.js', ctx2);
  await sw2.importEncryptedBackup(exp.text, 'pwd-1234', { applySettings: true });
  const o2 = sw2.overview();
  check(
    '导入备份后恢复手动借用锁定 borrowMode=manual 且指向 B',
    o2.borrowMode === 'manual' && o2.rows.find((r) => r.id === o2.borrowId)?.mid === '222',
    o2
  );
  check('导入备份后恢复 activeId 指向 A', o2.rows.find((r) => r.id === o2.activeId)?.mid === '111', o2);
}

console.log('\n[40] syncBrowserCredsIntoPool 不因缺 bili_jct 的局部读取覆盖健康完整账号');
{
  const ctx = makeContext(
    seedPool([acc('idA', A_COOKIE, { mid: '111', uname: 'A', vipStatus: 0, invalid: false })], {
      activeId: 'idA'
    })
  );
  ctx.document.cookie = 'buvid3=dev3; DedeUserID=111';
  ctx.__browserCookies.set('SESSDATA', { value: 'a-new-no-csrf', domain: '.bilibili.com', httpOnly: true });
  ctx.__browserCookies.set('DedeUserID', { value: '111', domain: '.bilibili.com' });
  ctx.GM_xmlhttpRequest = (opts) => {
    opts.onload({
      status: 200,
      responseText: JSON.stringify({ code: 0, data: { mid: 111, uname: 'A', vipStatus: 0 } }),
      responseHeaders: ''
    });
  };
  const sw = await load('src/core/switcher.js', ctx);
  await sw.overviewAsync();
  const storedA = ctx.__store.get('b.accounts').accounts[0];
  check(
    '保留原有含 bili_jct 的完整凭据',
    storedA.cookie.includes('bili_jct=a-csrf') && storedA.cookie.includes('SESSDATA=a-sess'),
    storedA.cookie
  );
}

console.log('\n[41] 备份自定义 iter、checkedAt 保留、非法枚举拒绝与空 borrowId 解除锁定');
{
  const attachCrypto = (c) => {
    c.crypto = globalThis.crypto;
    c.btoa = globalThis.btoa;
    c.atob = globalThis.atob;
    c.TextEncoder = globalThis.TextEncoder;
    c.TextDecoder = globalThis.TextDecoder;
    c.Uint8Array = globalThis.Uint8Array;
    return c;
  };
  const ctx = attachCrypto(
    makeContext(
      seedPool([acc('idA', A_COOKIE, { mid: '111', uname: 'A', vipStatus: 0 })], {
        activeId: 'idA',
        borrowId: 'idA'
      })
    )
  );
  const bakApi = await load('src/core/backup.js', ctx);
  const swApi = await load('src/core/switcher.js', ctx);
  const accApi = await load('src/core/accounts.js', ctx);

  // 1) 自定义 iter=50000 的加密信封可正常解密
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const baseKey = await globalThis.crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode('0000'),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  const key = await globalThis.crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 50000, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt']
  );
  const knownTs = 1700000000000;
  const plainObj = {
    exportedAt: knownTs,
    borrowId: '',
    borrowMid: '',
    accounts: [
      { cookie: 'SESSDATA=s3; DedeUserID=303; bili_jct=j3', mid: '303', uname: 'U3', checkedAt: knownTs }
    ],
    settings: { quality: 'bogus', codec: 'invalid', borrowScope: 'hacked', cdnMode: 'nope' }
  };
  const cipher = new Uint8Array(
    await globalThis.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      new TextEncoder().encode(JSON.stringify(plainObj))
    )
  );
  const toB64 = (b) => Buffer.from(b).toString('base64');
  const customEnv = JSON.stringify({
    format: 'bili-toolkit-backup',
    v: 1,
    kdf: 'PBKDF2-SHA256',
    iter: 50000,
    alg: 'AES-GCM',
    salt: toB64(salt),
    iv: toB64(iv),
    data: toB64(cipher)
  });

  const dec = await bakApi.decryptBackup(customEnv, '0000');
  check('decryptBackup 尊重信封自定义 iter=50000', dec.accounts.length === 1, dec);

  await swApi.importEncryptedBackup(customEnv, '0000', { applySettings: true });
  const importedU3 = accApi.list().find((a) => a.mid === '303');
  check('导入备份保留原始 checkedAt 时间戳', importedU3 && importedU3.checkedAt === knownTs, importedU3);
  check(
    'applySettings 且空 borrowId/borrowMid 时解除手动借用锁定',
    accApi.pool().borrowId === '',
    accApi.pool()
  );
  check('非法 quality 枚举被拒绝写入', ctx.GM_getValue('b.quality', 'max') === 'max');
  check('非法 codec 枚举被拒绝写入', ctx.GM_getValue('b.codec', 'auto') === 'auto');
  check('非法 borrowScope 枚举被拒绝写入', ctx.GM_getValue('b.borrowScope', 'all') === 'all');
  check('非法 cdnMode 枚举被拒绝写入', ctx.GM_getValue('b.cdnMode', 'off') === 'off');
}

console.log('\n[42] 同号凭据轮换同步、切号/软登出前落盘及不可读 HttpOnly 漂移告警');
{
  const A_ROT = 'SESSDATA=a-old-sess; DedeUserID=111; bili_jct=a-old-csrf';
  const ctx = makeContext(
    seedPool(
      [
        acc('idA', A_ROT, { mid: '111', uname: 'A', vipStatus: 0 }),
        acc('idB', B_COOKIE, { mid: '222', uname: 'B', vipStatus: 1 })
      ],
      { activeId: 'idA' }
    )
  );
  ctx.document.cookie = 'DedeUserID=111; bili_jct=a-old-csrf; sid=temp-sid';
  ctx.__browserCookies.set('SESSDATA', { value: 'a-old-sess', domain: '.bilibili.com', httpOnly: true });
  ctx.__browserCookies.set('bili_jct', { value: 'a-old-csrf', domain: '.bilibili.com' });
  ctx.__browserCookies.set('DedeUserID', { value: '111', domain: '.bilibili.com' });
  ctx.__browserCookies.set('sid', { value: 'temp-sid', domain: '.bilibili.com' });

  const sw = await load('src/core/switcher.js', ctx);
  const accApi = await load('src/core/accounts.js', ctx);

  // 1) 无变化时零写入快速返回（即使浏览器 sid 与池内不同也不误写）
  const rNoop = await sw.syncBrowserSessionToPool();
  check(
    '凭据一致时 syncBrowserSessionToPool 零写入',
    rNoop.synced === false && rNoop.drifted === false,
    rNoop
  );

  // 2) 同号轮换（DedeUserID 不变，SESSDATA + bili_jct 更新）→ 身份签名变化并同步回池
  const sigBefore = sw.readCookieIdentitySig();
  ctx.document.cookie = 'DedeUserID=111; bili_jct=a-rot1-csrf';
  ctx.__browserCookies.set('SESSDATA', { value: 'a-rot1-sess', domain: '.bilibili.com', httpOnly: true });
  ctx.__browserCookies.set('bili_jct', { value: 'a-rot1-csrf', domain: '.bilibili.com' });
  check('同号 bili_jct 轮换时 readCookieIdentitySig 发生变化', sw.readCookieIdentitySig() !== sigBefore);
  const rSync = await sw.syncBrowserSessionToPool();
  const aAfterSync = accApi.list().find((a) => a.mid === '111');
  check(
    '轮换凭据已自动同步入池且不含 sid',
    rSync.synced === true &&
      aAfterSync.cookie.includes('a-rot1-sess') &&
      aAfterSync.cookie.includes('a-rot1-csrf') &&
      !aAfterSync.cookie.includes('sid='),
    { rSync, cookie: aAfterSync && aAfterSync.cookie }
  );

  // 3) 切号前落盘：未提前 sync 时直接 switchLoginTo(idB)，先保存 A 的最新轮换凭据再切 B
  ctx.document.cookie = 'DedeUserID=111; bili_jct=a-rot2-csrf';
  ctx.__browserCookies.set('SESSDATA', { value: 'a-rot2-sess', domain: '.bilibili.com', httpOnly: true });
  ctx.__browserCookies.set('bili_jct', { value: 'a-rot2-csrf', domain: '.bilibili.com' });
  const swToB = await sw.switchLoginTo('idB');
  const aAfterSwitch = accApi.list().find((a) => a.mid === '111');
  check(
    '切号覆盖浏览器前已将 A 的最新轮换凭据保存回池',
    swToB.ok &&
      aAfterSwitch.cookie.includes('a-rot2-sess') &&
      aAfterSwitch.cookie.includes('a-rot2-csrf') &&
      !ctx.__browserCookies.has('sid'),
    { swToB, cookie: aAfterSwitch && aAfterSwitch.cookie }
  );

  // 4) 软登出前落盘：B 在浏览器发生轮换后直接 softLogout()，先保存 B 的最新轮换凭据再清空
  ctx.document.cookie = 'DedeUserID=222; bili_jct=b-rot1-csrf';
  ctx.__browserCookies.set('SESSDATA', { value: 'b-rot1-sess', domain: '.bilibili.com', httpOnly: true });
  ctx.__browserCookies.set('bili_jct', { value: 'b-rot1-csrf', domain: '.bilibili.com' });
  ctx.__browserCookies.set('DedeUserID', { value: '222', domain: '.bilibili.com' });
  const outRes = await sw.softLogout();
  const bAfterLogout = accApi.list().find((a) => a.mid === '222');
  check(
    '软登出清空浏览器前已将 B 的最新轮换凭据保存回池',
    outRes.ok &&
      !ctx.__browserCookies.has('SESSDATA') &&
      bAfterLogout.cookie.includes('b-rot1-sess') &&
      bAfterLogout.cookie.includes('b-rot1-csrf'),
    { outRes, cookie: bAfterLogout && bAfterLogout.cookie }
  );

  // 5) 管理器不可读 HttpOnly SESSDATA 且同号 bili_jct 已漂移 → 不混拼、返回 drifted=true
  const ctxBlind = makeContext(
    seedPool([acc('idA', A_ROT, { mid: '111', uname: 'A', vipStatus: 0 })], { activeId: 'idA' })
  );
  ctxBlind.document.cookie = 'DedeUserID=111; bili_jct=a-drifted-csrf';
  ctxBlind.GM.cookie.list = (_d, cb) => cb([], null); // 模拟未授 HttpOnly 权限
  const swBlind = await load('src/core/switcher.js', ctxBlind);
  const accBlind = await load('src/core/accounts.js', ctxBlind);
  const rDrift = await swBlind.syncBrowserSessionToPool();
  const ovDrift = swBlind.overview();
  const storedBlind = accBlind.list().find((a) => a.mid === '111');
  check(
    '不可读 HttpOnly 且 bili_jct 漂移时回报 drifted=true 且不污染池内旧 SESSDATA',
    rDrift.synced === false &&
      rDrift.drifted === true &&
      ovDrift.credDrifted === true &&
      storedBlind.cookie.includes('a-old-sess') &&
      storedBlind.cookie.includes('a-old-csrf'),
    { rDrift, credDrifted: ovDrift.credDrifted, cookie: storedBlind && storedBlind.cookie }
  );
}

console.log('\n[43] 同号轮换后 checkedAt 自动刷新、重探前先同步新凭据与漂移提示');
{
  const A_OLD = 'SESSDATA=a-old-43; DedeUserID=111; bili_jct=a-csrf-43';
  const ctx = makeContext(
    seedPool([acc('idA', A_OLD, { mid: '111', uname: 'A', vipStatus: 0, checkedAt: 1000 })], {
      activeId: 'idA'
    })
  );
  let poolWrites = 0;
  const origSetValue = ctx.GM_setValue;
  ctx.GM_setValue = (k, v) => {
    if (k === 'b.accounts') poolWrites++;
    return origSetValue(k, v);
  };
  ctx.document.cookie = 'DedeUserID=111; bili_jct=a-new-csrf-43';
  ctx.__browserCookies.set('SESSDATA', { value: 'a-new-sess-43', domain: '.bilibili.com', httpOnly: true });
  ctx.__browserCookies.set('bili_jct', { value: 'a-new-csrf-43', domain: '.bilibili.com' });
  ctx.__browserCookies.set('DedeUserID', { value: '111', domain: '.bilibili.com' });
  ctx.GM_xmlhttpRequest = (opts) => {
    opts.onload({
      status: 200,
      responseText: JSON.stringify({ code: 0, data: { mid: 111, uname: 'A', vipStatus: 0 } }),
      responseHeaders: ''
    });
  };
  const sw = await load('src/core/switcher.js', ctx);
  const accApi = await load('src/core/accounts.js', ctx);

  // 1) syncBrowserSessionToPool 将 checkedAt 置 0 后，overviewAsync 即使资料未变也会刷回新鲜 checkedAt
  const sr = await sw.syncBrowserSessionToPool();
  const afterSyncOnly = accApi.list().find((a) => a.mid === '111');
  check(
    'syncBrowserSessionToPool 轮换后 checkedAt 归零',
    sr.synced === true && afterSyncOnly.checkedAt === 0
  );
  const ov1 = await sw.overviewAsync();
  const row1 = ov1.rows.find((r) => r.mid === '111');
  check(
    'overviewAsync 复核同份 SESSDATA 后刷新 checkedAt 并清除 stale',
    row1 && row1.checkedAt > 0 && row1.stale === false,
    row1
  );
  poolWrites = 0;
  await sw.overviewAsync();
  check('checkedAt 已新鲜且资料未变时 overviewAsync 零写入', poolWrites === 0, poolWrites);

  // 2) 超过 24h 的 stale 账号在同号 SESSDATA 一致时，overviewAsync 直接刷新 checkedAt
  const pStale = accApi.pool();
  pStale.accounts[0].checkedAt = Date.now() - 25 * 60 * 60 * 1000;
  accApi.savePool(pStale);
  const ov2 = await sw.overviewAsync();
  const row2 = ov2.rows.find((r) => r.mid === '111');
  check('超 24h stale 账号经 overviewAsync 自动刷新 checkedAt', row2 && row2.stale === false, row2);

  // 3) 手动 reprobe(oldId)：浏览器轮换且可读 HttpOnly 时先同步新凭据并用新 id 探测
  const oldId = accApi.list().find((a) => a.mid === '111').id;
  ctx.document.cookie = 'DedeUserID=111; bili_jct=a-rot-reprobe-csrf';
  ctx.__browserCookies.set('SESSDATA', {
    value: 'a-rot-reprobe-sess',
    domain: '.bilibili.com',
    httpOnly: true
  });
  ctx.__browserCookies.set('bili_jct', { value: 'a-rot-reprobe-csrf', domain: '.bilibili.com' });
  const rRep = await sw.reprobe(oldId);
  const newAcc = accApi.list().find((a) => a.mid === '111');
  check(
    'reprobe(oldId) 先同步浏览器新凭据并用新 id 探测成功',
    rRep.ok === true &&
      rRep.synced === true &&
      rRep.id === newAcc.id &&
      newAcc.id !== oldId &&
      newAcc.cookie.includes('a-rot-reprobe-sess'),
    { rRep, oldId, newId: newAcc && newAcc.id, cookie: newAcc && newAcc.cookie }
  );

  // 4) 不可读 HttpOnly 且 bili_jct 漂移时，reprobe / reprobeAll 标记 drifted 且不覆盖旧凭据
  const ctxBlind = makeContext(
    seedPool(
      [
        acc('idA', A_OLD, { mid: '111', uname: 'A', vipStatus: 0 }),
        acc('idB', B_COOKIE, { mid: '222', uname: 'B', vipStatus: 1 })
      ],
      { activeId: 'idA' }
    )
  );
  ctxBlind.document.cookie = 'DedeUserID=111; bili_jct=a-drifted-43';
  ctxBlind.GM.cookie.list = (_d, cb) => cb([], null);
  ctxBlind.GM_xmlhttpRequest = (opts) => {
    const isB = String((opts.headers && opts.headers.Cookie) || opts.cookie || '').includes('b-sess');
    opts.onload({
      status: 200,
      responseText: JSON.stringify({
        code: 0,
        data: isB ? { mid: 222, uname: 'B', vipStatus: 1 } : { mid: 111, uname: 'A', vipStatus: 0 }
      }),
      responseHeaders: ''
    });
  };
  const swBlind = await load('src/core/switcher.js', ctxBlind);
  const accBlind = await load('src/core/accounts.js', ctxBlind);
  const rBlind = await swBlind.reprobe('idA');
  const steps = [];
  const allBlind = await swBlind.reprobeAll((s) => steps.push(s));
  const storedBlind = accBlind.list().find((a) => a.mid === '111');
  check(
    '不可读 HttpOnly 漂移时 reprobe 标记 drifted=true 且保留池内旧凭据',
    rBlind.ok === true && rBlind.drifted === true && storedBlind.cookie.includes('a-old-43'),
    { rBlind, cookie: storedBlind && storedBlind.cookie }
  );
  check(
    '不可读 HttpOnly 漂移时 reprobeAll 返回 driftedCount=1 且透传 step.drifted',
    allBlind.driftedCount === 1 &&
      steps.some((s) => s.account.id === 'idA' && s.drifted === true) &&
      steps.some((s) => s.account.id === 'idB' && s.drifted === false),
    { allBlind, steps }
  );
}

if (failed) {
  console.error(`\x1b[31m${failed} 项失败\x1b[0m`);
  process.exit(1);
}
console.log('\x1b[32m全部通过\x1b[0m');
