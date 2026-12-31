<div align="center">

# bili-toolkit

B 站账号管理与播放辅助工具 —— 多账号切换 · 播放流策略 · 官源 CDN 优选 · 流与素材导出 · 轻量页面与播放器增强

[![Node](https://img.shields.io/badge/node-%E2%89%A522-339933?style=flat-square&logo=node.js)](https://nodejs.org)
[![License](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)
[![Userscript](https://img.shields.io/badge/userscript-Tampermonkey%20%7C%20Violentmonkey%20%7C%20ScriptCat-42b883?style=flat-square)](https://www.tampermonkey.net/)

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/preview-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/preview-light.png" />
  <img alt="bili-toolkit 面板预览" src="docs/assets/preview-dark.png" width="100%" />
</picture>

</div>

---

## 简介

用**主账号**正常浏览、发弹幕、投币、收藏、记历史；仅在获取播放地址时借用池内**大会员账号**的会话并自动抬高画质参数与重签 `wbi`，全程无需切号即可解锁 **4K / 8K / HDR / 杜比 / 大会员专享番剧**。

## 快速开始

1. **安装脚本**：在 [Tampermonkey](https://www.tampermonkey.net/) / [Violentmonkey](https://violentmonkey.github.io/) / [ScriptCat](https://scriptcat.org/) 中安装 [Releases](https://github.com/arisvia/bili-toolkit/releases) 里的 `bili-toolkit-v*.user.js`。
2. **添加账号入池**：打开任意 B 站页面，点左下角圆点展开面板（快捷键 `Alt+Shift+B`）→ 点 **「扫码添加」** 用手机 B 站扫码，或直接粘贴 DevTools 复制的 Cookie。
3. **开始播放**：刷新视频/番剧页即可自动借用大会员流。

## 核心功能

### 账号与切换
- **多账号池与到期提醒**：支持多号共存、智能去重、头像/会员状态探测与大会员剩余天数倒计时（临期自动提醒）。
- **左下角 Mini Dock 胶囊**：悬停展开快捷托盘，支持一键切换浏览器登录态、一键快切借用源（`借`）与快速启停借用，可选「切号免确认」。
- **软登出凭据保活**：拦截 B 站原生退出登录，仅清本地 Cookie、不吊销服务端会话，池内凭据可随时一键登回。
- **加密备份与跨页同步**：基于 Web Crypto（`PBKDF2-SHA256 + AES-GCM`）口令加密导入/导出，多标签页设置实时同步。

### 画质与取流
- **按场景借用范围**：支持 `全部 / 仅番剧 / 仅视频`，减少副号不必要取流。
- **新版番剧首屏接管**：接管 Next.js SSR 与 `nanoPlayer`，消除首屏试看限制与暂停死锁；多大会员号失效时自动故障切换重试。
- **编码、音频与官源 CDN 优选**：支持 AV1 / HEVC / AVC 编码偏好、音频高码率/避杜比策略，以及官源 UPOS 镜像（自动 / 阿里 / 腾讯 / 华为）优选与 PCDN 降权。
- **设置热应用**：改画质、编码或借用源后可一键就地重载播放流，无需整页刷新。

### 流导出与面板
- **4-Tab 液态玻璃面板**：`播放 / 账号 / 增强 / 设置` 四分区收敛，支持深/浅色双主题（WCAG AA 对比度），实时展示画质、编码、音轨与命中的 CDN 节点。
- **流与素材导出**：纯内存只读解析当前播放流（含直通态被动采集），一键复制视频/音频直链、FFmpeg 无损合并命令与带 `Referer` 的 Aria2 命令；常驻「快捷素材」支持打开高清原图封面、视频原帧 PNG 截图、导出 CC/AI 字幕（SRT）与复制无追踪参数链接。

### 轻量增强（默认全关）
- **播放器增强**：进入视频/番剧自动切默认布局（宽屏 / 网页全屏）、自动连播 3 档控制（`默认 / 仅连播分P / 播完暂停`）、音量均衡（`默认 / 关 / 开`，与播放器双向同步）、记忆与扩展倍速（最高 `4.0x`）、快捷键（帧步进 `,`/`.`、调速 `[`/`]`/`\`、原帧截图 `Shift+S`）、禁用滚动小窗、自动跳过充电鸣谢。
- **页面与链接净化**：首页推荐「匿名去茧房」（不携带登录态拉取推荐流）、直播间清爽（自动穿透 `/blanc/` 同源框架）、全站去广告与反插件检测横幅、评论与楼中楼 IP 属地（零额外请求）、地址栏追踪参数自动净化；所有增强项默认关闭、按需零开销，并支持跨标签同步与加密备份迁移。

## 边界与安全

- **最小权限**：仅声明 B 站官方域名的 `@connect`（绝不加 `@connect *`），沙箱侧独立复检接口白名单，拒绝 `http` 请求。
- **隐私本地化**：账号池仅保存 4 个必要身份字段（`SESSDATA` / `DedeUserID` / `DedeUserID__ckMd5` / `bili_jct`），`sid` 仅在切号与软登出时清理、不入池存储；不上传任何服务器，不改动设备指纹 Cookie；媒体直链仅驻留内存，不落盘、不进日志。
- **区域形态边界**：可改写页面地区展示与入口，但服务端按 IP 判定的版权授权需自行配合代理分流。
- **实测文档**：关于接口契约、Cookie 字段消融、`qn` 参数与切号边界的完整实测结论见 [docs/findings.md](docs/findings.md)。

## 开发与校验

```bash
npm install          # Node >= 22（devDependencies: esbuild / uqr / prettier）
npm run build        # 构建可读未压缩版 dist/bili-toolkit.user.js
npm run check        # 静态检查（元数据、白名单、界面文案）
npm test             # 运行全部 Node 单元测试
npm run check:contrast # 双主题 WCAG AA 对比度校验
npm run release      # 构建 + 产物校验（< 450KB）+ 归档
```

<details>
<summary>目录结构</summary>

```text
src/
  meta.js              userscript 元数据（版本号唯一事实源）
  config.js            全局常量与画质/编码/音频/CDN 预设
  index.js             沙箱入口与跨标签页同步
  shared/              沙箱与主世界共享补丁（vip / region）
  injected/            主世界钩子（XHR/Fetch 拦截、nanoPlayer、预热）
  core/                账号池、切号、代理流水线、流导出、加密备份、文案
  features/            轻量增强模块（URL 净化、去广告 CSS、评论 IP、播放器增强、封面/字幕素材）
  ui/                  4-Tab 悬浮面板、流与素材导出折叠区、Mini Dock、样式、菜单
test/                  单元测试与浏览器夹具
tools/                 构建、对比度检查、线上契约验证与发布脚本
docs/                  实测文档（findings.md）与预览图（assets/）
```

</details>

---

[MIT](LICENSE) · 仅供个人学习使用