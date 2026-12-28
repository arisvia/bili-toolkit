/**
 * userscript 元数据常量。
 * 注意：这里只导出纯常量供运行时（panel、menu、log）和构建时使用。
 * 切勿在此导出包含 `// ==UserScript==` 的模板字符串，
 * 否则会被 esbuild 打包进正文代码作为无用死字符串残留。
 */

export const VERSION = '1.6.0';

export const NAME = 'bili-toolkit';
export const NS = 'bili-toolkit';

export const DESCRIPTION =
  'B 站账号管理与播放辅助工具：支持多账号切换、播放流策略与官源 CDN 优选、流与素材导出及轻量页面与播放器增强。';

export const AUTHOR = 'arisvia';
export const LICENSE = 'MIT';
export const HOMEPAGE = 'https://github.com/arisvia/bili-toolkit';
export const ISSUES = 'https://github.com/arisvia/bili-toolkit/issues';
export const ICON = 'https://www.bilibili.com/favicon.ico';
