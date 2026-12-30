import { READABLE_TABLE_STYLES } from '../shared/readable-tables.js';

export const PAPER_TOKENS = `
:host {
  all: initial;
  color-scheme: light;
  --ink: #ffffff;
  --ink-glass: rgba(255, 255, 255, .95);
  --ink-raised: #f3f5f9;
  --ink-hover: #e9eef7;
  --ink-back-1: #f7f9fc;
  --ink-back-2: #eff3f8;
  --ink-fg: #111827;
  --ink-fg-2: #3d4a5c;
  --ink-mute: #5a6778;
  --ink-rule: rgb(15 23 42 / .08);
  --ring: rgb(15 23 42 / .11);
  --specular: inset 0 1px 0 rgba(255, 255, 255, .92);
  --pen: #2d4a86;
  --pen-soft: rgba(45, 74, 134, .28);
  --on-pen: #fff;
  --bar-rest: color-mix(in srgb, var(--ink-mute) 30%, var(--ink-raised));
  --warn: #b74536;
  --crease-bg: #f5f7fb;
  --crease-shadow: inset 0 7px 14px -10px rgba(15, 23, 42, .16), inset 0 -7px 14px -10px rgba(15, 23, 42, .10);
  --shadow: 0 0 0 1px var(--ring), 0 22px 48px -12px rgba(15, 23, 42, .16), 0 6px 16px -4px rgba(15, 23, 42, .07);
  --shadow-back: 0 0 0 1px var(--ring), 0 10px 24px -8px rgba(15, 23, 42, .12);
  --shadow-bar: 0 0 0 1px var(--ring), 0 10px 28px -6px rgba(15, 23, 42, .15), 0 2px 8px rgba(15, 23, 42, .07);
  --r-outer: 16px;
  --r-inner: 10px;
  --r-small: 7px;
  --t-body: 14.5px;
  --t-ui: 13px;
  --t-meta: 12px;
  --t-tiny: 11.5px;
  --ease-out: cubic-bezier(.22, 1, .36, 1);
  --ease-spring: cubic-bezier(.32, 1.22, .56, 1);
  --ease-word: cubic-bezier(.37, .55, .86, .88);
  --sider-fill: rgb(114 118 139 / .07);
  --mark: rgba(45, 74, 134, .46);
}
:host([data-tone="warm"]) {
  --ink: oklch(0.996 0.0015 88);
  --ink-glass: rgba(253, 252, 249, .95);
  --ink-raised: oklch(0.970 0.004 88);
  --ink-hover: oklch(0.954 0.006 88);
  --ink-back-1: #f8f5ef;
  --ink-back-2: #f0ece3;
  --ink-fg: #141413;
  --ink-fg-2: #4a4944;
  --ink-mute: #5c5a52;
  --ink-rule: rgb(20 20 19 / .08);
  --ring: rgb(20 20 19 / .11);
  --specular: inset 0 1px 0 rgba(255, 255, 255, .86);
  --pen: #6e4b2c;
  --pen-soft: rgba(110, 75, 44, .26);
  --crease-bg: #f4f0e8;
  --mark: rgba(110, 75, 44, .42);
  --shadow: 0 0 0 1px var(--ring), 0 22px 48px -12px rgba(20, 20, 19, .16), 0 6px 16px -4px rgba(20, 20, 19, .07);
}
@media (prefers-color-scheme: dark) {
  :host {
    color-scheme: dark;
    --ink: #1c1c1c;
    --ink-glass: rgba(28, 28, 28, .94);
    --ink-raised: #141414;
    --ink-hover: #303030;
    --ink-back-1: #181818;
    --ink-back-2: #121212;
    --ink-fg: #ededed;
    --ink-fg-2: #b5b5b5;
    --ink-mute: #9c9c9c;
    --ink-rule: rgb(255 255 255 / .09);
    --ring: rgb(255 255 255 / .13);
    --specular: inset 0 1px 0 rgba(255, 255, 255, .08);
    --pen: #82aaff;
    --pen-soft: rgba(130, 170, 255, .32);
    --on-pen: #0f1622;
    --bar-rest: color-mix(in srgb, var(--ink-mute) 28%, var(--ink-raised));
    --warn: #eb9284;
    --crease-bg: #131313;
    --crease-shadow: inset 0 8px 16px -10px rgba(0, 0, 0, .7), inset 0 -8px 16px -10px rgba(0, 0, 0, .55);
    --shadow: 0 0 0 1px var(--ring), 0 26px 56px -12px rgba(0, 0, 0, .64), 0 6px 18px rgba(0, 0, 0, .36);
    --shadow-back: 0 0 0 1px var(--ring), 0 12px 26px rgba(0, 0, 0, .48);
    --shadow-bar: 0 0 0 1px var(--ring), 0 10px 28px rgba(0, 0, 0, .58);
    --sider-fill: rgb(114 118 139 / .14);
    --mark: rgba(130, 170, 255, .48);
  }
  :host([data-tone="warm"]) {
    --ink: #2b2822;
    --ink-glass: rgba(43, 40, 34, .94);
    --ink-raised: #221f1a;
    --ink-hover: #3a352c;
    --ink-back-1: #24211c;
    --ink-back-2: #1d1a16;
    --ink-fg: #eee9df;
    --ink-fg-2: #bbb3a5;
    --ink-mute: #a69d8f;
    --ink-rule: rgb(255 255 255 / .09);
    --ring: rgb(255 255 255 / .13);
    --specular: inset 0 1px 0 rgba(255, 255, 255, .07);
    --pen: #d6aa83;
    --pen-soft: rgba(214, 170, 131, .35);
    --on-pen: #1d1b18;
    --crease-bg: #1e1c17;
    --mark: rgba(214, 170, 131, .46);
  }
}
`;

export const CHART_STYLES = `.chart { margin: 0 0 8px; }
.chart-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.chart-head[hidden], .chart-foot[hidden] { display: none; }
.seg { display: inline-flex; gap: 2px; padding: 2px; border-radius: var(--r-inner); background: var(--sider-fill); }
.seg[hidden] { display: none; }
.seg button { height: 25px; padding: 0 9px; border-radius: var(--r-small); font-size: var(--t-meta); color: var(--ink-fg-2); }
.seg button[aria-pressed="true"] { background: var(--ink); color: var(--ink-fg); box-shadow: 0 0 0 1px var(--ring); }
.plot { position: relative; display: flex; align-items: flex-end; justify-content: space-around; gap: 12px; height: 158px; margin-top: 6px; padding: 10px 10px 4px; overflow-x: auto; overflow-y: hidden; scrollbar-width: none; background-image: linear-gradient(to bottom, var(--ink-rule) 1px, transparent 1px); background-size: 100% 34px; background-position: 0 28px; }
.chart-head[hidden] + .plot { margin-top: 0; }
.plot div { flex: 1 0 36px; min-width: 0; height: 100%; display: flex; flex-direction: column; justify-content: flex-end; align-items: center; gap: 5px; font-size: var(--t-tiny); color: var(--ink-mute); position: relative; }
.plot i { display: block; flex: none; width: min(100%, 30px); height: 0; border-radius: var(--r-small); background: var(--bar-rest); opacity: 1; transition: height .28s var(--ease-out), background-color .14s var(--ease-out); }
.plot .is-peak i, .plot div:hover i { background: var(--pen); }
.plot .is-neg i { background: var(--warn); }
.plot b { padding: 2px 6px; border-radius: 5px; background: var(--ink-fg); color: var(--ink); font-size: 11px; line-height: 1.25; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; opacity: 0; transform: translateY(3px); transition: opacity .14s var(--ease-out), transform .14s var(--ease-out); pointer-events: none; }
.plot b[data-share]::after { content: " · " attr(data-share); opacity: .76; font-weight: 500; }
.plot:not(:has(div:hover)) .is-peak b, .plot div:hover b, .plot div:focus-within b { opacity: 1; transform: none; }
.plot span { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.plot.plot-hbar { display: flex; flex-direction: column; align-items: stretch; justify-content: flex-start; height: auto; gap: 6px; padding: 2px 0; background-image: none; overflow-x: visible; }
.plot.plot-hbar .hbar-row { flex: none; height: auto; display: grid; grid-template-columns: minmax(64px, 112px) 1fr auto; align-items: center; gap: 8px; }
.plot.plot-hbar .hbar-label { text-align: left; color: var(--ink-fg-2); }
.plot.plot-hbar .hbar-track { flex: none; height: 11px; display: block; border-radius: 999px; background: var(--sider-fill); overflow: hidden; }
.plot.plot-hbar .hbar-track i { height: 100%; width: 0; max-width: none; border-radius: 999px; background: var(--pen); transition: width .32s var(--ease-out); }
.plot.plot-hbar .hbar-val { position: static; padding: 0; background: none; color: var(--ink-fg); opacity: 1; transform: none; font-size: var(--t-tiny); font-weight: 500; text-align: right; }
.plot.plot-line { display: block; height: auto; padding: 0; background-image: none; overflow-x: auto; }
.line-svg { display: block; max-width: none; }
.line-axis { stroke: var(--ink-rule); stroke-width: 1; }
.line-path { fill: none; stroke: var(--pen); stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.line-dot { fill: var(--ink); stroke: var(--pen); stroke-width: 2; }
.line-dot.is-peak { fill: var(--pen); }
.line-val { fill: var(--ink-fg); font-size: var(--t-tiny); font-weight: 500; font-variant-numeric: tabular-nums; }
.line-lbl { fill: var(--ink-mute); font-size: var(--t-tiny); }
.chart-foot { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 6px; }
.turn:has(.answer:not(:empty)) .chart-foot:not(:has(.chart-status:not([hidden]))) { display: none; }
.chart-summary { font-size: var(--t-tiny); color: var(--ink-mute); font-variant-numeric: tabular-nums; }`;

export const ASK_STYLES = `${PAPER_TOKENS}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
.surface, .menu, .restore, .reader { font: var(--t-ui)/1.5 -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", sans-serif; color: var(--ink-fg); -webkit-font-smoothing: antialiased; }
.surface { position: fixed; pointer-events: auto; padding: 0; max-width: calc(100vw - 24px); transition: opacity .2s var(--ease-out); }
.surface:not(.expanded) { padding: 4px; border-radius: 999px; background: var(--ink-glass); backdrop-filter: blur(22px) saturate(1.4); -webkit-backdrop-filter: blur(22px) saturate(1.4); box-shadow: var(--specular), var(--shadow-bar); }
.surface.expanded { width: 400px; display: flex; flex-direction: column; max-height: calc(100vh - 24px); background: transparent; border: 0; box-shadow: none; overflow: visible; }
.surface.composing { width: 416px; }
button, textarea { font: inherit; color: inherit; }
button { display: inline-flex; align-items: center; justify-content: center; gap: 5px; flex-shrink: 0; height: 30px; padding: 0 10px; border: 0; border-radius: var(--r-inner); background: transparent; cursor: pointer; white-space: nowrap; transition: background-color .14s, color .14s, transform .14s var(--ease-out); }
button:active:not(:disabled) { transform: scale(.96); }
button:disabled { opacity: .35; cursor: default; }
button:focus-visible, summary:focus-visible { outline: 2px solid var(--pen); outline-offset: -2px; }
textarea:focus-visible { outline: none; }
@media (hover: hover) and (pointer: fine) { button:not(:disabled):hover { background: var(--ink-hover); } }
button svg { width: 14.5px; height: 14.5px; stroke-width: 1.85; color: var(--ink-mute); transition: color .14s; }
button:hover svg { color: var(--ink-fg); }
button.icon { width: 28px; padding: 0; }
button.icon.small { width: 24px; height: 24px; border-radius: var(--r-small); }
button.icon.small svg { width: 14px; height: 14px; stroke-width: 1.85; }

.bar { display: flex; align-items: center; gap: 2px; min-width: 0; }
.bar button { height: 28px; padding: 0 11px; border-radius: 999px; font-size: var(--t-meta); font-weight: 500; color: var(--ink-fg); }
.bar button.icon { width: 28px; padding: 0; }
.bar button svg { width: 15px; height: 15px; stroke-width: 1.8; color: var(--ink-mute); }
.bar button:hover svg { color: var(--ink-fg); }
.bar .ask, .bar .ctx { background: var(--ink-fg); color: var(--ink); font-weight: 600; }
@media (hover: hover) and (pointer: fine) { .bar .ask:not(:disabled):hover, .bar .ctx:not(:disabled):hover { background: color-mix(in srgb, var(--ink-fg) 88%, var(--ink)); color: var(--ink); } }
.bar.has-ctx .ask { background: transparent; color: var(--ink-fg); font-weight: 500; }
@media (hover: hover) and (pointer: fine) { .bar.has-ctx .ask:not(:disabled):hover { background: var(--ink-hover); color: var(--ink-fg); } }
.sep { width: 1px; height: 15px; margin: 0 1px; background: var(--ink-rule); flex: none; }
.bar .more[aria-expanded="true"] { background: var(--ink-hover); }
.bar-tip { position: fixed; z-index: 2147483646; max-width: min(180px, calc(100vw - 16px)); padding: 5px 8px; border-radius: 7px; background: #151a20; color: #fff; box-shadow: 0 8px 22px rgb(10 14 18 / .24); font-size: 11px; font-weight: 500; line-height: 1.2; letter-spacing: .01em; white-space: nowrap; pointer-events: none; animation: tip-in .12s var(--ease-out); }
.bar-tip:after { content: ""; position: absolute; left: var(--tip-x, 50%); width: 7px; height: 7px; background: #151a20; transform: translateX(-50%) rotate(45deg); }
.bar-tip[data-side="top"]:after { bottom: -3px; }
.bar-tip[data-side="bottom"]:after { top: -3px; }
@keyframes tip-in { from { opacity: 0; } }

.deck-wrap { position: relative; display: flex; flex-direction: column; flex: 1; min-height: 0; width: 100%; padding-top: var(--deck-pad, 0px); }
.deck-back { position: absolute; left: 0; right: 0; top: 0; pointer-events: none; }
.surface:not(.expanded) .deck-back { display: none !important; }
.back-card { position: absolute; left: 0; right: 0; top: 0; min-height: 54px; padding: 7px 13px; border-radius: var(--r-outer); background: var(--ink-back-1); box-shadow: var(--specular), var(--shadow-back); transform-origin: center top; pointer-events: auto; cursor: pointer; display: flex; align-items: flex-start; gap: 6px; transition: transform .24s var(--ease-spring), background-color .18s var(--ease-out), opacity .2s var(--ease-out); }
.back-card[data-depth="1"] { z-index: 2; top: calc(var(--deck-pad, 38px) - 38px); transform: scale(.96); opacity: 1; }
.back-card[data-depth="1"]:hover { transform: translateY(-4px) scale(.97); background: var(--ink); }
.back-card[data-depth="2"] { z-index: 1; top: calc(var(--deck-pad, 72px) - 72px); background: var(--ink-back-2); transform: scale(.915); opacity: .98; }
.back-card[data-depth="2"]:hover { transform: translateY(-4px) scale(.925); background: var(--ink-back-1); opacity: 1; }
.back-card-num { font: 600 11px/22px ui-monospace, SFMono-Regular, monospace; color: var(--ink-mute); flex: none; }
.back-card-pill { display: inline-flex; align-items: center; gap: 5px; height: 22px; max-width: 245px; padding: 0 8px; border-radius: 999px; background: var(--ink-raised); font-size: var(--t-tiny); color: var(--ink-fg-2); overflow: hidden; }
.back-card-pill b { color: var(--pen); font-weight: 600; flex: none; }
.back-card-pill span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.back-card-hint { margin-left: auto; font-size: 11px; line-height: 22px; color: var(--ink-mute); white-space: nowrap; }

.card-shell { position: relative; z-index: 4; display: flex; flex-direction: column; flex: 1; min-height: 0; overflow: hidden; border-radius: var(--r-outer); background: var(--ink-glass); backdrop-filter: blur(26px) saturate(1.45); -webkit-backdrop-filter: blur(26px) saturate(1.45); box-shadow: var(--specular), var(--shadow); }
.surface:not(.expanded) .deck-wrap, .surface:not(.expanded) .card-shell { display: contents; }
.morph-ghost { position: fixed; pointer-events: none; z-index: 2147483644; background: var(--ink-glass); box-shadow: var(--specular), var(--shadow); }

.resize { position: absolute; right: 0; bottom: 0; width: 16px; height: 16px; display: none; cursor: nwse-resize; touch-action: none; z-index: 6; }
.surface.expanded .resize { display: block; }
.resize::before { content: ""; position: absolute; right: 4px; bottom: 4px; width: 8px; height: 8px; border-right: 2px solid var(--ink-mute); border-bottom: 2px solid var(--ink-mute); border-bottom-right-radius: 2px; opacity: .32; transition: opacity .15s; }
.resize:hover::before { opacity: .75; }
.surface:not(:hover) .resize::before { opacity: 0; }
@media (hover: none) { .resize::before { opacity: .55; } }

.head { display: flex; align-items: center; gap: 5px; padding: 11px 11px 6px 14px; font-size: var(--t-meta); color: var(--ink-mute); cursor: grab; user-select: none; touch-action: none; }
.surface.dragging .head { cursor: grabbing; }
.turn-count { font: 600 11px/1 ui-monospace, SFMono-Regular, monospace; color: var(--ink-mute); flex: none; padding-right: 2px; }
.anchor-pill { display: inline-flex; flex: 0 1 auto; min-width: 0; justify-content: flex-start; align-items: center; gap: 5px; height: 23px; max-width: 215px; padding: 0 8px; border-radius: 999px; background: var(--ink-raised); font-size: var(--t-tiny); color: var(--ink-fg-2); overflow: hidden; text-align: left; }
.anchor-pill .title { font-weight: 600; color: var(--pen); flex: none; }
.anchor-pill .anchor-quote { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.anchor-pill:hover { background: var(--ink-hover); color: var(--ink-fg); }
.head-acts { margin-left: auto; display: inline-flex; align-items: center; gap: 1px; flex: none; }
.head-acts button { height: 24px; padding: 0 5px; border-radius: var(--r-small); font-size: var(--t-tiny); color: var(--ink-mute); }
.head-acts button.icon { width: 24px; padding: 0; }
.head-acts button svg { width: 13.5px; height: 13.5px; }
.head-acts .handoff { padding: 0 7px; gap: 4px; }
.head-acts .handoff svg { width: 13px; height: 13px; color: currentColor; }
.head-acts .copy-label { display: none; }
.head-acts button.icon[data-copied] { width: auto; padding: 0 6px; gap: 4px; color: var(--ink-fg-2); }
.head-acts [data-copied] .copy-label { display: inline; font-size: 0; }
.head-acts [data-copied] .copy-label::before { content: "已复制"; font-size: var(--t-tiny); }
.surface.live .head-acts [data-act="copy"],
.surface.live .head-acts [data-act="speak"],
.surface.live .head-acts [data-act="handoff"],
.surface.live .head-acts [data-act="answer-more"] { display: none; }

.messages { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: var(--ink-hover) transparent; padding: 4px 16px 8px; max-height: min(380px, 50vh); }
.surface.resized .messages { max-height: none; }
.turn[data-inactive="1"] { display: none; }
.question { font-size: var(--t-meta); line-height: 1.5; margin-bottom: 6px; color: var(--ink-mute); overflow-wrap: anywhere; white-space: pre-wrap; }
.question svg { width: 12px; height: 12px; margin-right: 4px; vertical-align: -2px; stroke-width: 2; color: var(--ink-mute); }
.voice-pending .question { color: var(--ink-fg-2); }
.voice-pending > .source { margin: 0 0 6px; font-size: var(--t-meta); line-height: 1.5; color: var(--ink-mute); display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; }
.answer, .answer-summary { font-size: 13.5px; line-height: 1.68; color: var(--ink-fg-2); overflow-wrap: anywhere; }
.answer:not(:has(.lead)) { color: var(--ink-fg); }
.answer .lead { display: block; margin-bottom: 5px; font-size: var(--t-body); font-weight: 600; line-height: 1.48; color: var(--ink-fg); }
.answer .fresh { animation: word-in .4s var(--ease-word) both; }
.answer.thinking::before { content: ""; display: block; width: 9px; height: 9px; margin: 6px 2px; border-radius: 50%; background: var(--pen); animation: thinking 1.25s ease-in-out infinite; }
@keyframes word-in { from { opacity: 0; } }
@keyframes thinking { 50% { transform: scale(1.25); } }
.answer > :first-child { margin-top: 0; }
.answer > :last-child { margin-bottom: 0; }
.answer p { margin: 7px 0; }
.answer h1, .answer h2, .answer h3 { font-size: var(--t-body); line-height: 1.48; margin: 10px 0 5px; font-weight: 600; color: var(--ink-fg); }
.answer ul, .answer ol { padding-left: 19px; margin: 6px 0; }
.answer li { margin: 3px 0; }
.answer li::marker { color: var(--ink-mute); }
.answer strong { color: var(--ink-fg); font-weight: 600; }
.answer code { font: var(--t-meta)/1.6 ui-monospace, SFMono-Regular, monospace; background: var(--ink-hover); border-radius: 4px; padding: 1px 4px; color: var(--ink-fg); }
.answer pre { background: var(--ink-raised); border-radius: var(--r-inner); padding: 10px; overflow: auto; }
.answer pre code { padding: 0; background: transparent; white-space: pre; }
.answer a { color: var(--ink-fg); text-decoration: underline; text-decoration-color: var(--pen-soft); text-underline-offset: 3px; }
.answer blockquote { margin: 8px 0; padding-left: 10px; border-left: 2px solid var(--ink-rule); color: var(--ink-fg-2); }
.answer hr { height: 1px; margin: 10px 0; border: 0; background: var(--ink-rule); }
.answer table { display: block; max-width: 100%; overflow: auto; border-collapse: collapse; font-size: var(--t-ui); }
.answer td, .answer th { padding: 4px 8px; border: 1px solid var(--ink-rule); }
${READABLE_TABLE_STYLES}

.meta { display: flex; align-items: center; flex-wrap: wrap; gap: 2px 6px; margin-top: 6px; min-height: 22px; font-size: var(--t-meta); color: var(--ink-mute); }
.meta:empty { display: none; }
.meta .status:not(.err) { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.meta button { height: 22px; padding: 0 7px; border-radius: var(--r-small); font-size: var(--t-meta); color: var(--pen); }
.status.err { color: var(--warn); }
.tag { color: var(--ink-fg-2); }

${CHART_STYLES}
.event { display: grid; gap: 8px; }
.event input { height: 35px; padding: 0 11px; border: 0; border-radius: var(--r-inner); outline: none; background: var(--ink-raised); box-shadow: inset 0 0 0 1px var(--ink-rule); font: inherit; font-size: 14px; font-weight: 500; color: var(--ink-fg); }
.event input::placeholder { color: var(--ink-mute); }
.event input:focus-visible { box-shadow: inset 0 0 0 1.5px var(--pen-soft); }
.event .when { font-size: var(--t-ui); color: var(--ink-fg-2); }
.event .go { justify-self: start; padding: 0 14px; background: var(--ink-fg); color: var(--ink); font-weight: 600; }
@media (hover: hover) and (pointer: fine) { .event .go:not(:disabled):hover { background: color-mix(in srgb, var(--ink-fg) 86%, var(--ink)); } }
.event .saved { font-size: var(--t-meta); color: var(--ink-mute); }
.event .saved:empty { display: none; }

.candidate-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 2px 14px 4px; padding: 4px 8px; border-radius: var(--r-small); background: color-mix(in srgb, var(--pen) 10%, transparent); font-size: var(--t-tiny); color: var(--pen); }
.candidate-bar span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.candidate-bar button { height: 20px; padding: 0 6px; border-radius: 5px; font-size: 11px; color: var(--pen); }

.composer { display: flex; align-items: center; gap: 5px; margin: 4px 13px 12px; padding: 4px 5px 4px 10px; border: 0; border-radius: var(--r-inner); background: var(--ink-raised); transition: box-shadow .16s var(--ease-out), background-color .16s var(--ease-out); }
.composer:focus-within { box-shadow: inset 0 0 0 1.25px var(--pen-soft); }
button.depth { height: 22px; margin: 0; padding: 0 6px; border: 0; border-radius: 5px; background: transparent; font-size: var(--t-tiny); color: var(--ink-mute); }
button.depth[aria-pressed="true"] { color: var(--pen); background: var(--ink-hover); font-weight: 500; }
textarea { resize: none; flex: 1; min-width: 0; height: 26px; max-height: 96px; padding: 3px 2px; border: 0; background: transparent; outline: none; line-height: 20px; font-size: var(--t-ui); color: var(--ink-fg); }
textarea::placeholder { color: var(--ink-mute); }
button.send { width: 24px; height: 24px; padding: 0; border-radius: 7px; background: var(--ink-fg); opacity: 1; }
button.send:disabled { background: color-mix(in srgb, var(--ink-mute) 26%, transparent); opacity: 1; }
button.send svg { color: var(--ink); width: 12.5px; height: 12.5px; stroke-width: 2.2; }
@media (hover: hover) and (pointer: fine) { button.send:not(:disabled):hover { background: color-mix(in srgb, var(--ink-fg) 86%, var(--ink)); } }
.chips { display: flex; flex-wrap: wrap; gap: 5px; margin: 0 13px 11px; padding: 0; overflow: visible; }
.chips button { height: 27px; padding: 0 10px; border: 1px solid var(--ink-rule); border-radius: 999px; background: transparent; font-size: var(--t-meta); color: var(--ink-fg-2); }
.chips button:hover { color: var(--ink-fg); background: var(--ink-hover); }
.error { font-size: var(--t-meta); color: var(--warn); padding: 2px 14px 6px; overflow-wrap: anywhere; }
.error.info { color: var(--ink-mute); }

.menu { position: fixed; pointer-events: auto; width: 204px; padding: 4px; border: 1px solid var(--ink-rule); background: var(--ink); border-radius: 10px; box-shadow: var(--shadow); display: flex; flex-direction: column; transform-origin: top right; animation: menu-in .16s var(--ease-out); }
.menu[data-side="top"] { animation-name: menu-in-up; }
.menu[data-instant="1"] { animation: none; }
.menu button { justify-content: flex-start; width: 100%; height: 30px; padding: 0 8px; border-radius: var(--r-small); font-size: 12.5px; }
.menu button:active:not(:disabled) { transform: scale(.98); }
.menu button[aria-checked="true"]::after { content: "✓"; margin-left: auto; color: var(--pen); }
.menu-label { padding: 5px 8px 3px; font-size: var(--t-tiny); color: var(--ink-mute); }
.menu .menu-action { gap: 8px; }
.menu-action-icon { display: grid; place-items: center; width: 16px; height: 16px; color: var(--ink-mute); flex: none; }
.menu-action-icon svg { width: 14px; height: 14px; stroke-width: 1.75; }
.menu .menu-action:hover .menu-action-icon, .menu .menu-action:hover .menu-action-icon svg { color: var(--ink-fg); }
.menu-kbd { margin-left: auto; font-size: 11px; color: var(--ink-mute); letter-spacing: .02em; }
.menu .rule { height: 1px; margin: 4px 6px; background: var(--ink-rule); }
.menu-mute-row { display: flex; align-items: center; justify-content: space-between; gap: 4px; min-height: 28px; padding: 2px 4px 2px 8px; }
.menu-mute-label { font-size: var(--t-tiny); color: var(--ink-mute); white-space: nowrap; }
.menu-mute-actions { display: inline-flex; align-items: center; gap: 2px; }
.menu-mute-actions button { width: auto; height: 22px; padding: 0 6px; border-radius: 5px; font-size: var(--t-tiny); color: var(--ink-mute); }
.menu-mute-actions button:hover { color: var(--ink-fg); }

.restore-wrap { position: fixed; right: 20px; bottom: 20px; pointer-events: auto; }
.restore { position: relative; display: inline-flex; align-items: center; justify-content: flex-end; height: 40px; min-width: 40px; padding: 0; border-radius: 999px; background: transparent; color: var(--ink); font-size: var(--t-meta); font-weight: 500; overflow: visible; animation: orb-pop .28s var(--ease-spring); transition: min-width .38s var(--ease-spring); }
@media (hover: hover) and (pointer: fine) { .restore:not(:disabled):hover { background: transparent; } }
.restore:hover, .restore:focus-visible { min-width: 158px; }
.restore-goo { position: absolute; right: -16px; top: -16px; width: 196px; height: 72px; pointer-events: none; filter: url(#bys-goo); }
.restore-goo-orb { position: absolute; right: 16px; top: 16px; width: 40px; height: 40px; border-radius: 50%; background: var(--ink-fg); transition: transform .36s var(--ease-spring); }
.restore-goo-pill { position: absolute; right: 16px; top: 16px; width: 40px; height: 40px; border-radius: 999px; background: var(--ink-fg); transform: translateX(0) scale(.72); transition: width .38s var(--ease-spring), transform .38s var(--ease-spring); }
.restore:hover .restore-goo-orb, .restore:focus-visible .restore-goo-orb { transform: scale(.94); }
.restore:hover .restore-goo-pill, .restore:focus-visible .restore-goo-pill { width: 112px; transform: translateX(-44px) scale(1); }
.restore-fg { position: relative; z-index: 2; display: inline-flex; align-items: center; justify-content: flex-end; height: 40px; pointer-events: none; }
.restore-text { display: inline-flex; align-items: center; justify-content: center; width: 112px; margin-right: 4px; opacity: 0; transform: translateX(18px); white-space: nowrap; color: var(--ink); transition: opacity .22s var(--ease-out) .06s, transform .34s var(--ease-spring); }
.restore:hover .restore-text, .restore:focus-visible .restore-text { opacity: 1; transform: translateX(0); }
.restore-orb { width: 40px; height: 40px; display: grid; place-items: center; flex: none; color: var(--ink); }
.restore-orb::before { content: ""; width: 9px; height: 9px; border-radius: 50%; background: var(--ink); transition: transform .32s var(--ease-spring); }
.restore:hover .restore-orb::before, .restore:focus-visible .restore-orb::before { transform: scale(.82); }
@keyframes orb-pop { from { opacity: 0; transform: scale(.68); } to { opacity: 1; transform: none; } }

:host([data-bys-guide-yield="1"]) .surface, :host([data-bys-guide-yield="1"]) .link { opacity: .34; }
.surface.receding { opacity: .28; transition-duration: .12s; }
.surface.glide { transition: left .28s var(--ease-out), top .28s var(--ease-out), opacity .2s var(--ease-out); }
.surface.enter { transform-origin: var(--origin, top left); animation: card-in .18s var(--ease-out); }
.surface.morph { transform-origin: var(--origin, top left); animation: card-morph .20s var(--ease-out); }
@keyframes menu-in { from { opacity: 0; transform: scale(.96) translateY(-3px); } to { opacity: 1; transform: none; } }
@keyframes menu-in-up { from { opacity: 0; transform: scale(.96) translateY(3px); } to { opacity: 1; transform: none; } }
@keyframes card-in { from { opacity: 0; transform: scale(.96) translateY(3px); } to { opacity: 1; transform: none; } }
@keyframes card-morph { from { opacity: .88; transform: scale(.96) translateY(-3px); } to { opacity: 1; transform: none; } }
@keyframes link-grow { from { transform: scaleX(0); opacity: 0; } to { transform: scaleX(1); opacity: 1; } }

.reader { position: fixed; left: 50%; bottom: 18px; transform: translateX(-50%); display: flex; align-items: center; gap: 2px; padding: 4px; max-width: calc(100vw - 24px); background: var(--ink-glass); backdrop-filter: blur(18px); -webkit-backdrop-filter: blur(18px); border-radius: 999px; box-shadow: var(--shadow-bar); pointer-events: auto; animation: reader-enter .16s var(--ease-out); }
.reader button { border-radius: 999px; }
.reader-label { padding: 0 8px; color: var(--ink-fg-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.reader-rate { min-width: 46px; font-variant-numeric: tabular-nums; color: var(--ink-fg-2); }
@keyframes reader-enter { from { opacity: 0; transform: translateX(-50%) translateY(4px); } to { opacity: 1; transform: translateX(-50%); } }

.link { position: fixed; height: 1.5px; background: color-mix(in srgb, var(--pen) 48%, transparent); pointer-events: none; transform-origin: left center; animation: link-grow .18s var(--ease-out) both; }
.link::before { content: ""; position: absolute; left: -2.5px; top: -1.75px; width: 5px; height: 5px; border-radius: 50%; background: var(--pen); opacity: .7; }
.surface.receding ~ .link { opacity: .28; }
@media (prefers-reduced-motion: reduce) { .surface.enter, .surface.morph, .link, .menu, .reader, .bar-tip, .answer .fresh, .answer.thinking::before { animation: none; } button, .surface, .surface.glide, .back-card, .deck-wrap, .plot i, .plot b { transition: none; } }
`;
