/**
 * 液态玻璃悬浮面板与微缩胶囊样式表。
 */

export function buildStyles(ID) {
  return `
#${ID}, #${ID} * { box-sizing: border-box; }
#${ID} {
  position: fixed; left: 12px; bottom: 12px; z-index: 2147483647;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "HarmonyOS_Regular", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif;
  font-size: 13px; line-height: 1.5;
  color: var(--fg);
  text-rendering: optimizeLegibility;
  --pad-x: 13px;
  --mono: ui-monospace, "Cascadia Mono", "SF Mono", Consolas, Monaco, monospace;
}
#${ID} *, #${ID} *::before, #${ID} *::after { box-sizing: border-box; }
#${ID} .glass {
  background: var(--bg);
  -webkit-backdrop-filter: blur(22px) saturate(180%);
  backdrop-filter: blur(22px) saturate(180%);
  border: 1px solid var(--bd);
  box-shadow: 0 10px 34px var(--sh), inset 0 1px 0 var(--hl);
  border-radius: 18px;
}
#${ID} .dot {
  width: 34px; height: 34px; border-radius: 50%;
  display: flex; align-items: center; justify-content: center;
  cursor: pointer; user-select: none; position: relative;
  transition: transform .18s cubic-bezier(.2,.8,.2,1);
}
#${ID} .dot:active { transform: scale(.92); }
#${ID} .dot::after {
  content: ''; position: absolute; inset: -3px; border-radius: 50%;
  border: 1.5px solid var(--ring); opacity: 0; transition: opacity .2s;
}
#${ID} .dot.on::after { opacity: 1; animation: ${ID}-pulse 2.4s ease-out infinite; }
@keyframes ${ID}-pulse {
  0% { transform: scale(1); opacity: .8; }
  70% { transform: scale(1.55); opacity: 0; }
  100% { transform: scale(1.55); opacity: 0; }
}
#${ID} .face { width: 15px; height: 15px; border-radius: 50%; background: var(--dotc); transition: background .25s; }
#${ID} .badge {
  position: absolute; top: -5px; right: -5px; min-width: 16px; height: 16px;
  padding: 0 4px; border-radius: 8px; background: #fb7299; color: #fff;
  font-size: 10px; line-height: 16px; text-align: center; font-weight: 600;
  box-shadow: 0 0 0 2px var(--bg);
}
#${ID} .dock-wrap { position: relative; display: inline-flex; align-items: center; }
#${ID} .dock-tray {
  position: absolute; bottom: 42px; left: 0;
  min-width: 196px; max-width: 264px;
  padding: 8px 10px; border-radius: 14px;
  opacity: 0; transform: translateY(6px) scale(.96); pointer-events: none;
  transition: opacity .18s cubic-bezier(.2,.8,.2,1), transform .18s cubic-bezier(.2,.8,.2,1);
  display: flex; flex-direction: column; gap: 6px; z-index: 10;
  box-shadow: 0 10px 30px var(--sh), inset 0 1px 0 var(--hl);
}
#${ID} .dock-wrap:hover .dock-tray,
#${ID} .dock-wrap:focus-within .dock-tray { opacity: 1; transform: translateY(0) scale(1); pointer-events: auto; }
#${ID} .panel.show ~ .dock-wrap .dock-tray { display: none !important; }
#${ID} .dock-tray-head {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  font-size: 11px; font-weight: 600; opacity: .68; line-height: 1.2;
  padding-bottom: 5px; border-bottom: 1px solid var(--sep);
}
#${ID} .dock-toggle {
  display: inline-flex; align-items: center; justify-content: center;
  border: 1px solid var(--sep); background: var(--hov); color: var(--fg);
  border-radius: 99px; padding: 2px 7px; font-size: 11px; line-height: 1.1; font-weight: 600;
  cursor: pointer; transition: background .15s, border-color .15s;
}
#${ID} .dock-toggle.on { background: var(--tag-on-bg); color: var(--tag-on-fg); border-color: transparent; }
#${ID} .dock-tray-empty { font-size: 12px; opacity: .5; padding: 4px 2px; }
#${ID} .dock-tray-list {
  display: flex; flex-direction: column; gap: 3px;
  max-height: 200px; overflow-y: auto; scrollbar-width: thin;
}
#${ID} .dock-tray-item {
  display: flex; align-items: center; gap: 6px; padding: 4px 6px; border-radius: 8px;
  cursor: pointer; transition: background .14s; font-size: 12px; line-height: 1.2;
}
#${ID} .dock-tray-item:hover,
#${ID} .dock-tray-item:focus-visible { background: var(--hov); outline: none; }
#${ID} .dock-tray-item.active { background: var(--hov2); }
#${ID} .dock-tray-item.disabled { opacity: .5; cursor: not-allowed; }
#${ID} .dock-tray-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#${ID} .dock-borrow-btn {
  display: inline-flex; align-items: center; justify-content: center;
  border: 1px solid var(--sep); background: var(--hov); color: var(--fg);
  border-radius: 7px; padding: 2px 6px; font-size: 11px; line-height: 1.1; font-weight: 500;
  cursor: pointer; flex-shrink: 0; transition: background .14s, border-color .14s;
}
#${ID} .dock-borrow-btn:hover { background: var(--pri); color: var(--pri-fg); border-color: transparent; }
#${ID} .dot-avatar { width: 26px; height: 26px; border-radius: 50%; object-fit: cover; flex-shrink: 0; }
#${ID} .dot-initial {
  width: 26px; height: 26px; border-radius: 50%; flex-shrink: 0;
  display: inline-flex; align-items: center; justify-content: center;
  font-size: 13px; font-weight: 600; line-height: 1;
  background: var(--hov2); color: var(--fg);
}
#${ID} .dot.has-avatar .face {
  position: absolute; right: 1px; bottom: 1px; width: 9px; height: 9px; border: 1.5px solid var(--bg);
}
#${ID} .dot.has-avatar .dot-vip-badge {
  position: absolute; top: -2px; right: -2px; width: 10px; height: 10px; border-radius: 50%;
  background: linear-gradient(135deg, #ffd700, #ff8c00); border: 1.5px solid var(--bg);
  box-shadow: 0 0 4px rgba(255, 215, 0, .6);
}
#${ID} .panel {
  width: 328px; max-height: min(78vh, 600px); margin-bottom: 10px;
  overflow: hidden auto; display: none;
  scrollbar-width: thin; scrollbar-color: var(--sb) transparent;
  overscroll-behavior: contain;
}
#${ID} .panel::-webkit-scrollbar { width: 8px; }
#${ID} .panel::-webkit-scrollbar-track { background: transparent; }
#${ID} .panel::-webkit-scrollbar-thumb {
  background: var(--sb); border-radius: 99px;
  border: 2px solid transparent; background-clip: content-box;
}
#${ID} .panel::-webkit-scrollbar-thumb:hover { background: var(--sb2); background-clip: content-box; }
#${ID} .panel.show { display: block; animation: ${ID}-in .24s cubic-bezier(.16, 1, .3, 1); }
@keyframes ${ID}-in { from { opacity: 0; transform: translateY(10px) scale(.97); } to { opacity: 1; transform: none; } }
#${ID} .head-wrap {
  position: sticky; top: 0; z-index: 3;
  background: var(--bg-head);
  backdrop-filter: blur(20px);
  -webkit-backdrop-filter: blur(20px);
  border-bottom: 1px solid var(--sep);
  box-shadow: 0 4px 16px -4px var(--sh), inset 0 1px 0 var(--hl);
}
#${ID} .head { display: flex; align-items: center; gap: 6px; padding: 10px var(--pad-x) 8px; }
#${ID} .title {
  font-size: 13px; font-weight: 600; line-height: 1.2; flex: 1; min-width: 0;
  display: flex; align-items: center; gap: 6px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
#${ID} .title::before {
  content: ''; width: 8px; height: 8px; border-radius: 50%;
  background: linear-gradient(135deg, #fb7299, #00a396);
  box-shadow: 0 0 8px var(--ring); display: inline-block; flex-shrink: 0;
}
#${ID} .ver {
  display: inline-flex; align-items: center;
  font-size: 11px; font-weight: 500; line-height: 1; font-family: var(--mono);
  padding: 3px 7px; border-radius: 99px;
  background: var(--hov2); border: 1px solid var(--ring-soft); color: var(--fg); opacity: .85;
}
#${ID} .power-btn {
  display: inline-flex; align-items: center; justify-content: center;
  border: 1px solid var(--sep); border-radius: 99px;
  padding: 3px 8px; font-size: 11px; font-weight: 600; line-height: 1.1;
  cursor: pointer; background: var(--hov); color: var(--fg);
  transition: background .16s, border-color .16s;
}
#${ID} .power-btn.on { background: var(--pri); color: var(--pri-fg); border-color: transparent; }
#${ID} .x {
  cursor: pointer; opacity: .6; font-size: 12px; line-height: 1;
  width: 22px; height: 22px; display: inline-flex; align-items: center; justify-content: center;
  border-radius: 50%; border: 1px solid transparent;
  transition: opacity .18s, background .18s, transform .22s cubic-bezier(.16,1,.3,1), border-color .18s;
}
#${ID} .x:hover { opacity: 1; background: var(--hov); border-color: var(--sep); transform: rotate(90deg); }
#${ID} .tabs { display: flex; gap: 4px; padding: 0 var(--pad-x) 8px; }
#${ID} .tabs button {
  flex: 1; border: 1px solid transparent; background: transparent; color: var(--fg);
  font-size: 12px; font-weight: 500; line-height: 1.2; padding: 6px 2px; border-radius: 9px;
  opacity: .65; cursor: pointer; transition: all .15s;
  display: inline-flex; align-items: center; justify-content: center; gap: 3px; white-space: nowrap;
}
#${ID} .tabs button:hover { opacity: .92; background: var(--hov); }
#${ID} .tabs button.on {
  background: var(--seg-on); opacity: 1; font-weight: 600; border-color: var(--sep);
  box-shadow: 0 1px 4px var(--sh), inset 0 1px 0 var(--hl);
}
#${ID} .tab-badge {
  display: inline-flex; align-items: center; justify-content: center;
  font-size: 11px; line-height: 1; padding: 2px 6px; border-radius: 99px;
  background: var(--tag-vip-bg); color: var(--tag-vip-fg); font-weight: 600;
}
#${ID} .sec { padding: 10px var(--pad-x); border-top: 1px solid var(--sep); }
#${ID} .tab-pane > .sec:first-child { border-top: 0; }
#${ID} .lbl { font-size: 11px; line-height: 1.2; opacity: .52; margin-bottom: 6px; font-weight: 600; }
#${ID} .lbl-row { display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px; gap: 6px; }
#${ID} .lbl-row .lbl { margin-bottom: 0; }
#${ID} .row { display: flex; align-items: center; gap: 8px; min-height: 28px; }
#${ID} .row + .row { margin-top: 5px; }
#${ID} .row > span:first-child { flex: 0 0 60px; font-size: 12px; line-height: 1.2; opacity: .74; white-space: nowrap; }
#${ID} .seg {
  display: flex; gap: 2px; padding: 2px; border-radius: 10px;
  background: var(--hov); border: 1px solid var(--sep); flex: 1; min-width: 0;
}
#${ID} .seg button {
  flex: 1; border: 0; background: transparent; color: var(--fg); cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center;
  font-size: 11px; line-height: 1.2; padding: 5px 2px; border-radius: 8px; opacity: .62;
  transition: opacity .15s, background .18s, box-shadow .18s, transform .1s;
  white-space: nowrap; -webkit-tap-highlight-color: transparent;
}
#${ID} .seg button:hover { opacity: .92; }
#${ID} .seg button:active { transform: scale(.96); }
#${ID} .seg button.on {
  background: var(--seg-on); opacity: 1; font-weight: 600;
  box-shadow: 0 1px 3px var(--sh), inset 0 1px 0 var(--hl);
}
#${ID} .txt {
  display: block; width: 100%; box-sizing: border-box;
  padding: 8px 10px; border-radius: 10px; border: 1px solid var(--sep);
  background: var(--hov); color: var(--fg); font-size: 12px; line-height: 1.55;
  font-family: var(--mono); resize: vertical; min-height: 62px; outline: none;
  transition: border-color .18s, box-shadow .18s, background .18s;
}
#${ID} .txt::placeholder { color: var(--fg); opacity: .35; }
#${ID} .txt:hover { border-color: var(--bd2); }
#${ID} .txt:focus { border-color: var(--ring); background: var(--hov2); box-shadow: 0 0 0 3px var(--ring-soft); }
#${ID} .txt::-webkit-scrollbar { width: 6px; }
#${ID} .txt::-webkit-scrollbar-track { background: transparent; }
#${ID} .txt::-webkit-scrollbar-thumb { background: var(--sb); border-radius: 99px; }
#${ID} .ta-wrap { position: relative; width: 100%; box-sizing: border-box; }
#${ID} .ta-wrap .txt { padding-right: 28px; }
#${ID} .ta-action {
  position: absolute; top: 6px; right: 6px; width: 20px; height: 20px; border-radius: 6px;
  border: 1px solid transparent; background: transparent; color: var(--fg); opacity: .72;
  font-size: 11px; line-height: 1; display: inline-flex; align-items: center; justify-content: center;
  cursor: pointer; transition: opacity .16s, background .16s, border-color .16s; padding: 0;
}
#${ID} .ta-action:hover { opacity: .95; background: var(--hov2); border-color: var(--sep); }
#${ID} .msg { font-size: 12px; margin-top: 6px; white-space: pre-line; line-height: 1.45; }
#${ID} .btns { display: flex; gap: 5px; flex-wrap: wrap; margin-top: 7px; }
#${ID} button.act {
  display: inline-flex; align-items: center; justify-content: center;
  border: 1px solid var(--sep); background: var(--hov); color: var(--fg);
  border-radius: 8px; padding: 5px 9px; font-size: 12px; line-height: 1.1; cursor: pointer;
  transition: background .15s, transform .1s, border-color .15s, box-shadow .15s;
  white-space: nowrap; -webkit-tap-highlight-color: transparent;
}
#${ID} button.act.xs { padding: 3px 7px; font-size: 11px; border-radius: 7px; }
#${ID} button.act:hover { background: var(--hov2); border-color: var(--bd2); }
#${ID} button.act:active { transform: scale(.97); }
#${ID} button.act:focus-visible { outline: none; box-shadow: 0 0 0 3px var(--ring-soft); }
#${ID} button.act:disabled { opacity: .45; cursor: default; transform: none; }
#${ID} button.act.pri {
  background: var(--pri); border-color: transparent;
  color: var(--pri-fg); font-weight: 600;
  box-shadow: inset 0 1px 0 var(--btn-hl), 0 1px 2px var(--sh);
}
#${ID} button.act.pri:hover { background: var(--pri-hover); }
#${ID} .dot:focus-visible { outline: none; box-shadow: 0 0 0 3px var(--ring-soft); }
#${ID} .hero {
  display: flex; align-items: center; gap: 8px; margin-bottom: 8px;
  padding: 8px 10px; border-radius: 12px;
  background: var(--hov); border: 1px solid var(--sep);
}
#${ID} .hero .q { font-size: 22px; font-weight: 700; letter-spacing: -.01em; line-height: 1; font-variant-numeric: tabular-nums; }
#${ID} .hero .sub {
  display: inline-flex; align-items: center;
  font-size: 11px; line-height: 1; opacity: .8; padding: 3px 7px;
  border-radius: 99px; background: var(--hov2); border: 1px solid var(--sep);
}
#${ID} .hero-right { margin-left: auto; display: flex; align-items: center; gap: 5px; }
#${ID} .live-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 5px 10px; }
#${ID} .kv { display: flex; align-items: center; gap: 5px; min-width: 0; }
#${ID} .kv.full { grid-column: 1 / -1; }
#${ID} .kv .k { font-size: 11px; line-height: 1.3; opacity: .54; flex-shrink: 0; }
#${ID} .kv .v {
  font-size: 12px; line-height: 1.3; font-variant-numeric: tabular-nums; font-weight: 500;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
#${ID} .banner {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding: 6px 9px; border-radius: 9px; font-size: 11px; line-height: 1.3; margin-bottom: 7px;
  background: var(--tag-on-bg); color: var(--tag-on-fg); font-weight: 600;
}
#${ID} .banner.warn { background: var(--tag-borrow-bg); color: var(--tag-borrow-fg); }
#${ID} .chip-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
#${ID} .chip {
  display: flex; align-items: center; justify-content: space-between; gap: 6px;
  padding: 7px 9px; border-radius: 10px;
  border: 1px solid var(--sep); background: var(--hov);
  font-size: 12px; line-height: 1.2; cursor: pointer; transition: all .15s; color: var(--fg);
}
#${ID} .chip:hover { background: var(--hov2); }
#${ID} .chip .dot-sm {
  width: 7px; height: 7px; border-radius: 50%; background: var(--tag-muted-fg); opacity: .45;
  flex-shrink: 0; transition: all .15s;
}
#${ID} .chip.on { border-color: var(--ring-soft); background: var(--pri); color: var(--pri-fg); font-weight: 600; }
#${ID} .chip.on .dot-sm { background: #00a396; opacity: 1; box-shadow: 0 0 6px var(--ring); }
#${ID} .stat-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 5px; }
#${ID} .stat-box {
  padding: 5px 4px; border-radius: 9px; background: var(--hov); border: 1px solid var(--sep);
  text-align: center;
}
#${ID} .stat-box .n { font-size: 13px; font-weight: 700; font-variant-numeric: tabular-nums; line-height: 1.2; }
#${ID} .stat-box .l { font-size: 11px; opacity: .58; margin-top: 2px; line-height: 1.1; }
#${ID} .diag-actions { display: grid; grid-template-columns: repeat(4, 1fr); gap: 5px; margin-top: 7px; }
#${ID} .diag-actions button.act { padding: 5px 2px; font-size: 11px; }
#${ID} .tag {
  display: inline-flex; align-items: center; justify-content: center;
  font-size: 11px; line-height: 1; padding: 3px 6px; border-radius: 99px;
  flex-shrink: 0; white-space: nowrap; font-weight: 500;
}
#${ID} .tag.on     { background: var(--tag-on-bg);     color: var(--tag-on-fg); }
#${ID} .tag.borrow { background: var(--tag-borrow-bg); color: var(--tag-borrow-fg); }
#${ID} .tag.vip    { background: var(--tag-vip-bg);    color: var(--tag-vip-fg); }
#${ID} .tag.plain  { background: var(--tag-plain-bg);  color: var(--tag-plain-fg); }
#${ID} .tag.warn   { background: var(--tag-warn-bg);   color: var(--tag-warn-fg); }
#${ID} .tag.muted  { background: transparent; color: var(--tag-muted-fg); }
#${ID} .avatar {
  width: 24px; height: 24px; border-radius: 50%; object-fit: cover;
  flex-shrink: 0; border: 1px solid var(--sep); background: var(--hov2);
}
#${ID} .avatar-initial {
  display: inline-flex; align-items: center; justify-content: center;
  font-size: 11px; font-weight: 600; opacity: .85;
}
#${ID} .add-box {
  margin-bottom: 8px; padding: 8px; border-radius: 11px;
  border: 1px solid var(--sep); background: var(--hov);
}
#${ID} .hint { font-size: 11px; opacity: .58; line-height: 1.45; margin-top: 5px; }
#${ID} pre.help {
  white-space: pre-wrap; word-break: break-word; margin: 6px 0 0;
  font: 11px/1.6 var(--mono); opacity: .78;
  background: var(--hov); border-radius: 10px; padding: 8px 10px;
}
#${ID} details { margin-top: 0; }
#${ID} summary {
  cursor: pointer; font-size: 12px; line-height: 1.3; opacity: .75; list-style: none;
  transition: opacity .16s; padding: 1px 0; font-weight: 500;
}
#${ID} summary:hover { opacity: 1; }
#${ID} summary::-webkit-details-marker { display: none; }
#${ID} summary::before { content: '▸ '; display: inline-block; }
#${ID} details[open] summary::before { content: '▾ '; }
#${ID} .dashed-sec { border-top-style: dashed; padding-top: 8px; padding-bottom: 8px; }
#${ID} .export-sec { padding-top: 7px; padding-bottom: 7px; border-top-style: dashed; }
#${ID} .export-sec details { margin-top: 0; }
#${ID} .export-body { margin-top: 6px; }
#${ID} .export-assets { margin-top: 8px; padding-top: 7px; border-top: 1px dashed var(--sep); }
#${ID} .export-assets .lbl { margin-bottom: 5px; }
#${ID} .sel {
  flex: 1; min-width: 0; height: 28px; padding: 0 8px;
  border-radius: 9px; border: 1px solid var(--sep);
  background: var(--hov); color: var(--fg); font-size: 12px; outline: none;
  cursor: pointer; transition: border-color .16s, background .16s, box-shadow .16s;
}
#${ID} .sel:hover { border-color: var(--bd2); background: var(--hov2); }
#${ID} .sel:focus { border-color: var(--ring); box-shadow: 0 0 0 3px var(--ring-soft); }
#${ID} .sel option { background: var(--sel-bg); color: var(--fg); }

@media (prefers-color-scheme: dark) {
  #${ID} {
    --fg: rgba(255,255,255,.92); --bg: rgba(28,28,32,.6); --bd: rgba(255,255,255,.13);
    --sel-bg: #1e1e24;
    --hl: rgba(255,255,255,.1); --sh: rgba(0,0,0,.5); --ring: rgba(120,220,200,.6);
    --ring-soft: rgba(120,220,200,.16); --sb: rgba(255,255,255,.16); --sb2: rgba(255,255,255,.28);
    --dotc: #6fd3bd; --hov: rgba(255,255,255,.07); --hov2: rgba(255,255,255,.13);
    --seg-on: rgba(255,255,255,.15); --sep: rgba(255,255,255,.085); --bd2: rgba(255,255,255,.22);
    --pri: rgba(120,220,200,.24); --pri-hover: rgba(120,220,200,.34); --pri-fg: #d6fbf2;
    --bg-head: rgba(30,30,34,.72);
    --btn-hl: rgba(255,255,255,.14);
    --tag-on-bg: rgba(120,220,200,.16); --tag-on-fg: #7fe3cd;
    --tag-borrow-bg: rgba(230,162,60,.20); --tag-borrow-fg: #ffc966;
    --tag-vip-bg: rgba(251,114,153,.20); --tag-vip-fg: #ffa3be;
    --tag-plain-bg: rgba(255,255,255,.09); --tag-plain-fg: rgba(255,255,255,.7);
    --tag-warn-bg: rgba(245,108,108,.20); --tag-warn-fg: #ff8585;
    --tag-muted-fg: rgba(255,255,255,.55);
  }
}
@media (prefers-color-scheme: light) {
  #${ID} {
    --fg: rgba(20,22,26,.9); --bg: rgba(255,255,255,.56); --bd: rgba(20,22,26,.1);
    --sel-bg: #ffffff;
    --hl: rgba(255,255,255,.75); --sh: rgba(20,22,26,.14); --ring: rgba(0,160,150,.55);
    --ring-soft: rgba(0,150,136,.14); --sb: rgba(20,22,26,.16); --sb2: rgba(20,22,26,.28);
    --dotc: #00a396; --hov: rgba(20,22,26,.045); --hov2: rgba(20,22,26,.09);
    --seg-on: rgba(255,255,255,.95); --sep: rgba(20,22,26,.075); --bd2: rgba(20,22,26,.16);
    --pri: rgba(0,150,136,.15); --pri-hover: rgba(0,150,136,.24);
    --bg-head: rgba(252,252,253,.72);
    --pri-fg: #007065;
    --btn-hl: rgba(255,255,255,.5);
    --tag-on-bg: rgba(0,150,136,.13); --tag-on-fg: #007065;
    --tag-borrow-bg: rgba(230,162,60,.14); --tag-borrow-fg: #8c5200;
    --tag-vip-bg: rgba(251,114,153,.14); --tag-vip-fg: #b82153;
    --tag-plain-bg: rgba(20,22,26,.06); --tag-plain-fg: rgba(20,22,26,.6);
    --tag-warn-bg: rgba(245,108,108,.15); --tag-warn-fg: #d32f2f;
    --tag-muted-fg: rgba(20,22,26,.62);
  }
}
`;
}

export function ensureStyle(id) {
  if (document.getElementById(id + '-css')) return;
  const st = document.createElement('style');
  st.id = id + '-css';
  st.textContent = buildStyles(id);
  (document.head || document.documentElement).appendChild(st);
}
