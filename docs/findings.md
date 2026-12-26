# 实测结论

本文只记录**用真实请求/真实数据验证过的事实**，不含设想与计划。

每条都标了复验命令。服务端行为会变，**结论与代码冲突时，先跑复验命令，不要相信本文**。

| 复验命令 | 需要凭证 | 覆盖 |
|---|---|---|
| `npm run verify:online` | 否 | §1 §2 §4 §5 §6 §7 |
| `npm run verify:local` | 是（仅本机，输出脱敏） | §3 §5 |
| `npm test` | 否 | §8 §9 §12 §13 §15 §16 §17 §18 |
| `npm run verify:cookie` | 是（仅本机） | §16 |
| `node tools/player-keys.mjs` | 否 | §20 |
| `npm run harness` | 否 | §14 |

最近一次全量复验：**2026-10-10**（§25 预热部分已按 v1.5.1 代码更新）

---

## §1 wbi 密钥的真实来源是 `nav`，不是 `wbi/img`

**结论**：`/x/web-interface/wbi/img` 已下线（HTTP 404），密钥在
`/x/web-interface/nav` 响应的 `data.wbi_img.img_url` / `.sub_url`。

**影响**：`session.js` 的 `ensureMixinKey()` 以 nav 为主源，旧端点仅兜底。
密钥拿不到时代理退回原始参数 —— 表现为「代理有反应、画质永不升级」且无线索。

**复验**：`npm run verify:online` 第 [0] [1] 段（`[0]` 是信息性的：旧端点若恢复会打印提示）。

---

## §2 `w_rid` 当前不被服务端强制校验

**结论**：同一个 playurl 请求，带正确签名 / `w_rid` 全零 / 完全不带 `w_rid`，**三种都返回 `code=0`**。

**影响**：重签 `w_rid` 保留只为「万一恢复校验」，改参数后重签总是安全的。
**不要把它当成当前生效的必要步骤**，也别写成「不重签必然 -403」（仓库早期注释就是这么写的，是错的）。

**复验**：`npm run verify:online` 第 [4] 段（只记录事实，不作断言）。

---

## §3 画质需要两个条件，缺一不可

**结论**：Cookie 决定 dash 里**有没有**高码流，`qn` 决定播放器**选哪一路**。

实测（`verify:local`，BV1PTHS6MEC5 / cid=42560719352）：

| 场景 | quality | 结果 |
|---|---|---|
| A（非会员）+ 页面原始参数 `qn=32` | 32 | 480P |
| B（大会员）+ **同样** `qn=32` | 32 | **480P，画质纹丝不动** |
| B（大会员）+ 抬高参数 `qn=127` + 重签 | 120 | **4K** |

第二行是关键：只换 Cookie 不抬 `qn`，画质完全不变 —— 这就是「借到了身份却没画质」的成因。

**匿名侧**（`verify:online`）：`qn` 取 16 / 32 / 64 / 127 时 `dash.video ids` 恒为
`[32,32,32,16,16,16]`。所以匿名态**最大流恒为 32（480P）**，抬 `qn` 也不会出现 4K 流；
且 `quality` 字段在匿名态**不可信**（回报 64，但 dash 里没有 64 以上的流）。
判断「实际能不能放」要看 `dash.video[].id`，不要看 `quality`。

**复验**：`npm run verify:local`（表格）；匿名侧 `npm run verify:online` 第 [3] 段。

---

## §4 `accept_quality` / `support_formats` 不能用来判断账号权益

**结论**：这两个字段**与账号无关**，大会员和匿名拿到的完全一样。但它也不是「固定的完整档位表」，
而是**每部片子自己的档位表**（这一点原来写错了，2026-10-10 实测纠正）：

```
片号            B                        匿名                     dash 最大流 B/匿名
BV1PTHS6MEC5    [120,112,80,64,32,16]    [120,112,80,64,32,16]    120 / 32
BV1hxHR68E24    [116,80,64,32,16]        [116,80,64,32,16]        116 / 32
BV1Xdps6nEhe    [120,116,80,64,32,16]    [120,116,80,64,32,16]    120 / 32
```

**反直觉的点**：响应的 `quality` 与 `accept_quality` 最大值**不相等**（匿名 qn=127 时
`quality=64`，清单里写着 116）。所以两者不能互相反推，唯一可靠的读法是 `dash.video[].id` 的最大值。

**影响**：会员状态只能读 **nav 的 `data.vipStatus`**（`patch.js` 的 `extractVipFromNav()`）。
看到有人用 `accept_quality.includes(120)` 判断大会员，那是错的。
面板「可选档位」用的正是这个字段（随片子变，正好是「这部片子提供哪些档」），实现是对的。

**复验**：`npm run verify:online` 第 [8] 段（已固化为断言）。

---

## §5 `accept_quality` 在 `playurl` 里，不在 `/x/player/wbi/v2` 里

**结论**：**登录态**下请求 `/x/player/wbi/v2`，响应里没有任何 `accept_*` 字段。画质清单只存在于 playurl 响应。

**影响**：`v2` 因此走本地伪装（改写会员字段）、**不走代理**，省掉一次 HTTP 往返。
若将来画质菜单不完整，先复验 `v2` 的 `accept_*` 是否真的出现再决定怎么改。
注意 `mode: 'merge'` **从未实现**，`build.mjs` 会直接拒绝它 —— 别照着旧结论去改。

**复验**：`npm run verify:online` 第 [6] 段（匿名）；`npm run verify:local` 第 [5] 段（登录态）。

---

## §6 区域（港澳台）无法真正解锁

**结论**：`geoip` 的 9 种取值对服务端**毫无影响**。

```
cn / cn_c / oversea / hk / tw / mo / intl / oversea_cn / intl_hk
→ 9 种取值，1 种 ip_region 结果（恒为 "CN"）
```

`nav.ip_region` 由服务端按请求来源 IP 判定。

**影响**：能改的只是**页面渲染形态** —— `rights.area_limit`、`ban_area_show`、`areas[]`，
这些字段恰好都在已拦截的接口里，所以 `region.js` 会改写它们。
**面板文案已写明这条边界，不要夸大宣传。**

例外情况：若用户本身在代理/VPN 之后（请求从境外 IP 发出），服务端会真正放流，
此时该切换等于完整解锁。

**复验**：`npm run verify:online` 第 [7] 段（已固化为断言；服务端哪天开始认 geoip，CI 会立刻失败提醒）。

---

## §7 `SESSDATA` 能否用 `document.cookie` 读到 —— **运行时探测，不写死**

**结论**：取决于环境，不能写死。

**为什么**：早先的结论是「`SESSDATA` 是 HttpOnly，读不到」，但它从未被真实浏览器验证过 ——
唯一的"证据"是 `test/fixtures/harness.html` 里的 mock，而那个 mock 本身就是照着结论写的，
`test/accounts.test.mjs` 又断言 `document.cookie` 里没有 `SESSDATA`。**循环论证。**
用户实测在控制台能看到 `SESSDATA`。

**做法**：`session.js` 的 `readBrowserCookie()` 当场读 `document.cookie`，面板走三条路：

| 探测结果 | 界面 |
|---|---|
| 当前号已在池中 | 给「用它借用」，凭证现成 |
| 不在池中且**读得到** `SESSDATA` | 给「一键加入池子」 |
| 不在池中且**读不到** | 提示从 DevTools 复制 |

**仍然成立**：`GM_cookie.list()` 读 HttpOnly 仅 Tampermonkey beta 支持，见 §12。

**复验**：`tools/cookie-readability-check.js` 粘进 B 站页面控制台执行（只列名字不含值）；
`npm test` 覆盖三种分支（`test/accounts.test.mjs` 第 [14] 组）。

---

## §8 DevTools 复制出来的是 12 列 TSV

**结论**：从 DevTools 的 Cookie 表格里复制，粘到剪贴板的是制表符分隔的 **12 列**：

```
Name ⇥ Value ⇥ Domain ⇥ Path ⇥ Expires ⇥ Size ⇥ HTTPOnly ⇥ Secure ⇥ SameSite ⇥ Priority ⇥ PartitionKey
```

**只能取前两列**。否则 Domain / Path 会被拼进值里，保存后必然失效。

**复验**：`npm test`（`test/cookie-parse.test.mjs` 覆盖 12 列 TSV 解析）。

---

## §9 `bmg_af_sc={"none":{"on":1}}` 会破坏朴素的切分与 JSON 解析

**结论**：该字段的值里同时含 `;` 与 `"`：

- 放进 JSON 文件 → 被引号截断
- 用朴素 `split(';')` 或 `;([\w-]+)=` 正则切分 → 把 `DedeUserID` 的值
  错误粘成 `"42; sid=XXX"`

**解法**（`cookie-parse.js` 已实现）：逐字符扫描 `;`，
只有后面**紧跟合法 cookie 名 + `=`** 时才算真分隔符
（cookie 名不含 `{` `"` `:` `,`，而该字段内部必然出现这些字符）。

**复验**：`npm test`（`test/cookie-parse.test.mjs` 有专门的回归用例）。

---

## §10 抬高参数本身没有被风控拦截

**结论**：`qn=127` + `fnval=4048` + `fourk=1` 直接发出，服务端正常返回 `code=0`，
连续多次未见 `-412`。

**影响**：本项目的参数抬高策略目前是安全的。

**注意**：这与 §2 是一回事 —— 服务端当前既不强制校验 `w_rid`，
也不因为参数被抬高而拒绝。**这两条都是「当前如此」，不是「结构性保证」**，
不要据此认为抬高参数永远不会被拦。

**复验**：`npm run verify:local` 第 [6] 段。

---

## §11 观察但未稳定复现

- 携带 `buvid3` / `bili_ticket` 等风控字段与不携带，常规测试下**响应无差异**。
  但历史上观察到过 `-412`。未能稳定构造复现条件，因此**不下结论**。
  保守做法仍是保留这些字段。
- 逐字段消融显示：只有 `SESSDATA` 影响 playurl；`bili_jct` 是番剧 OGV POST 的必需项。
  **`sid` 绝不能跨账号混用**（多账号改造时尤其注意，详见 §13）。

**复验**：`npm run verify:cookie`（逐字段消融）。

---

## §12 一键切号靠管理器写 Cookie，`document.cookie` 写不了 HttpOnly

**结论**：用户脚本改不了浏览器登录态里的 `SESSDATA`，但**可以**通过管理器 API 写入。

```
document.cookie = 'SESSDATA=...'  → 被 HttpOnly 规则拒绝（写入也无效）
GM.cookie.set({name, value, httpOnly:true})  → 可以
```

能力是分层的，缺一层就少一项能力，**如实降级而不是假装成功**：

| 可用 API | 能覆盖写 | 能删除 |
|---|---|---|
| `GM.cookie.set/delete` | ✔ | ✔ |
| 仅 `GM_setCookie` | ✔ | ✔（用过期时间写） |
| 都没有 | ✘ | ✘ |

**影响**：`switcher.js` 在两种 API 都没有时返回 `unsupported`，面板把「切到此号」
置灰并说明原因，只保留「用它借用」——后者不需要任何 Cookie 写权限。

**注意**：`GM.cookie.list()` 文档明确写着 **HttpOnly 只在 beta 版本可读**。
所以「浏览器实际登录的是谁」这个信息可能读不到，读不到就不显示，
**不能靠它做任何必需功能**（`overviewAsync()` 里读不到时静默降级）。

**复验**：`npm test`（`test/accounts.test.mjs` 第 [10] [12] 组）。

---

## §13 切号必须整组换字段

**结论**：只写 `SESSDATA` 会得到「B 的登录态 + A 的 csrf」，
表现为**番剧 OGV 静默失败**（接口返回 code=0 但没有视频，不报错）。

必须同一账号、一起换的字段：

```
SESSDATA / bili_jct / sid / DedeUserID(+__ckMd5)
```

- `sid` 与 `SESSDATA` 成对的服务端会话，跨账号沿用必然出错（呼应 §11 的消融结论）
- `bili_jct` 是番剧 OGV POST 端点（playview/playurl）的 csrf，与 SESSDATA 同源
- `DedeUserID` 不换的话前端仍按旧号渲染头像与昵称

**还要删**：目标账号没有、而浏览器里有的字段必须显式删除，否则旧字段继续生效。
删除名单必须在**切换前**算（用池内记录的旧账号 Cookie，它就是上次写进去的那份），
切换后再问就只会拿到新值，差集恒为空。

**HttpOnly 只有 `SESSDATA` 一个。真机实测（2026-11-03）。** 两条证据：

1. **干净环境**：`credentials/A.txt`（污染前的 DevTools 12 列导出）第 7 列只有 `SESSDATA` 是 `✓`，
   `bili_jct` / `sid` / `DedeUserID` 全空。
2. **站点源码**：`core.befa0edb.js` 的 axios 拦截器只给 **JSON body** 的 POST 补 csrf，
   取值 `C.get('bili_jct')` 就是解析 `document.cookie` ——
   **站点自己都要从 `document.cookie` 读 `bili_jct`，标成 HttpOnly 它自己也读不到。**
   form-urlencoded 的请求（如点赞 `archive/like`）不走这条，所以不带 csrf 也能成功。

**expires 精度不能用来判断写入方**（该论据已作废）：服务端 `Set-Cookie` 只有秒级精度，
整数无法区分脚本写还是站点写。`DedeUserID` 的 `.739696` 只能证明「带小数的必然不是服务端写的」。
1.3.0 的 `applyAccount` 曾把 `bili_jct` / `sid` 写成 HttpOnly，改代码不会回滚已写坏的属性。

**真机对照（同一账号、同一视频 `BV1i24P6rEmt`）**：`x/v3/fav/resource/deal`（收藏）、
`x/v2/history/toview/add`（稍后再看）、`x/web-interface/coin/add`（投币）三类接口，
csrf 取自页面 `document.cookie`（读不到）时全部 **-111 CSRF 校验失败**，
换成 CDP 拿到的真实值则 code 0 且效果确认。

结论：**故障就出在 HttpOnly 这一个属性上，值与接口都是好的。**
`DedeUserID` / `buvid*` 误加标记同样会让依赖 `document.cookie` 的代码读不到。

**池里没有 bili_jct 的账号不允许切号。** csrf 无法从 SESSDATA 推导（§16），
而切过去之后浏览器里的 csrf 只能来自池内记录，所以缺了就是一个
「能播放、但互动全 -111」的登录态。`switchLoginTo` 直接返回失败。

**csrf 也绝不跨账号补。** `backfillDeviceCookies` 只补设备字段；
`bili_jct` 一律不补 —— `DedeUserID` 是可粘贴、可伪造的普通字段，用它
「证明是同一个号」不成立。同理，借用源没有 csrf 时 `prepare()` 会
**删掉页面自带的 csrf**（query 与 body 都删），而不是把 A 的发给服务端：
`-111` 比「没带 csrf」更难查。

**2026-12-26 实测补充（`sid` 去留确认）**：
- 对 `api.bilibili.com/x/player/wbi/v2` 的**匿名**与**无 `sid` 大会员**请求均返回 `Set-Cookie: sid=<8字符>; Path=/; Domain=bilibili.com`（无 `Expires`/`Max-Age` 的非 HttpOnly 会话 Cookie）。
- 去掉 `sid` 后，`nav`、`nav/stat`、`player/wbi/v2`、`playurl`、`pgc/player/web/v2/playurl`（`quality=125` HDR）全部正常；扫码登录也不下发 `sid`。
- 因此账号池不再存储或写入 `sid`（仅保留 4 个真实身份字段：`SESSDATA` / `bili_jct` / `DedeUserID` / `DedeUserID__ckMd5`），将 `sid` 移至 `SESSION_CLEAR_COOKIE_KEYS` 仅在切号与软登出时顺带删除，由站点自动重发新会话值。

下划线别名 `bili-jct` 在 `sanitizeCookie()` 里归一成 `bili_jct` ——
否则它能骗过上面的守卫，却因为不在写回白名单里而根本写不进浏览器。

**复验**：`npm test`（`test/accounts.test.mjs` 第 [10]/[12c] 组、
`test/cookie-parse.test.mjs` 第 [4] 组、`test/proxy.test.mjs` 第 [4] 组）。

---

## §14 切号后必须刷新页面

**结论**：首屏 SSR 里嵌着旧身份 —— `__INITIAL_STATE__.user` 与 `__playinfo__`
都是服务端按登录态渲染的。

**影响**：不刷新的话界面仍显示旧号，且播放器会先按旧数据播一次再纠正，
表现为「切号后要切一次画质才对」。所以 `switchLoginTo()` 返回 `needReload`，
面板与菜单都在成功后 1.2s 刷新。

**复验**：`npm run harness`（切号后断言触发了刷新）。

---

## §15 借用来源与当前身份是两个独立概念

**结论**：把两者绑死的话，切到无权益号就立刻没有画质 —— 那正是多账号要解决的事。

```
activeId  浏览器当前登录的是谁（一键切号改的就是它）
borrowId  显式指定的借用来源；null = 自动
自动解析   激活号有大会员就用它，没有就从池里挑一个有大会员的
```

自动挑选的三条规则（`accounts.js` 的 `resolveBorrow`）：

1. 显式指定了 `borrowId` → 用它
2. 当前号 `vipStatus === 1` → 用自己
3. 否则从池里找第一个 `vipStatus === 1` 的

**都没有大会员时退回自己**并说明原因，**绝不瞎挑一个** ——
未探测过的号（`checkedAt === 0`）不算「确认没有会员」，但也不会被当成借用源。

**探测缓存 24h**：nav 是按账号计的请求，池里 N 个账号就是 N 次往返，
而会员状态一天之内几乎不变。

**复验**：`npm test`（`test/accounts.test.mjs` 第 [3]–[6] 组）。

---

## §16 设备字段不必存：实测消融 + 它们属于浏览器而非账号

**结论**：逐字段消融后请求 playurl，**除 `SESSDATA` 外全部无影响**
（删 `SESSDATA` → 120/4K 降为 64/720P；`SESSDATA` 单独用即 120/4K，
加上 `DedeUserID` + `bili_jct` 结果完全一致）。

**所以账号池只存 5 个身份字段**：

| 存 | 用途 |
|---|---|
| `SESSDATA` | 登录态，唯一必需 |
| `DedeUserID` / `DedeUserID__ckMd5` | 切号后前端认人 |
| `sid` | 与 SESSDATA 成对，切号必须整组换（§13） |
| `bili_jct` | 番剧 OGV 的 csrf |

**不存**：`buvid3` / `buvid4` / `bili_ticket` / `bili_ticket_expires` / `buvid_fp` /
`b_nut` / `b_lsid` / `_uuid`。

两条独立理由，缺一不可：

1. **实测无用** —— 见上。
2. **它们属于浏览器这台设备，不属于任何账号** —— 存进池子只会在切号时被
   `staleKeysFor()` 算成「旧号残留」删掉，反而破坏浏览器自己的设备指纹。
   **这个 bug 真实发生过**：白名单最初把 `buvid*` 也列了进去，于是每次切号都在删设备字段。

所以 `config.js` 的 `IDENTITY_COOKIE_KEYS` 只含 5 个身份字段，设备字段**既不写也不删**。
借用路径上缺设备字段也不要紧 —— `cookie.js` 的 `backfillDeviceCookies()` 会从当前页面
`document.cookie` 取同名值补上，同一台设备混用是安全的。

**`bili_jct` 无法从 `SESSDATA` 推导**：试过 5 种已知公式（`md5(md5(K+s)+K)` 等）
全部与真实值不匹配，只能从 DevTools 一起复制。

**注意**：消融只覆盖普通视频的 playurl（GET）。番剧 playview 有 GET（新版，无 csrf）
与 POST（旧版，需 csrf）两种形态，`bili_jct` 的作用要在 POST 那里才测得到。

**复验**：`npm run verify:cookie`（逐字段消融 + 最小集对照）。

---

## §17 「知道当前是谁」与「能不能拿到它的 Cookie」是两件事

**结论**：前者一定能做到，后者**取决于环境** —— 所以要运行时探测，不能写死。

| 能力 | 怎么做的 |
|---|---|
| 知道当前登录的是谁 | 用**浏览器自身 Cookie** 请求 `/x/web-interface/nav`，返回 `data.mid` / `uname` / `vipStatus` |
| 拿到当前账号的 Cookie | `document.cookie` —— **因环境而异**，见 §7 |

**易混点**：`GM_xmlhttpRequest` 能**用**浏览器的 Cookie 发请求，但那不等于能**读到**它。
`probeIdentity()` 里的「对照组」正是靠前者拿到浏览器身份的。

**影响**：面板据此分三条路 —— `overviewAsync()` 返回 `inPool`（凭证现成）/
`canAutoImport`（读得到，给「一键加入池子」）/ `needsManualCopy`（读不到，如实提示去 DevTools）。
nav 失败或读不到时静默降级，不阻塞面板。

**注意**：`importBrowserAccount()` 读不到 SESSDATA 时返回 `needManualCopy`，
**绝不用别的东西凑一个假 Cookie**（比如拿 device 字段拼个空壳），那会在切号时把用户踢下线。

**复验**：`npm test`（`test/accounts.test.mjs` 第 [14] 组，三条分支都覆盖）。

---

## §18 重复添加同一账号是去重，不是新增

**结论**：账号 id = `SESSDATA` 的 FNV 哈希，所以同一个号粘贴多少次都只有一条。

```
第一次  → isNew=true，  池内 1 条
第二次  → isNew=false， 池内 1 条，id 相同
```

保留：用户起的 `label`、`addedAt`、没变时的探测结论。
替换：`cookie` 本身。

**换了 Cookie 内容就要连探测结论一起作废**（`vipStatus` / `vipType` / `checkedAt`）：

只清 `checkedAt` 而留着 `vipStatus` 会造成假象 ——
把一份已失效的 Cookie 粘到已有的会员号上、探测失败，
面板却继续显示「大会员」。**这个 bug 真实发生过。**

**复验**：`npm test`（`test/accounts.test.mjs` 第 [13] 组）。

---

## §19 视频字节不在 `api.bilibili.com`，按域名分流就够

**结论**：`playurl` 响应只是 JSON，里面的 `dash.video[].baseUrl` 才指向真正的 CDN。
所以「代理 api 域名」和「代理视频流量」是两件毫不相干的事。

实测（`node tools/cdn-domains.mjs`，国内普通视频）：

```
quality=116，dash 最大流=116
响应引用 38 个主机名，归并后只有 3 条规则：
  18 × bilivideo.cn      （*.mcdn.bilivideo.cn）
  14 × mountaintoys.cn   （b-* / *-edge.mountaintoys.cn，逐个随机）
   6 × bilivideo.com     （upos-sz-* / cn-gddg-ct-*）
```

**一条境外域名都没有。**

**影响：分区规则很简单**

| 域名 | 走不走代理 | 理由 |
|---|---|---|
| `api.bilibili.com` | **走** | 区域判定发生在这里（`rights.area_limit`、以及「给你哪套 CDN」都是这个响应决定的） |
| `api.live.bilibili.com` | **走** | 同理；只有想看港澳台直播才需要 |
| `www.bilibili.com` | 走 | 首屏 SSR 决定页面是不是直接给「地区限制」提示，代理后 UI 才一致；**不是解锁的必要条件** |
| `*.bilivideo.com` / `*.bilivideo.cn` / `*.mountaintoys.cn` | **不走** | 视频字节本体。代理 = 搬几百 MB = 卡 |

代理 `api.bilibili.com` 的代价是每部片几十 KB 的 JSON 和一次往返延迟；
媒体仍由播放器直连 CDN。**「全部代理会卡」的担心，在按域名分流的前提下不成立。**

**例外（别忽略）**：港澳台**独占**内容境内 CDN 根本没有那份资源，
服务端会返回 `upos-hz-mirrorakam.akamaized.net`。这时不代理 CDN 就没得看，
代理了就慢 —— 这是物理限制，不是配置能解决的。
（此条来自 bilimiao2 的文档，未在本仓库实测。）

**复验**：`node tools/cdn-domains.mjs`（需要 B 账号凭证，输出只含域名）。

---

## §20 播放器的画质开关：哪些 key 是真的

**结论**：网上流传的「强制 HDR/8K」脚本里有一批 key 是**虚构的**，
另有一条用 `navigator.userAgent` 冒充 Safari 的做法，是有官方替代的、且有风险的做法。

实测（`node tools/player-keys.mjs`，搜 `core.ba67b466.js` 原文）：

| key | 是否存在 | 原文语义 |
|---|---|---|
| `bilibili_player_force_hdr` | **存在** | `checkDisplayHDRCapability` 里 `parseInt(...)` 与 `matchMedia('(dynamic-range: high)')` 取或 |
| `bilibili_player_force_8k` | **存在** | `if (parseInt(getLocalStorage("bilibili_player_force_8k"),10)) return true;` |
| `enableHEVCError` | **存在** | `"1" !== getSessionStorage("enableHEVCError") && MediaSource.isTypeSupported(HEVC)` |
| `bilibili_player_force_DolbyAtmos&8K&HDR` | **不存在** | 网上脚本编的，写进 localStorage 什么也不会发生 |

**8K 的浏览器门就是要冒充 Safari 的原因**：

```js
if (!checkVideoCapabilitySync({codec,width,height}).supported) return false;   // 硬件能力探测
if (parseInt(getLocalStorage("bilibili_player_force_8k"),10)) return true;      // ← 官方短路
// 下面才是按浏览器类型/版本判断：Safari>=13 / ChromiumEdge>=120 / …
```

所以 `_force_8k` **就是** UA 骗术的正解，不需要冒充。

**三条边界**：

1. `_force_hdr` 只拆掉**显示能力**那一道门，`checkVideoCapabilitySync` 的硬件探测仍在。
   开了也不会让没有 HDR 能力的显示器硬出 HDR —— 它只影响播放器的**判定**，不影响屏幕。
2. `enableHEVCError` 屏蔽后播放器**永远认为 HEVC 可用**。
   真解码不了的机器会从「降级到 AVC 播放」变成「放不出来」。
   有效但有真实代价，不能无条件开。
3. 冒充 Safari 的代价是**真的**：播放器的 Safari 分支围绕 HLS/m3u8 构建，
   而本项目的代理发的是 DASH 响应（`otype=json`）。
   让播放器走 Safari 代码路径 = 去要一个我们没提供的流。
   这类改动的失败模式是「视频彻底放不出来」，是这个脚本最不能犯的错。

**因此**：以上三项**当前均未加入**，理由是它们解决的是「播放器要不要展示这些档」，
而实测（§4、§3）表明决定权在**服务端返回的 dash 里有没有对应的流**。
等真的遇到「流在响应里但播放器不给选」时，再按上面的边界逐条评估。

**复验**：`node tools/player-keys.mjs`（不需要凭证）。

---

## §21 现代番剧播放器 (nanoPlayer) 劫持与 Next.js React 18 客户端水合

**结论**：新版 OGV / 番剧页是 Next.js SSR，首屏内联试看流数据到 `window.__playinfo__`
与 `window.__PLAYURL_HYDRATE_DATA__`。三条硬约束：

1. **水合数据只能就地改**：React 18 水合读 `__PLAYURL_HYDRATE_DATA__`，把它篡改为
   `undefined` 或阻断访问会触发 Minified React Error #418 & #423，选集列表永久卡在骨架屏。
2. **必须 `delete` 而非桩函数**：`nano.createPlayer(config)` 首屏直接消费
   `config.prefetch.playUrl` 与 `config.requestConfig.reqHttpPlayUrlInfo`，绕过 fetch/XHR。
   要显式 `delete` 这两项促使它回落到原生 `this.request` 被代理接管 ——
   桩成返回 `undefined` 的函数会抛 `TypeError: Cannot read properties of undefined (reading 'then')`。
3. **黑屏与 reload 循环**：
   - 番剧组件监听 `Player_PlayUrl_Done` 后执行 `checkToBlock(result)`，未登录下
     `play_video_type` 默认为 `_.None` → 触发 `block()` 注入遮罩 `#big-block-panel`。
     把 `play_video_type` 补为 `'whole'`、`play_detail` 补为 `'PLAY_WHOLE'`，
     并监听 `player_block` 拆除遮罩、恢复 `toggleFeature({ play: false })`。
   - 页面注册了 `Player_Access_Changed → location.reload()`，所以 `player.reloadAccess()`
     会让整个页面陷入刷新循环。必须拦截该刷新监听器的挂载并拔除 `reloadAccess()` 调用。

**复验**：`npm test`（`test/hook.test.mjs` 第 [10] 组）。

---

## §22 视觉无障碍可读性与液态玻璃材质分层

**结论**：半透明液态玻璃 + 双主题必须满足 WCAG AA（正文对比度 ≥ 4.5:1）。

1. **粘性头部**：`.head` 用 `0.72` 半透明背景 + `backdrop-filter: blur(20px)`，
   极端背景（纯黑、纯白弹幕穿越）下实测 7.40:1 与 5.86:1。
2. **紧凑排版**：文本框内嵌多态图标（空时 `📋` 粘贴、输入后 `✕` 清空），
   添加账号按钮收敛为单排三连，避免小屏折行。

**复验**：`npm run check:contrast`。

---

## §23 Cookie 持久化生命周期与 Session Cookie 掉登录态实测

**结论**：`GM_cookie.set` / `document.cookie` 改写登录态时若不显式指定 `expirationDate`
或 `Max-Age`，浏览器会把它当**会话 Cookie** —— 浏览器一完全退出就清空，下次打开回到「未登录」。
账号池本身在管理器持久化存储（`GM_setValue`）里，所以点「切换此号」又能写回。

**做法**：写入身份字段时显式设 180 天有效期（`DEFAULT_TTL_SEC`）。
本地 TTL 长于服务端真实会话也安全 —— 服务端判定 SESSDATA 过期会直接回 `code=-101`，本地高估无副作用。

**不做开机自愈写回**：若初始化时检测到未登录就强行注入池内账号，用户在 B 站主动
「退出登录」后一刷新又被登录回去，形成「无法退出登录」死循环。让 Cookie 自带持久化寿命、
交由浏览器原生管理（RFC 6265）是最安全的设计。

**复验**：`npm test`（`test/accounts.test.mjs` 第 [10] 组）。

---

## §24 B 站生产环境退出登录与软登出机制设计

**结论**：顶栏「退出登录」会向 Passport 发注销请求。链路实测逆向自生产底座脚本
（`laputa-home/assets/index-12fc55c2.js`）的 `window.__BiliUser__.logout()`：

- 端点 `POST //passport.bilibili.com/login/exit/v2`，表单载荷带 `biliCSRF`（即 `bili_jct`），原生 XHR；
- 成功判定：前端严格校验 `M.status === true`，随后重置登录态并跳转到 `M.data.redirectUrl`；
- 端点真实存在：未带鉴权 POST 返回 `{"code":-101,"message":"账号未登录"}`。

**软登出保活（Soft Logout）**：

1. 主世界钩子匹配该端点的 XHR / fetch POST，**阻断发往服务端**；
2. 沙箱用 `GM_cookie.delete` 清空本地身份 Cookie（`SESSDATA` / `bili_jct` / `DedeUserID` / `sid`），不碰设备指纹；
3. 向页面回传模拟的 `{ code: 0, status: true, data: { redirectUrl: "https://www.bilibili.com" } }`，前端本地会话干净重置为未登录。

`[机制推断]` 服务端从未收到注销包，理论上 Session 维持原有时效，池内凭据可免扫码切回。

**诚实回退**：管理器缺 Cookie 删除特权（`level === 0`）时如实返回失败并 `passthrough: true`，
放行原生退出请求让页面自己处理，**绝不伪造退出成功**。
**复验**：`npm test`（`test/hook.test.mjs` 第 [11] 组，`test/accounts.test.mjs` 第 [19] 组）。

---

## §25 新版番剧页的 playview 是 GET，且 createPlayer 之后还会重设 requestConfig

**结论**：2026-11 的 Next.js 番剧播放页（nanoPlayer 4.10.13-bcb64775）改用 `GET /ogv/player/playview`；
且 `playpage.js` 在 `nano.createPlayer()` 返回后会调 `player.updateRequestConfig(N(n))`，
把首屏 SSR 的 `reqHttpPlayUrlInfo` / `reqHttpPlayUrlInfoScope` 重新塞回播放器。
旧实现只删 `createPlayer` 首参里的这两个字段、且只登记 POST playview，于是播放器重新走
未登记的 playview GET（代理完全看不到请求），或回落到 playurl 后又被改回 playview。

**证据**：
- 线上 page chunk `pages/bangumi/play/[videoId]-*.js`：`fetchPlayView(e,n,t){return e({url:E[this.env],method:"GET",headers:t,params:n})}`，`createPlayViewQuery` 带 `biz_type` / `scene` / `ep_id` / `season_id` / `cid` / `is_qn_trial` 等；
- 同一路径 `POST` → HTTP 405；`GET` 在带 `buvid3` 时返回 `code:0`；
- `playpage.js`：`o.current=(e,n)=>{e.updateRequestConfig(N(n))}`，`N` 返回 `{reqHttpPlayUrlInfo, reqHttpPlayUrlInfoScope:[T]}`。

**修法**：
- 端点表同时登记 `GET` 与 `POST` 两种 playview（GET 无 csrf，POST 保留 csrf）；
- `hookNano` 包装 `player.updateRequestConfig`，删除重新塞回的 `reqHttpPlayUrlInfo` / `reqHttpPlayUrlInfoScope`，让播放器回落到已登记的 `/pgc/player/web/v2/playurl`；
- `applyQuality` 删除新版页面携带的 `is_qn_trial=1`，否则 B 的大会员画质会被服务端按试看流降级。

**预热（v1.5.1 已改）**：`tryPrefetch` 的番剧分支不再打 playview，而是直接预热播放器起播实际用的
`/pgc/player/web/v2/playurl`（带 `drm_tech_type=2`）—— 打 playview 端点 id 不同，缓存键必然撞不上，预热等于白跑。
`cid` 仍从 `__PLAYURL_HYDRATE_DATA__.result.arc` 兜底取（新版页面没有 `__INITIAL_STATE__`），但缓存键只按 `ep_id` 成。

**复验**：`npm test`（`test/hook.test.mjs` 第 [4]/[10] 组、`test/proxy.test.mjs` 第 [4b] 组、`test/smoke.test.mjs`）。

---

## §26 首屏「大会员专享」提示条与晚到的 window.player

**结论**：番剧/影视首屏偶尔仍显示「本片是大会员专享内容 / 试看中」，它不是 `#big-block-panel`，
而是播放器 toast 里的 `PromptBar`（`.bpx-player-toast-item` → `.PromptBar_title`），
由首屏 SSR 的试看数据直接渲染，刷新或切集后 B 的 playurl 回来才消失。
只删 `#big-block-panel` 覆盖不到它。

**晚到场景**：脚本偶尔晚于页面内联脚本注入，`window.player` 已创建，只包 `nano.createPlayer`
时这个已存在的实例不会被接管，首屏会一直用 SSR 试看数据。现在 `hookNano` 会：

1. 对 `window.player` 的现有值与后续赋值都调用 `hookPlayer`（打 `__biliVipPlayerHooked` 标记防重复）；
2. `hookPlayer` 装 `MutationObserver` 监听 `.bpx-player-toast-item` 插入，命中 `/大会员专享|成为大会员|试看中/` 就移除；
3. 播放器 `player_block` 回调与 300ms 解锁轮询里也调用同一个清理函数。

**证据**：VIP 集 `https://www.bilibili.com/bangumi/play/ep3854825`（凡人修仙传 201 集）无钩子时 toast 文本完整包含上述提示；晚注入钩子后 12 秒内 `bodyHasGate:false`、`.bpx-player-toast-item` 为空、`window.player.__biliVipPlayerHooked:true`，且播放器经代理发出 `GET /ogv/player/playview`。

**复验**：`npm test`（`test/hook.test.mjs` 第 [10b] 组）；Playwright 真实浏览器晚注入探针验证。

---

## §27 首屏 GM 存储未就绪与空账号池覆盖

**结论**：首屏有时仍用未开通大会员的账号取流、刷新后才恢复，根因不在 playurl 端点，
而在账号池的初始化时序 —— `document-start` 时 GM 存储可能还没把 `b.accounts` 注入页面世界，
旧版 `pool()` 在 `store.getPool()` 返回 `null` 时直接写回空池，后续真实数据到达时
`b.accounts` 已被空池覆盖，`hasCookie()` 一直为 false，代理只能放行 A 的请求。

**修法**：

1. `pool()` 不再在无数据时写空池；空池只在 `savePool()`（用户主动增删）或 `clearPool()` 时落盘；
2. 配置拆成三个语义清晰的开关：`hidePlayinfo`（挡 SSR 与净化 `updateRequestConfig`）、
   `canBorrow`（控制 `hookPlayer` 接管与重载）、`patchVip`（控制会员标志改写与提示条/收银台清理）；
3. `src/index.js` 在 `isEnabled() && !hasCookie()` 时静默轮询 GM 存储最多 15 秒，
   仅在 `hasCookie()` 真正就绪时补推配置并预热 wbi 密钥。

**复验**：Playwright 延迟存储探针与 `test/hook.test.mjs` 回归用例（覆盖总开关关闭、空账号池、
关闭界面伪装、延迟补推配置四类场景），以及 `test/accounts.test.mjs` 第 [1] 组「无旧数据时不写空池」。
