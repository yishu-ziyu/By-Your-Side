import { resolveDiagramCite, replaceProseCites, type AnswerSource, type AnswerSourceMap } from "../../../shared/answer-source.js";
import { extractContextTokens, isStrongNumber } from "../../../shared/citation-match.js";
import DOMPurify from "dompurify";
import { marked } from "marked";
import { activeTargetTab, isPopout, targetWindowId } from "./target-window.js";
import { ChartColumn, createElement as icon, LayoutGrid, Table2 } from "lucide";
import { parseTableRows, renderSelectionChartWidget, type SelectionTable } from "../shared/table-chart.js";
import { fillInput } from "./fill-input.js";
import { splitCardActions } from "./turn-display.js";
import { type Block, type Card, type CardField, type CardInput, type Cell, type RowSource, type PendingComponent, appStreamProgress, digest, cardEvidence, cardFormulaAudit, cardSpans, evaluate, fillRefs, resolveProse, showFormula, showValue, splitAnswer } from "../../../shared/answer-cards.js";
import { escapeHtml as esc } from "../shared/display.js";
import { keepOpenedImages } from "../shared/answer-html.js";
import { captureCitationContext, clearFailure, noteFailure } from "./sonar-citations.js";
import { openCitedSource, peekCitedSource, revealKnownSource } from "./answer-sources.js";
import { isMiniAppsOn, MINI_APPS_KEY } from "../shared/mini-apps.js";
import { answerUiNet } from "./answer-ui-net.js";
import { sketchHtml, sketchNotesHtml } from "./answer-sketch.js";
import { describeSavedToolCapabilities, inferSavedToolCapabilities, TOOL_PAGE_MESSAGE, siteOf, type SavedToolSurface, type ToolCaptionsReply, type ToolPageContent, type ToolPageSection } from "../../../shared/saved-tools.js";
import { removeTool, saveTool, savedToolWith } from "./saved-tools.js";
import { isPageElementSource, type PageElementSource } from "../../../shared/protocol.js";
import { plainError } from "../../../shared/user-facing.js";

const keyed = (key: string, html: string) => html.replace(/^<(\w+)/, `<$1 data-gc-key="${key}" data-gc-sig="${digest(html)}"`);

const BAR = '<i class="gc-bar"></i>';

const live = (c: { expr?: string; unit?: string }) => (c.expr ? ` data-gc-expr="${esc(c.expr)}" data-gc-unit="${esc(c.unit ?? "")}"` : "");

const formulaHtml = (formula: string, expr?: string) => (expr ? `<span data-gc-formula="${esc(expr)}">${esc(formula)}</span>` : esc(formula));

const fromAttrs = (from?: RowSource) => (from ? ` data-gc-tab="${esc(from.tab)}" data-gc-find="${esc(from.find)}"` : "");

const cellHtml = (c: Cell, tag: string, cls = "", render: (value: string) => string = esc) => `<${tag}${cls}${live(c)}>${render(c.value)}</${tag}>`;

const tidyNumber = (text: string) => text
  .replace(/([¥$€£]\s?)([1-9]\d{3,14})(?![\d,])/g, (_, sign: string, digits: string) => sign + Number(digits).toLocaleString("zh-CN"))
  .replace(/^([1-9]\d{4,9})(?=(?:\.\d+)?\s*(?:[元万亿人个次件份台%]|km|kg)?$)/, (digits: string) => Number(digits).toLocaleString("zh-CN"));

const WIDE_STAT = 10;
const wideStats = (values: string[]) => values.some((v) => v.length > WIDE_STAT);

const SLIDER_STEPS = 20;

function fieldHtml(f: CardField): string {
  const head = `<div class="gc-field-head"><span class="k">${esc(f.label)}</span>${f.from ? `<span class="from">· ${esc(f.from)}</span>` : ""}<span class="gc-missing-note">还没填</span></div>`;
  const control = f.options
    ? `<div class="gc-chips" role="radiogroup" aria-label="${esc(f.label)}">${f.options.map((o) => `<button type="button" class="gc-chip" role="radio" aria-checked="${o === f.value}" data-gc-option="${esc(o)}">${esc(o)}</button>`).join("")}</div>`
    : `<input type="text" class="gc-text" value="${esc(f.value)}" aria-label="${esc(f.label)}">`;

  return `<div class="gc-field" data-gc-field="${esc(f.id)}" data-gc-label="${esc(f.label)}"${f.required ? " data-gc-required" : ""}>${head}${control}</div>`;
}

function inputHtml(v: CardInput): string {
  const range = `min="${v.min}" max="${v.max}" step="${v.step}" value="${v.value}" data-gc-var="${esc(v.id)}"`;
  const slider = (v.max - v.min) / v.step > SLIDER_STEPS ? `<input type="range" class="gc-range" ${range} aria-label="${esc(v.label)}">` : "";

  return `<div class="gc-input"><span class="k">${esc(v.label)}</span><span class="gc-stepper"><button type="button" class="gc-bump" data-gc-bump="-1" aria-label="减少${esc(v.label)}">−</button><input type="number" class="gc-num" inputmode="decimal" ${range} data-gc-unit="${esc(v.unit ?? "")}" aria-label="${esc(v.label)}">${v.unit ? `<span class="u">${esc(v.unit)}</span>` : ""}<button type="button" class="gc-bump" data-gc-bump="1" aria-label="增加${esc(v.label)}">+</button></span>${slider}</div>`;
}

function placeholder(p: PendingComponent, key: string, cols: number): string {
  const has = (name: string) => new RegExp(String.raw`(?:^|\s)${name}=`).test(p.written);
  const ph = `data-gc-key="${key}" aria-hidden="true"`;

  switch (p.tag) {
    case "stat": return `<div class="gc-stat gc-ph" ${ph}><div class="k">${BAR}</div><div class="v">${BAR}</div>${has("note") || /(?:^|\s)value="=/.test(p.written) ? `<div class="n">${BAR}</div>` : ""}</div>`;
    case "step": return `<li class="gc-step gc-ph" ${ph}><span class="num"></span><div><div class="t">${BAR}</div>${has("detail") ? `<div class="d">${BAR}</div>` : ""}</div></li>`;
    case "option": return `<div class="gc-option gc-ph" ${ph}><div class="gc-row">${BAR}${has("meta") ? `<span class="meta">${BAR}</span>` : ""}</div><div class="gc-why">${BAR}</div></div>`;
    case "tr": return `<tr class="gc-ph" ${ph}>${`<td>${BAR}</td>`.repeat(cols)}</tr>`;
    case "check": return `<li class="gc-check gc-ph" ${ph}><label><span></span><span><span class="t">${BAR}</span>${has("note") ? `<span class="d">${BAR}</span>` : ""}</span></label></li>`;
    case "callout": return `<div class="gc-callout gc-ph" ${ph}>${BAR}</div>`;
    case "table": return `<div class="gc-ph gc-ph-table" ${ph}>${BAR}</div>`;
    case "diagram": return `<div class="gc-diagram gc-ph" ${ph}>${BAR.repeat(3)}</div>`;
  }
}

const KIND: Record<PendingComponent["tag"], Block["kind"]> = { stat: "stats", step: "steps", option: "options", table: "table", tr: "table", check: "checks", callout: "callout", diagram: "diagram" };

const STANDALONE = new Set<PendingComponent["tag"]>(["table", "callout", "diagram"]);

const textHtml = (text: string, values: ReadonlyMap<string, string>) => fillRefs(esc(text), values, (v, id) => `<span data-gc-ref="${esc(id)}">${esc(v)}</span>`, "…");

function blockHtml(b: Block, i: number, extra: string, values: ReadonlyMap<string, string>, sources?: AnswerSourceMap): string {
  const key = (j: number) => `b${i}.${j}`;
  const t = (text: string) => textHtml(text, values);

  switch (b.kind) {
    case "fields":
      return `<div class="gc-fields" data-gc-key="b${i}">${b.items.map((f, j) => keyed(key(j), fieldHtml(f))).join("")}${extra}</div>`;
    case "app":
      return "";
    case "inputs":
      return `<div class="gc-inputs" data-gc-key="b${i}">${b.items.map((v, j) => keyed(key(j), inputHtml(v))).join("")}</div>`;
    case "stats":
      return `<div class="gc-stats${wideStats(b.items.map((s) => tidyNumber(s.value))) ? " wide" : ""}" data-gc-key="b${i}">${b.items.map((s, j) => {
        const broken = Boolean(s.expr && s.computed === undefined);
        const note = s.noteValue
          ? t(s.noteValue.prefix) + `<span${live(s.noteValue)}>${esc(s.noteValue.value)}</span>`
          : s.note && t(s.note);
        const noteParts = [note, broken ? "公式未复算，请核对" : ""].filter(Boolean);

        return keyed(key(j), `<div class="gc-stat${s.tag ? " best" : ""}${broken ? " gc-warn" : ""}"${fromAttrs(s.from)}><div class="k"><span>${t(s.label)}</span>${s.tag ? `<span class="tag">${esc(s.tag)}</span>` : ""}</div><div class="v"${live(s)}${s.id ? ` data-gc-id="${esc(s.id)}"${!s.expr && s.computed !== undefined ? ` data-gc-number="${s.computed}"` : ""}` : ""}>${esc(tidyNumber(s.value))}</div><div class="n">${noteParts.join(" · ")}</div></div>`);
      }).join("")}${extra}</div>`;
    case "steps":
      return `<ol class="gc-steps" data-gc-key="b${i}">${b.items.map((s, j) => keyed(key(j), `<li class="gc-step"><span class="num">${j + 1}</span><div><div class="t">${t(s.title)}</div>${s.detail ? `<div class="d">${t(s.detail)}</div>` : ""}</div></li>`)).join("")}${extra}</ol>`;
    case "options":
      return `<div class="gc-options" data-gc-key="b${i}">${b.items.map((o, j) => keyed(key(j), `<div class="gc-option${o.pick ? " pick" : ""}"${fromAttrs(o.from)}><div class="gc-row"><span class="name">${t(o.name)}</span>${o.pick ? '<span class="badge">推荐</span>' : ""}${o.value ? cellHtml({ ...o.value, value: tidyNumber(o.value.value) }, "span", ' class="price"') : ""}${o.meta ? `<span class="meta">${t(o.meta)}</span>` : ""}</div>${o.value?.formula ? `<div class="gc-why">${formulaHtml(o.value.formula, o.value.expr)}</div>` : ""}<div class="gc-why">${t(o.why)}</div></div>`)).join("")}${extra}</div>`;
    case "table":
      return `<div class="gc-table-scroll" data-gc-key="b${i}"><table class="gc-table"><thead><tr>${b.cols.map((c) => `<th>${t(c)}</th>`).join("")}</tr></thead><tbody>${b.rows.map((r, j) => keyed(key(j), `<tr${r.tag ? ' class="best"' : ""}${fromAttrs(r.from)}>${r.cells.map((c) => cellHtml(c, "td", "", t)).join("")}</tr>`)).join("")}${extra}</tbody></table></div>`;
    case "checks":
      return `<ul class="gc-checks" data-gc-key="b${i}">${b.items.map((c, j) => keyed(key(j), `<li class="gc-check"><label><input type="checkbox"><span><span class="t">${t(c.text)}</span>${c.note ? `<span class="d">${t(c.note)}</span>` : ""}</span></label></li>`)).join("")}${extra}</ul>`;
    case "callout":
      return keyed(`b${i}`, `<div class="gc-callout ${b.tone}">${t(b.text)}</div>`);
    case "sketches":
      return `<div class="gc-sketches" data-gc-key="b${i}">${b.sketches.map((s, j) => {
        const html = sketchHtml(s, b.cut, sources);

        return keyed(key(j), s.late ? `<div class="gc-sketch gc-ph" aria-hidden="true">${BAR.repeat(3)}${html ? `<div class="gc-sketch gc-sketch-late">${html}</div>` : ""}</div>` : `<div class="gc-sketch"${s.kind ? ` data-sketch="${s.kind}"` : ""}>${html}</div>`);
      }).join("")}${sketchNotesHtml(b, `b${i}`)}</div>`;
    case "diagram": {
      const cites = Object.entries(b.cites).flatMap(([node, cite]) => { const value = resolveDiagramCiteCached(cite, sources); return value ? [[node, value] as const] : []; });
      const missing = Object.keys(b.cites).length - cites.length + (b.stray ?? 0);
      const list = cites.length ? `<ul class="gc-cites" hidden>${cites.map(([node, c]) => `<li data-node="${esc(node)}" data-from="${esc(c.from)}" data-source-url="${esc(c.url ?? "")}" data-anchor="${esc(c.anchor)}" data-before="${esc(c.before)}" data-near="${esc(c.near)}">${esc(c.text)}</li>`).join("")}</ul><div class="gc-diagram-hint gc-diagram-action">点方块看原文</div><div class="gc-quote" hidden><div class="gc-quote-from"></div><q></q>${cites.some(([, c]) => c.url) ? '<div><a class="gc-source-link" hidden target="_blank" rel="noopener noreferrer">查看原文</a></div>' : ""}</div>` : "";

      return keyed(`b${i}`, `<div class="gc-diagram" data-diagram="${encodeURIComponent(b.source)}"><div class="gc-diagram-canvas"></div>${list}${missing ? `<div class="gc-diagram-hint">有 ${missing} 处来源未能核对</div>` : ""}</div>`);
    }
  }
}

function unfinishedAppHtml(tag: "ui" | "app"): string {
  const label = tag === "ui" ? "界面没有写完" : "小程序没有写完";

  return `<div class="gen-card gen-app-card"><div class="gc-app"><div class="gc-app-wait"><span>${label}</span></div></div></div>`;
}

function formulaAuditHtml(card: Card): string {
  const broken = card.closed ? cardFormulaAudit(card).brokenLabels : [];

  return broken.length ? `<div class="gc-audit warn"><span>公式未能本地复算：${esc(broken.join("、"))}，请核对原页</span></div>` : "";
}

function appCardHtml(card: Card, app: Extract<Block, { kind: "app" }>): string {
  if (app.surface === "ui") {
    if (!card.closed) return `<div class="gen-card gen-app-card"><div class="gc-app" data-gc-key="app" data-app-live data-app="${encodeURIComponent(app.html)}" data-app-title="${esc(app.title)}" data-app-surface="ui"><div class="gc-app-frame"></div><div class="gc-app-wait">${BAR}<span>正在做界面…</span></div><div class="gc-app-bar" hidden></div></div></div>`;
    const freshAttr = takeFreshAppAttr();

    return `<div class="gen-card gen-app-card" data-gc-card="${card.key}">${keyed("app", `<div class="gc-app" data-app="${encodeURIComponent(app.html)}" data-app-title="${esc(app.title)}" data-app-surface="ui"><div class="gc-app-frame"></div><div class="gc-app-bar" hidden></div></div>`).replace(/^<div\b/, `<div${freshAttr}`)}</div>`;
  }
  const head = `<div class="gc-app-head"><span class="gc-app-title">${esc(app.title)}</span><span class="gc-app-note">助手写的小程序 · 不联网</span></div>`;

  if (!card.closed) {
    const progress = appStreamProgress(app.html);
    const meta = progress.lines > 0 ? `<span class="gc-app-lines">${progress.lines} 行</span>` : "";

    return `<div class="gen-card gen-app-card">${keyed("app", `<div class="gc-app gc-ph" aria-hidden="true">${head}<div class="gc-app-wait">${BAR}<span>${esc(progress.stage)}</span>${meta}</div></div>`)}</div>`;
  }
  const freshAttr = takeFreshAppAttr();

  return `<div class="gen-card gen-app-card" data-gc-card="${card.key}">${keyed("app", `<div class="gc-app" data-app="${encodeURIComponent(app.html)}" data-app-title="${esc(app.title)}">${head}<div class="gc-app-frame"></div><div class="gc-app-bar" hidden></div></div>`).replace(/^<div\b/, `<div${freshAttr}`)}</div>`;
}

function cardHtml(card: Card, sources?: AnswerSourceMap): string {
  const app = card.blocks[0]?.kind === "app" ? card.blocks[0] : undefined;

  if (app) return appCardHtml(card, app);
  const blocks = card.blocks.map((b, i) => {
    const p = card.pending;
    const joins = p && i === card.blocks.length - 1 && !STANDALONE.has(p.tag) && KIND[p.tag] === b.kind;
    const items = b.kind === "table" ? b.rows.length : b.kind === "callout" || b.kind === "diagram" || b.kind === "app" || b.kind === "sketches" ? 0 : b.items.length;

    return blockHtml(b, i, joins ? placeholder(p, `b${i}.${items}`, b.kind === "table" ? b.cols.length : 0) : "", card.values, sources);
  });
  const p = card.pending;
  const n = card.blocks.length;

  if (p && p.tag !== "tr" && (STANDALONE.has(p.tag) || card.blocks.at(-1)?.kind !== KIND[p.tag])) {
    const wrap = { stat: "div class=\"gc-stats\"", step: "ol class=\"gc-steps\"", option: "div class=\"gc-options\"", check: "ul class=\"gc-checks\"" } as const;

    blocks.push(p.tag === "table" || p.tag === "callout" || p.tag === "diagram" ? placeholder(p, `b${n}`, 0) : `<${wrap[p.tag]} data-gc-key="b${n}">${placeholder(p, `b${n}.0`, 0)}</${wrap[p.tag].split(" ")[0]}>`);
  }

  const body = blocks.join("");
  const renderCardBtn = (b: Card["buttons"][number]) => `<button type="button" class="gc-btn${b.primary ? " primary" : ""}" ${b.tab ? `data-card-tab="${esc(b.tab)}"` : b.submit ? `data-card-submit="${esc(b.label)}"` : `data-card-say="${esc(b.label)}"`}>${esc(b.label)}</button>`;
  const actionBudget = card.closed ? splitCardActions(card.buttons) : { visible: [], overflow: [] };
  const buttons = card.closed
    ? `${actionBudget.visible.map(renderCardBtn).join("")}${actionBudget.overflow.length ? `<details class="gc-more-actions"><summary class="gc-more-toggle">更多（${actionBudget.overflow.length}）</summary><div class="gc-more-list">${actionBudget.overflow.map(renderCardBtn).join("")}</div></details>` : ""}`
    : "";
  const rows = cardEvidence(card);
  const shared = rows.every((r) => r.source === rows[0]?.source);
  const sourced = rows.some((r) => r.source);
  const sourceCell = (r: (typeof rows)[number], i: number) => (!sourced || (shared && i > 0) ? "" : `<td class="s"${shared ? ` rowspan="${rows.length}"` : ""}>${r.source ? esc(r.source) : "—"}</td>`);
  const evidence = rows.length ? keyed("ev", `<div class="gc-evidence" hidden><div class="gc-table-scroll"><table><thead><tr><th>项</th><th>结果</th><th>怎么算</th>${sourced ? "<th>出处</th>" : ""}</tr></thead><tbody>${rows.map((r, i) => `<tr><td>${textHtml(r.label, card.values)}${r.tab ? `<button type="button" class="gc-btn gc-point" data-card-tab="${esc(r.tab)}">指给我看</button>` : ""}</td>${cellHtml(r, "td", ' class="r"')}<td class="f">${r.formula ? formulaHtml(r.formula, r.expr) : "—"}</td>${sourceCell(r, i)}</tr>`).join("")}</tbody></table></div></div>`) : "";
  const charted = card.closed && card.blocks.some((b) => b.kind === "table" && parseTableRows([b.cols, ...b.rows.map((r) => r.cells.map((c) => c.value))]));
  const chart = charted ? '<div class="gc-chart" data-gc-key="chart" data-gc-sig="chart" hidden></div>' : "";
  const shown = FACES.filter((f) => f.face === "answer" || (f.face === "chart" ? charted : rows.length > 0));
  const faces = shown.length > 1 ? keyed("faces", `<div class="gc-faces" role="group" aria-label="${shown.map((f) => f.label).join(" / ")}">${shown.map((f) => `<button type="button" class="gc-face" data-face="${f.face}" aria-pressed="${f.face === "answer"}" title="${f.label}" aria-label="${f.label}">${svg(f.glyph)}</button>`).join("")}</div>`) : "";
  const head = card.title ? `<div class="gc-head${faces ? " has-faces" : ""}"><div class="gc-title">${textHtml(card.title, card.values)}</div>${card.sub ? `<div class="gc-sub">${textHtml(card.sub, card.values)}</div>` : ""}</div>` : faces ? '<div class="gc-head has-faces" data-gc-key="head"></div>' : "";

  const audit = formulaAuditHtml(card);

  return `<div class="gen-card"${card.closed ? ` data-gc-card="${card.key}"` : ""}>${head}${body ? `<div class="gc-body" data-gc-key="body">${body}</div>` : ""}${chart}${evidence}${audit}${buttons ? `<div class="gc-actions">${buttons}</div>` : ""}${card.source && card.closed ? `<div class="gc-foot">${esc(card.source)}</div>` : ""}${faces}</div>`;
}

const svg = (node: Parameters<typeof icon>[0]) => {
  const el = icon(node);
  el.setAttribute("width", "14");
  el.setAttribute("height", "14");
  el.setAttribute("aria-hidden", "true");

  return el.outerHTML;
};

const FACES = [{ face: "answer", label: "结论", glyph: LayoutGrid }, { face: "chart", label: "图表", glyph: ChartColumn }, { face: "evidence", label: "依据", glyph: Table2 }] as const;

type Engine = typeof import("./diagram-engine.js");

const ENGINE_URL = { flow: "./diagram-engine.js", more: "./diagram-engine-more.js" };

const engines: Partial<Record<keyof typeof ENGINE_URL, Promise<Engine>>> = {};

const loadEngine = (kind: keyof typeof ENGINE_URL) => (engines[kind] ??= import(ENGINE_URL[kind]) as Promise<Engine>);

function cleanSvg(svg: string): Node {
  const fragment = DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true }, FORBID_TAGS: ["a", "image", "use", "foreignObject", "style"], RETURN_DOM_FRAGMENT: true }) ?? document.createDocumentFragment();

  for (const el of fragment.querySelectorAll("[style]")) if (/url\(|@import|expression/i.test(el.getAttribute("style") ?? "")) el.removeAttribute("style");

  return fragment;
}

const MIN_SCALE = 0.85;

const LINE_UNITS = 8;

function wrapLabels(source: string): string {
  const wrapLine = (line: string) => {
    let out = "";
    let width = 0;

    for (const ch of line) {
      const wide = /[\u2e80-\uffef]/.test(ch);

      if (width >= LINE_UNITS && (wide || ch === " ")) {
        out += "<br/>";
        width = 0;

        if (ch === " ") continue;
      }
      out += ch;
      width += wide ? 1 : 0.55;
    }

    return out;
  };

  return source.replace(/([[{(])"([^"\n]+)"([\]})])/g, (_all, open: string, text: string, close: string) => `${open}"${text.split(/<br\s*\/?>/i).map(wrapLine).join("<br/>")}"${close}`);
}

function narrower(source: string, render: Engine["render"]): string {
  const at = diagramStart(source);
  const flipped = source.slice(0, at) + source.slice(at).replace(/^((?:flowchart|graph)\s+)(TB|TD|LR)\b/, (_all, head: string, dir: string) => head + (dir === "LR" ? "TB" : "LR"));

  try {
    return flipped !== source && render(flipped, { fontSize: 13 }).width < render(source, { fontSize: 13 }).width ? flipped : source;
  } catch {
    return source;
  }
}

function fit(canvas: HTMLElement): void {
  const natural = Number(canvas.dataset.natural);

  if (!natural) return;
  const wide = natural * MIN_SCALE > canvas.clientWidth;

  canvas.classList.toggle("gc-diagram-wide", wide);
  canvas.querySelector("svg")?.style.setProperty("width", wide ? `${Math.round(natural * MIN_SCALE)}px` : "");
}

const fitter = new ResizeObserver((entries) => {
  for (const entry of entries) fit(entry.target as HTMLElement);
});

const mounted = new Map<HTMLElement, { destroy(): void }>();

function releaseDiagrams(): void {
  for (const [figure, m] of mounted) {
    if (figure.isConnected) continue;
    m.destroy();

    for (const canvas of figure.querySelectorAll(".gc-diagram-canvas")) fitter.unobserve(canvas);
    mounted.delete(figure);
  }
}

async function drawDiagram(figure: HTMLElement): Promise<void> {
  figure.dataset.drawn = "";
  const canvas = figure.querySelector<HTMLElement>(":scope > .gc-diagram-canvas");
  const source = decodeURIComponent(figure.dataset.diagram ?? "");

  if (!canvas) return;
  const fail = () => {
    const pre = document.createElement("pre");
    pre.className = "gc-diagram-source";
    pre.textContent = source;
    canvas.replaceChildren(pre);

    for (const el of figure.querySelectorAll(":scope > .gc-diagram-action, :scope > .gc-quote")) el.remove();
  };
  const cited = new Set([...figure.querySelectorAll<HTMLElement>(":scope > .gc-cites > li")].map((li) => li.dataset.node));

  try {
    const kind = diagramKind(source);
    const flow = kind === "flowchart" || kind === "graph";
    figure.dataset.kind = kind;
    const { mount, render } = await loadEngine(flow ? "flow" : "more");

    if (!figure.isConnected) return;
    mounted.set(figure, mount(canvas, flow ? narrower(wrapLabels(source), render) : source, {
      fontSize: 13, zoom: false, links: false, images: false, sanitize: cleanSvg, onError: fail,
      onRender: (result) => {
        canvas.dataset.natural = String(result.width);
        fit(canvas);

        for (const node of canvas.querySelectorAll<SVGElement>(".pele-node[data-id], .pele-cluster[data-id]")) {
          if (!cited.has(node.dataset.id)) continue;
          node.dataset.cited = "";
          node.classList.toggle("gc-sel", figure.dataset.selectedNode === node.dataset.id);
          node.setAttribute("tabindex", "0");
          node.setAttribute("role", "button");
        }
      },
    }));
    fitter.observe(canvas);
  } catch {
    fail();
  }
}

function openCite(node: SVGElement, event: Event): void {
  const figure = node.closest<HTMLElement>(".gc-diagram");
  const cite = figure && [...figure.querySelectorAll<HTMLElement>(":scope > .gc-cites > li")].find((li) => li.dataset.node === node.dataset.id);
  const quote = figure?.querySelector<HTMLElement>(":scope > .gc-quote");

  if (!figure || !cite || !quote) return;
  const { sourceUrl: url, anchor, before, near } = cite.dataset;
  const again = !url && node.classList.contains("gc-sel");

  for (const el of figure.querySelectorAll(".gc-sel")) el.classList.remove("gc-sel");
  quote.hidden = again;

  if (again) { delete figure.dataset.selectedNode; return; }
  figure.dataset.selectedNode = node.dataset.id;
  node.classList.add("gc-sel");
  quote.querySelector(".gc-quote-from")!.textContent = cite.dataset.from ? `原文 · ${cite.dataset.from}` : "原文";
  quote.querySelector("q")!.textContent = cite.textContent;
  const link = quote.querySelector<HTMLAnchorElement>(".gc-source-link");
  if (link) {
    link.hidden = !url;
    if (url) link.href = url;
    else link.removeAttribute("href");
  }

  if (url && anchor) void openCitedSource(node, { url, anchor, before: before ?? "", near: near ?? "" }, event);
}

const VALID_REF_ID = /^[A-Za-z_][\w-]*$/;
const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();
const BYTE_HEX = Array.from({ length: 256 }, (_, b) => b.toString(16).padStart(2, "0"));
const NONCE_POOL = new Uint8Array(256 * 16);
let noncePoolOffset = NONCE_POOL.length;

function nextNonce(): string {
  if (noncePoolOffset + 16 > NONCE_POOL.length) {
    crypto.getRandomValues(NONCE_POOL);
    noncePoolOffset = 0;
  }
  let out = "";

  for (let i = 0; i < 16; i += 1) out += BYTE_HEX[NONCE_POOL[noncePoolOffset + i]!]!;
  noncePoolOffset += 16;

  return out;
}

type ResolvedDiagramCite = ReturnType<typeof resolveDiagramCite>;
type SourceCiteCache = { text: string; from: string; byAnchor: Map<string, ResolvedDiagramCite> };

const MAX_CACHED_ANCHORS_PER_SOURCE = 512;
const sourceCiteCache = new WeakMap<AnswerSource, SourceCiteCache>();

function resolveDiagramCiteCached(cite: { source: string; anchor: string }, sources?: AnswerSourceMap): ResolvedDiagramCite {
  const src = sources?.get(cite.source);

  if (!src) return undefined;
  let entry = sourceCiteCache.get(src);

  if (!entry || entry.text !== src.text || entry.from !== src.from) {
    entry = { text: src.text, from: src.from, byAnchor: new Map() };
    sourceCiteCache.set(src, entry);
  }
  const key = cite.anchor.trim();

  if (entry.byAnchor.has(key)) return entry.byAnchor.get(key);
  const resolved = resolveDiagramCite(cite, sources);

  if (entry.byAnchor.size >= MAX_CACHED_ANCHORS_PER_SOURCE) entry.byAnchor.clear();
  entry.byAnchor.set(key, resolved);

  return resolved;
}

function encodeRefTokenId(id: string): string {
  let ascii = "";

  for (let i = 0; i < id.length; i += 1) {
    const code = id.charCodeAt(i);

    if (code >= 128) {
      const bytes = TEXT_ENCODER.encode(id);
      let out = "";

      for (let j = 0; j < bytes.length; j += 1) out += BYTE_HEX[bytes[j]!]!;

      return out;
    }
    ascii += BYTE_HEX[code]!;
  }

  return ascii;
}

function lowerHexNibble(code: number): number {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 97 && code <= 102) return code - 87;

  return -1;
}

function decodeRefTokenId(hex: string): string | null {
  if (!hex || hex.length % 2 !== 0) return null;
  const len = hex.length >> 1;
  let ascii = "";

  for (let i = 0; i < len; i += 1) {
    const hi = lowerHexNibble(hex.charCodeAt(i * 2));
    const lo = lowerHexNibble(hex.charCodeAt(i * 2 + 1));

    if (hi < 0 || lo < 0) return null;
    const byte = (hi << 4) | lo;

    if (byte >= 128) {
      const bytes = new Uint8Array(len);

      for (let k = 0; k < i; k += 1) bytes[k] = ascii.charCodeAt(k);
      bytes[i] = byte;
      for (let k = i + 1; k < len; k += 1) {
        const h2 = lowerHexNibble(hex.charCodeAt(k * 2));
        const l2 = lowerHexNibble(hex.charCodeAt(k * 2 + 1));

        if (h2 < 0 || l2 < 0) return null;
        bytes[k] = (h2 << 4) | l2;
      }

      return TEXT_DECODER.decode(bytes);
    }
    ascii += String.fromCharCode(byte);
  }

  return ascii;
}

function isDigitRange(text: string, start: number, end: number): boolean {
  if (start >= end) return false;
  for (let i = start; i < end; i += 1) {
    const c = text.charCodeAt(i);

    if (c < 48 || c > 57) return false;
  }

  return true;
}

function restoreRefTokens(html: string, nonce: string): string {
  const prefix = `bysref${nonce}x`;
  const suffix = `x${nonce}end`;
  let cursor = 0;
  let out = "";

  for (;;) {
    const hit = html.indexOf(prefix, cursor);

    if (hit < 0) return cursor === 0 ? html : out + html.slice(cursor);
    const idStart = hit + prefix.length;
    const xPos = html.indexOf("x", idStart);
    const endPos = xPos > idStart ? html.indexOf(suffix, xPos + 1) : -1;

    if (endPos >= 0) {
      const id = decodeRefTokenId(html.slice(idStart, xPos));
      const value = id !== null ? html.slice(xPos + 1, endPos) : "";

      if (id !== null && !value.includes("<")) {
        out += html.slice(cursor, hit) + (VALID_REF_ID.test(id) ? `<span data-gc-ref="${esc(id)}">${value}</span>` : html.slice(hit, endPos + suffix.length));
        cursor = endPos + suffix.length;
        continue;
      }
    }
    out += html.slice(cursor, idStart);
    cursor = idStart;
  }
}

function restoreCiteTokens(html: string, nonce: string, proseCiteHtml: readonly string[]): string {
  const prefix = `byscite${nonce}x`;
  const suffix = `x${nonce}end`;
  let cursor = 0;
  let out = "";

  for (;;) {
    const hit = html.indexOf(prefix, cursor);

    if (hit < 0) return cursor === 0 ? html : out + html.slice(cursor);
    const idxStart = hit + prefix.length;
    const endPos = html.indexOf(suffix, idxStart);

    if (endPos > idxStart && isDigitRange(html, idxStart, endPos)) {
      const item = proseCiteHtml[Number(html.slice(idxStart, endPos))];

      out += html.slice(cursor, hit) + (item ?? html.slice(hit, endPos + suffix.length));
      cursor = endPos + suffix.length;
      continue;
    }
    out += html.slice(cursor, idxStart);
    cursor = idxStart;
  }
}

export function renderAnswerHtml(text: string, renderProse: (markdown: string) => string, sources?: AnswerSourceMap): string {
  const spans = cardSpans(text);
  const parts = splitAnswer(text, spans);
  const cards = parts.flatMap((p) => ("card" in p && p.card ? [p.card] : []));
  let nonce = "";
  let hasRefTokens = false;
  const tokenNonce = () => (nonce ||= nextNonce());
  const bold = (value: string, id: string) => {
    hasRefTokens = true;
    const n = tokenNonce();

    return `**bysref${n}x${encodeRefTokenId(id)}x${value}x${n}end**`;
  };
  const proseCiteHtml: string[] = [];
  const linkable = (cite: { source: string; anchor: string }) => !!resolveDiagramCiteCached(cite, sources)?.url;
  const prepareProse = (prose: string) => replaceProseCites(resolveProse(prose, cards, bold), ({ source, anchor, label, words, mark }) => {
    const resolved = resolveDiagramCiteCached({ source, anchor }, sources);

    if (!resolved?.url || !resolved.anchor) return words;
    const title = esc(`回原页核对：${resolved.text}`);
    const idx = proseCiteHtml.push(
      `<span class="prose-cite${mark ? " cite-mark" : ""}" role="button" tabindex="0" data-cite-url="${esc(resolved.url)}" data-cite-anchor="${esc(resolved.anchor)}" data-cite-before="${esc(resolved.before ?? "")}" data-cite-near="${esc(resolved.near ?? "")}" title="${title}"${mark ? ` aria-label="${title}"` : ""}>${esc(label)}</span>`,
    ) - 1;
    const n = tokenNonce();

    return `byscite${n}x${idx}x${n}end`;
  }, linkable);
  const restoreTokens = (html: string) => {
    if (!nonce) return html;
    const withRefs = hasRefTokens ? restoreRefTokens(html, nonce) : html;

    return proseCiteHtml.length > 0 ? restoreCiteTokens(withRefs, nonce, proseCiteHtml) : withRefs;
  };

  let spanAt = 0;
  const occurrences = new Map<string, number>();

  return parts.map((p) => {
    if ("prose" in p) return p.prose.trim() ? restoreTokens(withMermaidDiagrams(prepareProse(p.prose), renderProse)) : "";
    const span = spans[spanAt++];

    if (p.card) {
      const key = p.card.key;
      const occurrence = occurrences.get(key) ?? 0;
      occurrences.set(key, occurrence + 1);
      return cardHtml(occurrence ? { ...p.card, key: key + ":" + occurrence } : p.card, sources);
    }
    if (span?.tag === "ui" || span?.tag === "app") return unfinishedAppHtml(span.tag);

    return "";
  }).join("");
}

const MERMAID_FENCE = /^ {0,3}(?:`{3,}|~{3,})mermaid[ \t]*\r?$/m;
const DRAWABLE = new Set(["flowchart", "graph", "timeline", "sequenceDiagram", "mindmap", "pie", "gantt", "stateDiagram", "stateDiagram-v2", "classDiagram", "erDiagram", "journey", "quadrantChart", "xychart", "xychart-beta"]);

function diagramStart(source: string): number {
  let at = 0;
  const skip = (pattern: RegExp) => {
    const match = pattern.exec(source.slice(at));
    if (match) at += match[0].length;
    return !!match;
  };

  skip(/^\s*---[^\S\n]*\r?\n[\s\S]*?\r?\n[^\S\n]*---[^\S\n]*(?=\r?\n|$)/);
  while (skip(/^\s+/) || skip(/^%%\{[\s\S]*?\}%%/) || skip(/^%%[^\n]*/));

  return at;
}

const diagramKind = (source: string) => /^[A-Za-z-]+/.exec(source.slice(diagramStart(source)))?.[0] ?? "";

function withMermaidDiagrams(prose: string, renderProse: (markdown: string) => string): string {
  const out: string[] = [];
  let cursor = 0;

  if (!MERMAID_FENCE.test(prose)) return renderProse(prose);
  prose = prose.replace(/\r\n?/g, "\n");
  let offset = 0;
  for (const token of marked.lexer(prose)) {
    const start = prose.indexOf(token.raw, offset);
    if (start < 0) return renderProse(prose);
    offset = start + token.raw.length;
    if (token.type !== "code" || token.lang !== "mermaid") continue;
    const fence = token.raw.trimEnd();
    if (!/(?:^|\n) {0,3}(?:`{3,}|~{3,})$/.test(fence)) continue;
    const source = token.text;
    if (!DRAWABLE.has(diagramKind(source))) continue;
    const before = prose.slice(cursor, start);

    if (before.trim()) out.push(renderProse(before));
    out.push(`<div class="gc-diagram" data-diagram="${encodeURIComponent(source)}"><div class="gc-diagram-canvas"></div></div><details class="gc-diagram-code"><summary>Mermaid 代码</summary>${renderProse(fence)}</details>`);
    cursor = start + fence.length;
  }

  if (!out.length) return renderProse(prose);
  const tail = prose.slice(cursor);

  if (tail.trim()) out.push(renderProse(tail));

  return out.join("");
}

function same(a: Node, b: Node): boolean {
  if (a.nodeType !== b.nodeType) return false;

  if (!(a instanceof Element) || !(b instanceof Element)) return true;

  if (a.hasAttribute("data-app-live")) return a.tagName === b.tagName && a.getAttribute("data-gc-key") === b.getAttribute("data-gc-key");

  return a.tagName === b.tagName && a.getAttribute("data-gc-key") === b.getAttribute("data-gc-key") && a.getAttribute("data-gc-sig") === b.getAttribute("data-gc-sig");
}

function enter(node: Node): void {
  if (node instanceof Element && !node.classList.contains("gc-ph")) node.classList.add("gc-in");
}

function syncAttributes(to: Element, from: Element): void {
  const fading = to.classList.contains("gc-in");
  const face = to.getAttribute("data-face");

  for (const { name } of [...to.attributes]) if (!from.hasAttribute(name)) to.removeAttribute(name);

  for (const { name, value } of [...from.attributes]) if (to.getAttribute(name) !== value) to.setAttribute(name, value);

  if (fading) to.classList.add("gc-in");

  if (face && to.classList.contains("gen-card")) to.setAttribute("data-face", face);
}

function showFace(card: HTMLElement, face: string): void {
  const body = card.querySelector<HTMLElement>(":scope > .gc-body");
  const evidence = card.querySelector<HTMLElement>(":scope > .gc-evidence");
  const chart = card.querySelector<HTMLElement>(":scope > .gc-chart");
  const foot = card.querySelector<HTMLElement>(":scope > .gc-foot");
  const buttons = [...card.querySelectorAll<HTMLElement>(":scope > .gc-faces .gc-face")];

  if (!buttons.some((b) => b.dataset.face === face)) {
    delete card.dataset.face;

    return;
  }

  if (face === "evidence" && card.dataset.face !== "evidence" && body && evidence) evidence.style.minHeight = `${body.offsetHeight + (foot?.offsetHeight ?? 0)}px`;
  card.dataset.face = face;
  if (evidence) evidence.hidden = face !== "evidence";

  if (chart) {
    const table = face === "chart" ? chartTable(card) : null;

    chart.hidden = !table;
    chart.replaceChildren(...(table ? [renderSelectionChartWidget(table).element] : []));
  }

  for (const b of buttons) b.setAttribute("aria-pressed", String(b.dataset.face === face));
}

function chartTable(card: HTMLElement): SelectionTable | null {
  for (const table of card.querySelectorAll(":scope > .gc-body .gc-table")) {
    const rows = [...table.querySelectorAll("tr")].map((row) => [...row.querySelectorAll("th,td")].map((cell) => cell.textContent ?? ""));
    const parsed = parseTableRows(rows);

    if (parsed) return parsed;
  }

  return null;
}

function syncChildren(to: Element, from: Element): void {
  const next = [...from.childNodes];

  next.forEach((node, i) => {
    const old = to.childNodes[i];

    if (!old) { enter(node); to.append(node);

 return; }

    if (!same(old, node)) {
      enter(node);
      const oldKey = old instanceof Element ? old.getAttribute("data-gc-key") : null;

      if (oldKey && next.slice(i + 1).some((n) => n instanceof Element && n.getAttribute("data-gc-key") === oldKey)) to.insertBefore(node, old);
      else old.replaceWith(node);

      return;
    }

    if (old instanceof Element && node instanceof Element) {
      // WHY: 边写边画的界面框里是已经加载的画框；换掉子节点会重载画框，画面闪一下又从头画。
      if (old.hasAttribute("data-app-live")) {
        syncAttributes(old, node);
        if (!old.hasAttribute("data-app-live")) old.querySelector(":scope > .gc-app-wait")?.remove();
        return;
      }
      if (node.hasAttribute("data-gc-sig")) return;
      syncAttributes(old, node);
      syncChildren(old, node);
    } else if (old.nodeValue !== node.nodeValue) old.nodeValue = node.nodeValue;
  });

  while (to.childNodes.length > next.length) to.lastChild!.remove();
}

export function dropPlaceholders(root: HTMLElement): void {
  for (const el of root.querySelectorAll<HTMLElement>(".gen-card .gc-app[data-app-live]")) el.outerHTML = `<div class="gc-app"><div class="gc-app-wait"><span>界面没有写完</span></div></div>`;

  for (const el of root.querySelectorAll(".gen-card [data-gc-late][hidden]")) el.removeAttribute("hidden");

  for (const el of root.querySelectorAll<HTMLElement>(".gen-card .gc-ph")) {
    // WHY: 回答中途停下时，已经收到的字要留给用户看，只是标明没写完。
    if (el.querySelector(":scope > .gc-sketch-late")) {
      el.classList.remove("gc-ph");
      el.removeAttribute("aria-hidden");
      continue;
    }
    // WHY: 回答结束会清掉占位。没闭合的界面只剩这个占位，清掉后用户只看得到文字。
    if (el.classList.contains("gc-app")) {
      const label = el.querySelector(".gc-app-wait span");

      if (label) label.textContent = el.querySelector(".gc-app-head") ? "小程序没有写完" : "界面没有写完";
      el.classList.remove("gc-ph");
      el.removeAttribute("aria-hidden");
      continue;
    }

    el.remove();
  }

  for (const el of root.querySelectorAll(".gen-card .gc-stats, .gen-card .gc-steps, .gen-card .gc-options, .gen-card .gc-checks, .gen-card .gc-sketches")) if (!el.children.length) el.remove();
  for (const body of root.querySelectorAll(".gen-card > .gc-body:empty")) body.remove();
}

function mergeCards(kept: readonly Element[], content: DocumentFragment, shown: boolean): ChildNode[] {
  const want: ChildNode[] = [];
  let k = 0;

  for (const node of [...content.childNodes]) {
    const old = node instanceof Element && node.classList.contains("gen-card") ? kept[k++] : undefined;

    if (old && node instanceof Element) {
      syncAttributes(old, node);
      syncChildren(old, node);

      if (old instanceof HTMLElement && old.dataset.face) {
        showFace(old, old.dataset.face);
      }
      want.push(old);
    } else {
      if (shown && node instanceof Element && node.classList.contains("gen-card")) enter(node);
      want.push(node);
    }
  }

  for (const card of kept) if (card instanceof HTMLElement && card.querySelector(".gc-field")) refreshForm(card);

  return want;
}

export function patchCardNodes(card: HTMLElement, html: string): ChildNode[] {
  const next = document.createElement("template");
  next.innerHTML = html;
  keepOpenedImages(next.content, card);

  return mergeCards([card], next.content, true);
}

export function patchAnswer(root: HTMLElement, html: string): void {
  const next = document.createElement("template");
  next.innerHTML = html;
  keepOpenedImages(next.content, root);
  const shown = root.childNodes.length > 0;
  const kept = [...root.children].filter((el) => el.classList.contains("gen-card") && !el.classList.contains("send-declined-card"));
  const trailing = [...root.children].filter((el): el is HTMLElement => el instanceof HTMLElement && el.matches(".answer-actions, .answer-panel, .send-declined-card"));
  for (const el of root.querySelectorAll<HTMLElement>("[data-tail]")) delete el.dataset.tail;

  const want = mergeCards(kept, next.content, shown);

  for (const node of [...root.childNodes]) {
    if (!want.includes(node) && !(node instanceof HTMLElement && trailing.includes(node))) node.remove();
  }
  const tailAnchor = trailing[0] ?? null;
  let at: ChildNode | null = root.firstChild;

  for (const node of want) {
    if (at && at instanceof HTMLElement && trailing.includes(at)) at = tailAnchor;
    if (node === at) { at = at.nextSibling; continue; }
    root.insertBefore(node, at ?? tailAnchor);
  }
}

type CardState = { vars?: Record<string, number>; checks?: number[]; fields?: Record<string, string>; submitted?: Record<string, string>; app?: string; at: number };

const STATE_PREFIX = "answerCard:";

let conversationOf = () => "default";
const currentUserTurn = () => [...document.querySelectorAll("#messages .msg.user")].at(-1);
let actionRevision = 0;
export const invalidateAppActions = (): void => { actionRevision += 1; };

const submittedStates = new WeakMap<HTMLElement, Record<string, string>>();

export function slotKeysFor(card: HTMLElement, conversationId = conversationOf()): string[] {
  const key = card.dataset.gcCard;

  if (!key) return [];
  const msg = card.closest<HTMLElement>(".msg");
  const anchors: string[] = [];

  if (msg) {
    const deliveryId = msg.dataset.deliveryId?.trim();
    const msgId = msg.dataset.messageId?.trim() || msg.dataset.msgId?.trim();
    const seq = msg.dataset.seq?.trim();
    const firstHistorySeq = msg.dataset.historySeqs?.split(",").map((part) => part.trim()).find((part) => /^\d+$/.test(part) && Number(part) > 0);

    if (deliveryId) anchors.push(`d:${deliveryId}`);
    if (msgId) anchors.push(`m:${msgId}`);
    if (seq) anchors.push(`s:${seq}`);
    if (firstHistorySeq) anchors.push(`h:${firstHistorySeq}`);
  }
  let asked = "";

  for (let el = msg?.previousElementSibling; el; el = el.previousElementSibling) {
    if (el.matches(".msg.user")) { asked = el.textContent ?? ""; break; }
  }
  anchors.push(digest(asked));

  return [...new Set(anchors.map((anchor) => `${conversationId}:${key}:${anchor}`))];
}

function slotOf(card: HTMLElement): string | undefined {
  return slotKeysFor(card)[0];
}

const MAX_SAVED = 300;

const isStringRecord = (value: unknown): value is Record<string, string> =>
  typeof value === "object" && value !== null && !Array.isArray(value) && Object.values(value).every((t) => typeof t === "string");

export function isCardState(v: unknown): v is CardState {
  if (!v || typeof v !== "object") return false;
  const { vars, checks, fields, submitted, app, at } = v as Record<string, unknown>;

  return typeof at === "number"
    && (app === undefined || typeof app === "string")
    && (fields === undefined || isStringRecord(fields))
    && (submitted === undefined || isStringRecord(submitted))
    && (vars === undefined || (typeof vars === "object" && vars !== null && !Array.isArray(vars) && Object.values(vars).every((n) => typeof n === "number" && Number.isFinite(n))))
    && (checks === undefined || (Array.isArray(checks) && checks.every((n) => Number.isInteger(n))));
}

export async function readCardState(card: HTMLElement, conversationId = conversationOf()): Promise<CardState | undefined> {
  const keys = slotKeysFor(card, conversationId);

  if (!keys.length) return undefined;
  const storageKeys = keys.map((key) => STATE_PREFIX + key);
  const stored = await chrome.storage.local.get(storageKeys).catch(() => ({})) as Record<string, unknown>;

  for (const storageKey of storageKeys) {
    const raw = stored[storageKey];

    if (isCardState(raw)) return raw;
  }

  return undefined;
}

async function trimStates(): Promise<void> {
  const keys = (await chrome.storage.local.getKeys().catch(() => [])).filter((k) => k.startsWith(STATE_PREFIX));

  if (keys.length <= MAX_SAVED) return;
  const all = await chrome.storage.local.get(keys).catch(() => ({})) as Record<string, unknown>;
  const at = (k: string) => { const v = all[k]; return isCardState(v) ? v.at : 0; };

  await chrome.storage.local.remove(keys.sort((a, b) => at(a) - at(b)).slice(0, keys.length - MAX_SAVED)).catch(() => undefined);
}

function stateOf(card: HTMLElement): CardState {
  const vars: Record<string, number> = {};

  for (const el of card.querySelectorAll<HTMLInputElement>(".gc-num[data-gc-var]")) vars[el.dataset.gcVar!] = Number(el.value);
  const checks = [...card.querySelectorAll<HTMLInputElement>(".gc-check input[type=checkbox]")].flatMap((el, i) => (el.checked ? [i] : []));
  const fields = Object.fromEntries([...card.querySelectorAll<HTMLElement>(".gc-field")].map((f) => [f.dataset.gcField!, fieldValue(f)]));

  const submitted = submittedStates.get(card);

  return { vars, checks, fields, ...(submitted ? { submitted } : {}), app: appStates.get(card), at: Date.now() };
}

function fieldValue(field: HTMLElement): string {
  const chip = field.querySelector<HTMLElement>('.gc-chip[aria-checked="true"]');

  return chip ? chip.dataset.gcOption ?? "" : field.querySelector<HTMLInputElement>(".gc-text")?.value.trim() ?? "";
}

function setFieldValue(field: HTMLElement, value: string): void {
  for (const chip of field.querySelectorAll<HTMLElement>(".gc-chip")) chip.setAttribute("aria-checked", String(chip.dataset.gcOption === value));
  const text = field.querySelector<HTMLInputElement>(".gc-text");

  if (text) text.value = value;
}

export function answeredFrom(card: HTMLElement, submitted?: Record<string, string>): Map<string, string> | null {
  if (submitted) return new Map(Object.entries(submitted));
  const labels = [...card.querySelectorAll<HTMLElement>(".gc-field")].map((f) => f.dataset.gcLabel ?? "");

  for (let el = card.closest(".msg")?.nextElementSibling; el; el = el.nextElementSibling) {
    if (!el.matches(".msg.user")) continue;

    if (el.matches(".undelivered")) return null;
    const text = (el.querySelector(".user-msg-text") ?? el).textContent?.trim() ?? "";
    const pairs = new Map<string, string>();
    let field = "";
    for (const part of text.split("；")) {
      const at = part.indexOf("：");
      const label = at > 0 ? part.slice(0, at) : "";
      if (label && labels.includes(label)) {
        field = label;
        pairs.set(label, part.slice(at + 1));
      } else if (field) pairs.set(field, pairs.get(field) + "；" + part);
    }

    return [...pairs.keys()].some((k) => labels.includes(k)) ? pairs : null;
  }

  return null;
}

function answered(card: HTMLElement): Map<string, string> | null {
  return answeredFrom(card, submittedStates.get(card));
}

function refreshForm(card: HTMLElement): void {
  const reply = answered(card);
  const sent = !!reply;
  let missing = false;

  if (reply) {
    clearTimeout(typing.get(card));

    for (const field of card.querySelectorAll<HTMLElement>(".gc-field")) {
      const value = reply.get(field.dataset.gcLabel ?? "") ?? "";

      if (fieldValue(field) !== value) setFieldValue(field, value);
    }
  }

  for (const field of card.querySelectorAll<HTMLElement>(".gc-field")) {
    const empty = field.dataset.gcRequired !== undefined && !fieldValue(field);

    missing ||= empty;
    field.classList.toggle("gc-missing", empty && !sent);

    for (const control of field.querySelectorAll<HTMLInputElement | HTMLButtonElement>(".gc-text, .gc-chip")) if (control.disabled !== sent) control.disabled = sent;
  }

  for (const button of card.querySelectorAll<HTMLButtonElement>("[data-card-submit]")) {
    const text = sent ? "已发送" : button.dataset.cardSubmit ?? "";

    if (button.disabled !== (sent || missing)) button.disabled = sent || missing;

    if (button.textContent !== text) button.textContent = text;
  }
}

function formEntries(card: HTMLElement): Record<string, string> {
  return Object.fromEntries(
    [...card.querySelectorAll<HTMLElement>(".gc-field")].flatMap((f) => {
      const label = f.dataset.gcLabel;
      const value = fieldValue(f);

      return label && value ? [[label, value]] : [];
    }),
  );
}

function formMessage(card: HTMLElement): string {
  return Object.entries(formEntries(card)).map(([label, value]) => `${label}：${value}`).join("；");
}

const touched = new WeakSet<HTMLElement>();

function save(card: HTMLElement): void {
  const slot = slotOf(card);

  touched.add(card);

  if (slot) void chrome.storage.local.set({ [STATE_PREFIX + slot]: stateOf(card) }).then(trimStates).catch(() => undefined);
}

const typing = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

const pendingSaves = new Set<HTMLElement>();

function saveSoon(card: HTMLElement): void {
  touched.add(card);
  pendingSaves.add(card);
  clearTimeout(typing.get(card));
  typing.set(card, setTimeout(() => { pendingSaves.delete(card); save(card); }, 400));
}

addEventListener("pagehide", () => {
  for (const card of pendingSaves) { clearTimeout(typing.get(card)); save(card); }
  pendingSaves.clear();
});

function apply(card: HTMLElement, saved: CardState): void {
  for (const el of card.querySelectorAll<HTMLInputElement>("[data-gc-var]")) {
    const n = saved.vars?.[el.dataset.gcVar!];

    if (n !== undefined) el.value = String(clampTo(el, n));
  }
  [...card.querySelectorAll<HTMLInputElement>(".gc-check input[type=checkbox]")].forEach((el, i) => { el.checked = saved.checks?.includes(i) ?? false; });

  for (const field of card.querySelectorAll<HTMLElement>(".gc-field")) {
    const v = saved.fields?.[field.dataset.gcField!];

    if (v !== undefined) setFieldValue(field, v);
  }
  if (saved.submitted) submittedStates.set(card, { ...saved.submitted });
  recompute(card);
  refreshForm(card);
}

function decimals(n: number): number {
  const [mantissa = "", exp] = String(n).split("e-");

  return (mantissa.split(".")[1] ?? "").length + Number(exp ?? 0);
}

function clampTo(el: HTMLInputElement, n: number): number {
  const min = Number(el.min);
  const max = Number(el.max);
  const step = Number(el.step) || 1;
  const digits = Math.min(10, Math.max(decimals(step), decimals(min), decimals(max)));
  const snapped = Number((Math.round((n - min) / step) * step + min).toFixed(digits));

  return Math.min(max, Math.max(min, snapped));
}

function recompute(card: HTMLElement): void {
  const vars = new Map([...card.querySelectorAll<HTMLInputElement>(".gc-num[data-gc-var]")].map((el) => [el.dataset.gcVar!, Number(el.value)]));
  for (const el of card.querySelectorAll<HTMLElement>("[data-gc-id][data-gc-number]")) {
    const value = Number(el.dataset.gcNumber);
    if (Number.isFinite(value)) vars.set(el.dataset.gcId!, value);
  }
  const set = (el: Element, text: string) => { if (el.textContent !== text) el.textContent = text; };

  for (const el of card.querySelectorAll<HTMLElement>("[data-gc-expr]")) {
    const n = evaluate(el.dataset.gcExpr!, vars);

    set(el, n === undefined ? "—" : showValue(n, el.dataset.gcUnit || undefined));
    if (el.dataset.gcId) {
      if (n === undefined) vars.delete(el.dataset.gcId);
      else vars.set(el.dataset.gcId, n);
    }
  }

  for (const el of card.querySelectorAll<HTMLElement>("[data-gc-formula]")) set(el, showFormula(el.dataset.gcFormula!, vars));

  for (const group of card.querySelectorAll(".gc-stats")) group.classList.toggle("wide", wideStats([...group.querySelectorAll(".gc-stat .v")].map((v) => v.textContent ?? "")));
  const answer = card.parentElement;
  const refs = (id: string, text: string) => {
    const escaped = CSS.escape(id);
    const owner = answer?.querySelector(`[data-gc-id="${escaped}"], .gc-num[data-gc-var="${escaped}"]`)?.closest(".gen-card");

    if (owner !== card) return;

    for (const ref of answer?.querySelectorAll(`[data-gc-ref="${escaped}"]`) ?? []) set(ref, text);
  };

  for (const v of card.querySelectorAll<HTMLElement>("[data-gc-id]")) refs(v.dataset.gcId!, v.textContent ?? "");

  for (const el of card.querySelectorAll<HTMLInputElement>(".gc-num[data-gc-var]")) refs(el.dataset.gcVar!, showValue(Number(el.value), el.dataset.gcUnit || undefined));
}

function setVar(el: HTMLInputElement, n: number): void {
  const card = el.closest<HTMLElement>(".gen-card");
  const value = String(clampTo(el, n));

  for (const other of el.closest(".gc-input")?.querySelectorAll<HTMLInputElement>("[data-gc-var]") ?? []) if (other.value !== value) other.value = value;

  if (!card) return;
  recompute(card);
  save(card);
}

const restored = new WeakSet<HTMLElement>();

function restore(card: HTMLElement): void {
  if (!card.dataset.gcCard || restored.has(card)) return;
  restored.add(card);

  if (touched.has(card)) { save(card);

 return; }
  void readCardState(card).then((saved) => {
    if (saved && card.isConnected && !touched.has(card)) apply(card, saved);
  });
}

const rowTried = new WeakSet<HTMLElement>();

const rowSources = new WeakMap<HTMLElement, { source: PageElementSource; tabId: number }>();

const withoutHash = (url: string) => url.split("#")[0]!;

async function linkRow(row: HTMLElement): Promise<void> {
  const allowed = [...(row.closest(".msg")?.querySelectorAll<HTMLElement>(".answer-source[title]") ?? [])].map((b) => withoutHash(b.title));

  if (!allowed.length) return;
  rowTried.add(row);
  const tabId = Number(row.dataset.gcTab);
  const tab = Number.isInteger(tabId) ? await chrome.tabs.get(tabId).catch(() => null) : null;

  if (!tab?.url || !allowed.includes(withoutHash(tab.url))) return;
  const context = await captureCitationContext({ tabId, url: tab.url });

  if (!context) return;
  const find = row.dataset.gcFind ?? "";
  const rowText = (row.textContent ?? "").replace(find, " ");
  const rowContext = extractContextTokens(rowText);
  const result = await chrome.runtime.sendMessage({
    type: "PINPOINT_DOM_TARGET",
    action: "resolve",
    query: find,
    context: rowContext,
    strictContext: !isStrongNumber(find),
    ...context,
  }).catch(() => null);

  if (!result?.ok || !isPageElementSource(result.source) || !row.isConnected) return;
  rowSources.set(row, { source: result.source, tabId });
  row.classList.add("gc-linked");
  row.tabIndex = 0;
  row.setAttribute("role", "button");
  row.title = `到原页看：${result.source.title || tab.title || ""}`.trim();
}

async function revealRow(row: HTMLElement, event: Event): Promise<void> {
  const linked = rowSources.get(row);

  if (!linked) return;
  await revealKnownSource(row, linked.source, linked.tabId, event);
}

const appStates = new WeakMap<HTMLElement, string>();

const mountedApps = new Map<HTMLElement, () => void>();

const mountTickets = new WeakMap<HTMLElement, symbol>();

const APP_MIN_HEIGHT = 60;

const appMaxHeight = () => Math.min(720, Math.max(280, Math.round(window.innerHeight * 0.6)));

const freshApps = new WeakSet<HTMLElement>();

const freshNonces = new Set<string>();

let pendingFreshApp = false;

export function markFreshApp(target?: HTMLElement): void {
  if (target) {
    freshApps.add(target);

    return;
  }
  pendingFreshApp = true;
  queueMicrotask(() => { pendingFreshApp = false; });
}

function takeFreshAppAttr(): string {
  if (!pendingFreshApp) return "";
  pendingFreshApp = false;
  const nonce = crypto.randomUUID();
  if (freshNonces.size >= 64) {
    const oldest = freshNonces.values().next().value;
    if (oldest !== undefined) freshNonces.delete(oldest);
  }
  freshNonces.add(nonce);

  return ` data-app-fresh="${nonce}"`;
}

export function consumeFreshApp(box: HTMLElement): boolean {
  const nonce = box.dataset.appFresh;
  if (nonce !== undefined) delete box.dataset.appFresh;
  const nonceFresh = nonce !== undefined && freshNonces.delete(nonce);

  return freshApps.delete(box) || nonceFresh;
}

type PageSession = { tabId: number; url: string; documentId: string; box: HTMLElement; remount: () => void };

const pageSessions = new Set<PageSession>();

const activeTab = activeTargetTab;

async function appPage(): Promise<{ tabId: number; url: string; documentId: string } | null> {
  const tab = await activeTab();
  if (tab?.id == null || !tab.url) return null;
  if (!/^https?:/.test(tab.url)) return { tabId: tab.id, url: tab.url, documentId: "" };
  const [frame] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: "ISOLATED", func: () => location.href }).catch(() => []);
  return frame?.documentId && frame.result === tab.url ? { tabId: tab.id, url: tab.url, documentId: frame.documentId } : null;
}

function syncPageSessions(): void {
  void activeTab().then(tab => {
    for (const session of pageSessions) {
      if (!session.box.isConnected) { pageSessions.delete(session); continue; }

      if (tab?.id === session.tabId && tab.url === session.url) {
        if (session.box.dataset.pageStale) { delete session.box.dataset.pageStale; session.box.querySelector<HTMLElement>(":scope > .gc-app-bar")?.setAttribute("hidden", ""); }
        continue;
      }

      if (session.box.dataset.pageStale) continue;
      session.box.dataset.pageStale = "1";
      appBar(session.box, "这里还是上一个页面的内容，不是当前页面。", { label: "换成当前页面", run: session.remount });
    }
  }).catch(() => {});
}

chrome.tabs?.onActivated?.addListener(syncPageSessions);
chrome.tabs?.onUpdated?.addListener((_tabId, info) => { if (info.url) syncPageSessions(); });

function toolFoot(box: HTMLElement, html: string, title: string, site: string, surface?: SavedToolSurface): void {
  let foot = box.querySelector<HTMLElement>(":scope > .gc-app-foot");

  if (!foot) { foot = document.createElement("div"); foot.className = "gc-app-foot"; box.append(foot); }
  const holder = foot;
  const button = (label: string, primary: boolean, run: () => void) => {
    const el = document.createElement("button");
    el.type = "button";
    el.className = primary ? "gc-btn primary" : "gc-btn";
    el.textContent = label;
    el.addEventListener("click", run);

    return el;
  };
  const line = (text: string) => { const el = document.createElement("span"); el.textContent = text; return el; };
  const { pageSurface, canJump } = inferSavedToolCapabilities(html, surface);
  const canSeek = pageSurface === "captions" && canJump;
  const paint = () => {
    holder.dataset.mode = savedToolWith(html) ? "saved" : "idle";

    if (savedToolWith(html)) { holder.replaceChildren(line("已保存，输入 / 可以再次打开"), button("撤销", false, () => { void removeTool(html).then(paint); })); return; }
    holder.replaceChildren(line(""), button("保存", false, form));
  };
  const form = () => {
    holder.dataset.mode = "form";
    const name = document.createElement("input");
    name.value = title;
    name.maxLength = 80;
    name.setAttribute("aria-label", "工具名字");
    const row = (label: string, value: HTMLElement) => { const el = document.createElement("div"); el.className = "gc-app-save-row"; el.append(line(label), value); return el; };
    const actions = document.createElement("div");
    actions.className = "gc-app-save-actions";
    actions.append(button("取消", false, paint), button("保存", true, () => {
      void saveTool({ name: name.value.trim() || title, site, html, canSeek, pageSurface, canJump }).then(paint);
    }));
    holder.replaceChildren(row("名字", name), row("用在", line(`${new URL(site).hostname} 上的页面`)), row("能做", line(describeSavedToolCapabilities({ html, canSeek, pageSurface, canJump }, "form"))), actions);
    holder.scrollIntoView({ block: "nearest" });
    name.focus({ preventScroll: true });
  };
  paint();
}

const UI_MAX_HEIGHT = 4000;

let miniAppsOn: Promise<boolean> | undefined;

const readMiniAppsOn = () => (miniAppsOn ??= chrome.storage.local.get(MINI_APPS_KEY).then((r) => isMiniAppsOn(r[MINI_APPS_KEY]), () => false));

function releaseApps(): void {
  for (const [box, release] of mountedApps) {
    if (box.isConnected) continue;
    release();
    mountedApps.delete(box);
  }
}

function appBar(box: HTMLElement, text: string, action?: { label: string; run: () => void; cancel?: () => void }): void {
  const bar = box.querySelector<HTMLElement>(":scope > .gc-app-bar");

  if (!bar) return;
  const note = document.createElement("span");
  note.textContent = text;
  bar.replaceChildren(note);

  if (action) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "gc-btn";
    button.textContent = action.label;
    button.addEventListener("click", (event) => {
      if (!event.isTrusted || button.disabled) return;
      bar.querySelectorAll<HTMLButtonElement>("button").forEach(b => { b.disabled = true; });
      action.run();
    });
    bar.append(button);
    if (action.cancel) {
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.className = "gc-btn";
      cancel.textContent = "取消";
      cancel.addEventListener("click", event => { if (event.isTrusted && !button.disabled) { button.disabled = true; action.cancel?.(); } });
      bar.append(cancel);
    }
  }
  bar.hidden = false;
}

export async function mountApp(box: HTMLElement, say: (text: string) => boolean | void): Promise<void> {
  const ticket = Symbol("mount");
  const current = () => box.isConnected && mountTickets.get(box) === ticket;

  mountTickets.set(box, ticket);
  mountedApps.set(box, () => {});
  const opened = consumeFreshApp(box);
  const card = box.closest<HTMLElement>(".gen-card");
  const holder = box.querySelector<HTMLElement>(":scope > .gc-app-frame");
  const title = box.dataset.appTitle ?? "小程序";

  if (!card || !holder) return;

  const on = await readMiniAppsOn();
  const saved = await readCardState(card);

  if (!current()) return;

  if (!on) {
    if (!saved) save(card);
    const off = document.createElement("p");
    off.className = "gc-app-off";
    off.textContent = `这条回答里有一个界面「${title}」。在「设置 → 实验功能」打开「回答里的可操作界面」后显示。`;
    holder.replaceChildren(off);

    return;
  }
  const target = await appPage();
  const conversation = conversationOf();

  if (!current()) return;

  if (saved?.app) appStates.set(card, saved.app);
  const fresh = opened || !saved;

  if (!saved) save(card);
  const frame = document.createElement("iframe");
  frame.className = "gc-app-iframe";
  frame.title = title;
  frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("referrerpolicy", "no-referrer");
  frame.style.height = `${APP_MIN_HEIGHT * 2}px`;
  let ready = false;
  let failed = false;
  let heardAt = 0;
  let shownHeight = 0;
  let session: PageSession | undefined;
  let action: { phase: "idle" | "offered" | "running"; key?: string } = { phase: "idle" };
  // WHY: 界面是回答的一部分，跟着回答滚；框内再有滚动条，地图和按钮会被藏在第二层滚动后面。
  const maxHeight = () => box.dataset.appSurface === "ui" ? UI_MAX_HEIGHT : appMaxHeight();
  const reply = (id: number, ok: boolean, value: unknown) => frame.contentWindow?.postMessage(ok ? { miniAppReply: id, ok, value } : { miniAppReply: id, ok, error: value }, "*");
  const remount = () => {
    mountedApps.get(box)?.();
    mountedApps.delete(box);
    delete box.dataset.pageStale;
    box.querySelector<HTMLElement>(":scope > .gc-app-bar")?.setAttribute("hidden", "");
    markFreshApp(box);
    void mountApp(box, say);
  };
  const offerAction = (key: string, text: string, label: string, run: () => void | Promise<void>, cancel?: () => void): boolean => {
    // WHY: only a click inside the tool may bring back a request the user has already answered; otherwise a tool could keep asking on its own.
    const clickedInTool = navigator.userActivation?.isActive === true && document.activeElement === frame;
    if (!current() || action.phase !== "idle" || (action.key === key && !clickedInTool)) return false;
    action = { phase: "offered", key };
    const turn = currentUserTurn();
    const revision = actionRevision;
    appBar(box, text, {
      label,
      cancel: () => { action = { phase: "idle", key }; box.querySelector<HTMLElement>(":scope > .gc-app-bar")?.setAttribute("hidden", ""); cancel?.(); },
      run: () => {
        if (action.phase !== "offered" || action.key !== key) return;
        action = { phase: "running", key };
        void (async () => {
          const now = await appPage();
          if (!current() || actionRevision !== revision || currentUserTurn() !== turn || conversationOf() !== conversation || !target || !now || now.tabId !== target.tabId || now.url !== target.url || now.documentId !== target.documentId) throw new Error("页面或对话已经变化，操作未执行。请重新打开工具。");
          await run();
          if (current()) box.querySelector<HTMLElement>(":scope > .gc-app-bar")?.setAttribute("hidden", "");
        })().catch((error: unknown) => { cancel?.(); if (current()) appBar(box, plainError(error, "没能完成这一步，重试或重新打开工具。")); }).finally(() => { action = { phase: "idle", key }; });
      },
    });
    return true;
  };
  let sections: ToolPageSection[] = [];
  const askPage = async (id: number, op: unknown, value: unknown, userClicked: boolean) => {
    const tab = await appPage();

    if (!tab || !target || tab.tabId !== target.tabId || tab.url !== target.url || tab.documentId !== target.documentId) { reply(id, false, "页面已经变化，请重新打开工具"); return; }

    if (op === "captions" || op === "read") {
      // WHY: 重开侧栏时历史回答里的工具会重新加载，它们不能自己去读用户此刻打开的页面（读字幕会带登录态请求网站）。
      if (!fresh && !userClicked) { appBar(box, op === "read" ? "这个工具要读当前页面。" : "这个工具要读当前页面的字幕。", { label: "读取", run: remount }); reply(id, false, "等你点「读取」"); return; }
      const result = await chrome.runtime.sendMessage({ type: TOOL_PAGE_MESSAGE, action: op, ...tab }) as { ok: boolean; value?: ToolCaptionsReply | ToolPageContent; error?: string } | undefined;

      if (!result?.ok) { reply(id, false, result?.error ?? "没有读到页面"); return; }
      session = { ...tab, box, remount };
      pageSessions.add(session);
      const site = siteOf(tab.url);
      const note = box.querySelector<HTMLElement>(".gc-app-note");

      if (note) note.textContent = "只读这一页 · 不联网";

      if (op === "read") sections = (result.value as ToolPageContent | undefined)?.sections ?? [];

      if (site && (op === "read" || (result.value as ToolCaptionsReply | undefined)?.status === "ok")) toolFoot(box, decodeURIComponent(box.dataset.app ?? ""), title, site, op === "read" ? "page" : "captions");
      else box.querySelector(":scope > .gc-app-foot")?.remove();
      reply(id, true, result.value);

      return;
    }

    if ((op !== "seek" && op !== "jump") || typeof value !== "number") { reply(id, false, "不支持这个操作"); return; }

    // WHY: 程序在沙箱里，它发来的消息说明不了用户点过；只有宿主这边的激活状态才可信，用户没点时不动页面。
    if (!userClicked) { reply(id, false, "只有用户点击时才能操作页面"); return; }

    if (!session || session.tabId !== tab.tabId || session.documentId !== tab.documentId || session.url !== tab.url) { reply(id, false, "页面已经换了"); return; }
    const request = op === "seek" ? { action: "seek", seconds: value } : { action: "jump", section: value };
    const result = await chrome.runtime.sendMessage({ type: TOOL_PAGE_MESSAGE, ...request, ...tab }) as { ok: boolean; value?: unknown; error?: string } | undefined;

    reply(id, result?.ok === true, result?.ok ? result.value : result?.error ?? "页面没有响应");
  };
  const onMessage = (event: MessageEvent<unknown>) => {
    if (event.source !== frame.contentWindow) return;
    heardAt = performance.now();
    const data = event.data;

    if (!data || typeof data !== "object" || !("miniApp" in data)) return;
    const kind = data.miniApp;

    if (kind === "ready" && !ready) {
      ready = true;
      frame.contentWindow?.postMessage({ html: decodeURIComponent(box.dataset.app ?? ""), state: appStates.get(card) ?? null, maxHeight: maxHeight(), streaming: box.hasAttribute("data-app-live") }, "*");
    } else if (kind === "height" && "h" in data && typeof data.h === "number") {
      // WHY: 只增不减。搜索把列表变短时框如果跟着缩，清空搜索后下面的「保存」会被挤出可见区。
      shownHeight = Math.max(shownHeight, Math.min(maxHeight(), Math.max(APP_MIN_HEIGHT, data.h)));
      frame.style.height = `${shownHeight}px`;
    } else if (kind === "save" && "state" in data && typeof data.state === "string" && data.state.length <= 50_000) {
      appStates.set(card, data.state);
      save(card);
    } else if (kind === "draft" && "text" in data && typeof data.text === "string" && data.text.trim()) {
      if (action.phase !== "idle") return;
      const text = data.text.replace(/\s+/g, " ").trim().slice(0, 500);

      appBar(box, `小程序想放进输入框：「${text}」`, { label: "放进输入框", run: () => fillInput(text) });
    } else if (kind === "send" && "text" in data && typeof data.text === "string" && data.text.trim()) {
      // WHY: 程序在沙箱里，只有宿主的激活状态能证明用户真的点了；加载、定时、输入时都不许替用户发消息。
      const text = data.text.trim().slice(0, 3000);
      offerAction(`send:${text}`, `发送给助手：${text}`, "发送", () => { if (say(text) === false) throw new Error("这条消息没有发出，请稍后再试。"); });
    } else if (kind === "open" && "url" in data && typeof data.url === "string") {
      let url: URL;
      try { url = new URL(data.url); } catch { return; }
      if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return;
      const href = url.href;
      offerAction(`open:${href}`, `打开网页：${href}`, "打开", async () => { await chrome.tabs.create({ url: href }); });
    } else if (kind === "net" && "id" in data && typeof data.id === "number" && box.dataset.appSurface === "ui") {
      const id = data.id;

      void answerUiNet("op" in data ? data.op : undefined, "arg" in data ? data.arg : undefined).then((value) => reply(id, true, value), (error: unknown) => reply(id, false, error instanceof Error ? error.message : String(error)));
    } else if (kind === "page" && "id" in data && typeof data.id === "number") {
      const id = data.id;
      const op = "op" in data ? data.op : undefined;
      const value = "seconds" in data ? data.seconds : undefined;

      if (op === "seek" && typeof value === "number" && Number.isFinite(value) && value >= 0) {
        if (!offerAction(`seek:${value}`, `跳到视频 ${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, "0")}`, "跳转", () => askPage(id, op, value, true), () => reply(id, false, "用户取消了跳转"))) reply(id, false, "这个跳转没有获得用户授权");
      } else if (op === "jump" && typeof value === "number" && Number.isInteger(value) && value >= 0) {
        const name = sections.find(section => section.index === value)?.text;

        if (!offerAction(`jump:${value}`, name ? `跳到「${name}」` : "跳到页面这一节", "跳转", () => askPage(id, op, value, true), () => reply(id, false, "用户取消了跳转"))) reply(id, false, "这个跳转没有获得用户授权");
      } else void askPage(id, op, value, false).catch((error: unknown) => reply(id, false, error instanceof Error ? error.message : String(error)));
    } else if (kind === "error" && "message" in data && typeof data.message === "string" && !failed) {
      failed = true;
      const message = data.message.slice(0, 300);

      const noun = box.dataset.appSurface === "ui" ? "界面" : "小程序";

      appBar(box, `${noun}出错了`, { label: "让助手修好", run: () => { say(`${noun}「${title}」出错了：${message}。请修好它。`); } }); // WHY: copy-ok 紧邻「让助手修好」按钮给出下一步，且验收用例校验该标题。
    }
  };

  const growing = new MutationObserver(() => {
    if (ready) frame.contentWindow?.postMessage({ html: decodeURIComponent(box.dataset.app ?? ""), streaming: box.hasAttribute("data-app-live") }, "*");
    if (!box.hasAttribute("data-app-live")) growing.disconnect();
  });

  if (box.hasAttribute("data-app-live")) growing.observe(box, { attributes: true, attributeFilter: ["data-app", "data-app-live"] });
  window.addEventListener("message", onMessage);
  mountedApps.set(box, () => {
    growing.disconnect();
    window.removeEventListener("message", onMessage);

    if (session) pageSessions.delete(session);
  });
  frame.addEventListener("load", () => {
    if (!ready) return;
    const at = performance.now();

    setTimeout(() => {
      if (heardAt >= at - 200 || !frame.isConnected) return;
      frame.remove();
      appBar(box, "小程序想跳到外面的网页，已拦下。");
    }, 800);
  });
  frame.src = chrome.runtime.getURL(box.dataset.appSurface === "ui" ? "answer-ui.html" : "mini-app.html");
  holder.replaceChildren(frame);
}

const CARD_WATCH_SELECTOR = ".gen-card, .gc-diagram, .gc-app, [data-gc-ref], .answer-source, .msg.user, .delivery-tag";
const CARD_INTERNAL_SELECTOR = ".gc-diagram-canvas, .gc-app-frame, .gc-app-bar, .gc-app-foot, .gc-evidence, .gc-chart";

function isLeafChunkFade(node: Element): boolean {
  return node.classList.contains("chunk-fade") && !node.firstElementChild;
}

export function bindAnswerCards(root: HTMLElement, say: (text: string) => boolean | void, conversation: () => string = () => "default"): void {
  conversationOf = conversation;
  const knownFormCards = new Set<HTMLElement>();
  const dirtyDiagrams = new Set<HTMLElement>();
  const dirtyCards = new Set<HTMLElement>();
  const dirtyApps = new Set<HTMLElement>();
  const dirtyRows = new Set<HTMLElement>();
  const dirtyRecompute = new Set<HTMLElement>();
  const dirtyForms = new Set<HTMLElement>();
  let needRelease = false;
  let needRefreshForms = false;
  let flushQueued = false;

  const drawAll = () => {
    releaseDiagrams();

    for (const el of root.querySelectorAll<HTMLElement>(".gc-diagram:not(.gc-ph):not([data-drawn])")) void drawDiagram(el);

    for (const card of root.querySelectorAll<HTMLElement>(".gen-card[data-gc-card]")) restore(card);

    releaseApps();

    for (const box of root.querySelectorAll<HTMLElement>(".gc-app[data-app]")) if (!mountedApps.has(box)) void mountApp(box, say);

    for (const row of root.querySelectorAll<HTMLElement>(".gen-card[data-gc-card] [data-gc-tab]")) if (!rowTried.has(row)) void linkRow(row);

    for (const card of root.querySelectorAll<HTMLElement>(".gen-card:has(.gc-num)")) recompute(card);

    for (const card of root.querySelectorAll<HTMLElement>(".gen-card:has(.gc-field)")) {
      knownFormCards.add(card);
      refreshForm(card);
    }
  };

  const collectCard = (card: HTMLElement) => {
    if (card.dataset.gcCard) {
      dirtyCards.add(card);
      for (const row of card.querySelectorAll<HTMLElement>("[data-gc-tab]")) if (!rowTried.has(row)) dirtyRows.add(row);
    }
    if (card.querySelector(".gc-num")) dirtyRecompute.add(card);
    if (card.querySelector(".gc-field")) {
      knownFormCards.add(card);
      dirtyForms.add(card);
    }
  };

  const collectMessageRefs = (el: Element) => {
    const msg = el.closest(".msg");
    if (!msg) return;
    for (const card of msg.querySelectorAll<HTMLElement>(".gen-card:has(.gc-num)")) dirtyRecompute.add(card);
  };

  const collectMessageSources = (el: Element) => {
    const msg = el.closest(".msg");
    if (!msg) return;
    for (const row of msg.querySelectorAll<HTMLElement>(".gen-card[data-gc-card] [data-gc-tab]")) if (!rowTried.has(row)) dirtyRows.add(row);
  };

  const collectSubtree = (el: HTMLElement) => {
    if (el.classList.contains("gen-card")) collectCard(el);
    if (el.classList.contains("gc-diagram") && !el.classList.contains("gc-ph") && !el.hasAttribute("data-drawn")) dirtyDiagrams.add(el);
    if (el.classList.contains("gc-app") && el.hasAttribute("data-app") && !mountedApps.has(el)) dirtyApps.add(el);
    if (el.hasAttribute("data-gc-tab") && !rowTried.has(el) && el.closest(".gen-card[data-gc-card]")) dirtyRows.add(el);
    if (el.hasAttribute("data-gc-ref")) collectMessageRefs(el);
    if (el.classList.contains("answer-source") || el.classList.contains("answer-sources")) collectMessageSources(el);
    if ((el.classList.contains("user") && el.classList.contains("msg")) || el.classList.contains("delivery-tag")) needRefreshForms = true;

    if (!el.firstElementChild || !el.querySelector(CARD_WATCH_SELECTOR)) return;

    for (const diagram of el.querySelectorAll<HTMLElement>(".gc-diagram:not(.gc-ph):not([data-drawn])")) dirtyDiagrams.add(diagram);
    for (const card of el.querySelectorAll<HTMLElement>(".gen-card")) collectCard(card);
    for (const box of el.querySelectorAll<HTMLElement>(".gc-app[data-app]")) if (!mountedApps.has(box)) dirtyApps.add(box);
    if (el.querySelector("[data-gc-ref]")) collectMessageRefs(el);
    if (el.querySelector(".answer-source")) collectMessageSources(el);
    if (el.querySelector(".msg.user, .delivery-tag")) needRefreshForms = true;
  };

  const hasDirtyWork = () =>
    needRelease || needRefreshForms || dirtyDiagrams.size > 0 || dirtyCards.size > 0 || dirtyApps.size > 0 || dirtyRows.size > 0 || dirtyRecompute.size > 0 || dirtyForms.size > 0;

  const flush = () => {
    flushQueued = false;
    if (needRelease) {
      needRelease = false;
      if (mounted.size > 0) releaseDiagrams();
      if (mountedApps.size > 0) releaseApps();
      for (const card of knownFormCards) if (!card.isConnected) knownFormCards.delete(card);
    }
    if (dirtyDiagrams.size > 0) {
      for (const el of dirtyDiagrams) if (el.isConnected && !el.classList.contains("gc-ph") && !el.hasAttribute("data-drawn")) void drawDiagram(el);
      dirtyDiagrams.clear();
    }
    if (dirtyCards.size > 0) {
      for (const card of dirtyCards) if (card.isConnected && card.dataset.gcCard) restore(card);
      dirtyCards.clear();
    }
    if (dirtyApps.size > 0) {
      for (const box of dirtyApps) if (box.isConnected && box.hasAttribute("data-app") && !mountedApps.has(box)) void mountApp(box, say);
      dirtyApps.clear();
    }
    if (dirtyRows.size > 0) {
      for (const row of dirtyRows) if (row.isConnected && !rowTried.has(row)) void linkRow(row);
      dirtyRows.clear();
    }
    if (dirtyRecompute.size > 0) {
      for (const card of dirtyRecompute) if (card.isConnected) recompute(card);
      dirtyRecompute.clear();
    }
    if (needRefreshForms) {
      needRefreshForms = false;
      for (const card of knownFormCards) {
        if (!card.isConnected) { knownFormCards.delete(card); continue; }
        dirtyForms.add(card);
      }
    }
    if (dirtyForms.size > 0) {
      for (const card of dirtyForms) if (card.isConnected) refreshForm(card);
      dirtyForms.clear();
    }
  };

  const inspectRecord = (rec: MutationRecord) => {
    if (rec.type === "attributes") {
      if (!(rec.target instanceof HTMLElement)) return;
      if (rec.attributeName === "data-gc-card" && rec.target.classList.contains("gen-card")) collectCard(rec.target);
      else if (rec.attributeName === "data-app" && rec.target.classList.contains("gc-app") && !mountedApps.has(rec.target)) dirtyApps.add(rec.target);
      return;
    }

    let addedElem = false;
    for (const node of rec.addedNodes) {
      if (!(node instanceof HTMLElement) || isLeafChunkFade(node)) continue;
      addedElem = true;
      collectSubtree(node);
    }

    let removedElem = false;
    if (rec.removedNodes.length > 0) {
      const trackRelease = mounted.size > 0 || mountedApps.size > 0 || knownFormCards.size > 0;
      for (const node of rec.removedNodes) {
        if (!(node instanceof Element) || isLeafChunkFade(node)) continue;
        removedElem = true;
        if (trackRelease) needRelease = true;
        if (knownFormCards.size > 0 && (node.classList.contains("delivery-tag") || (node.classList.contains("user") && node.classList.contains("msg")) || (node.firstElementChild !== null && node.querySelector(".msg.user") !== null))) {
          needRefreshForms = true;
        }
      }
    }

    if ((addedElem || removedElem) && rec.target instanceof HTMLElement) {
      if (knownFormCards.size > 0 && rec.target.classList.contains("user") && rec.target.classList.contains("msg")) needRefreshForms = true;
      if (!rec.target.closest(CARD_INTERNAL_SELECTOR)) {
        const enclosingCard = rec.target.closest<HTMLElement>(".gen-card");
        if (enclosingCard) collectCard(enclosingCard);
      }
    }
  };

  // WHY: 流式正文会高频增删纯文本与 .chunk-fade 节点；只收集实际涉及卡片/图表/小程序/表单与来源的受影响节点并合并到微任务执行，避免每次全表重算全部历史卡片。
  new MutationObserver((records) => {
    for (const rec of records) inspectRecord(rec);
    if (!flushQueued && hasDirtyWork()) {
      flushQueued = true;
      queueMicrotask(flush);
    }
  }).observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-gc-card", "data-app"] });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    for (const card of root.querySelectorAll<HTMLElement>(".gen-card[data-gc-card]:has(.gc-num)")) {
      const slot = slotOf(card);
      const saved = slot ? changes[STATE_PREFIX + slot]?.newValue : undefined;
      if (isCardState(saved) && !pendingSaves.has(card)) apply(card, saved);
    }
    if (!(MINI_APPS_KEY in changes)) return;
    miniAppsOn = Promise.resolve(isMiniAppsOn(changes[MINI_APPS_KEY]!.newValue));

    for (const [box, release] of mountedApps) {
      release();
      mountedApps.delete(box);
      mountTickets.delete(box);
      box.querySelector(":scope > .gc-app-frame")?.replaceChildren();
      box.querySelector<HTMLElement>(":scope > .gc-app-bar")?.setAttribute("hidden", "");
    }
    drawAll();
  });
  drawAll();
  root.addEventListener("keydown", (event) => {
    const node = (event.target as Element).closest<SVGElement>(".gc-diagram [data-cited]");

    const row = (event.target as Element).closest<HTMLElement>(".gen-card .gc-linked");

    if (row && event.target === row && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); void revealRow(row, event);

 return; }

    if (!node || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    openCite(node, event);
  });
  root.addEventListener("input", (event) => {
    const el = event.target;

    if (!(el instanceof HTMLInputElement) || !el.closest(".gen-card")) return;

    if (el.classList.contains("gc-text")) {
      const card = el.closest<HTMLElement>(".gen-card")!;

      refreshForm(card);
      saveSoon(card);

      return;
    }

    if (el.dataset.gcVar !== undefined && el.value.trim() !== "" && Number.isFinite(Number(el.value))) {
      if (el.type === "range") setVar(el, Number(el.value));
      else {
        for (const other of el.closest(".gc-input")?.querySelectorAll<HTMLInputElement>(".gc-range") ?? []) other.value = el.value;
        const card = el.closest<HTMLElement>(".gen-card")!;
        recompute(card);
        save(card);
      }
    }
  });
  root.addEventListener("change", (event) => {
    const el = event.target;

    if (!(el instanceof HTMLInputElement)) return;
    const card = el.closest<HTMLElement>(".gen-card");

    if (!card) return;

    if (el.dataset.gcVar !== undefined) setVar(el, Number.isFinite(Number(el.value)) && el.value.trim() !== "" ? Number(el.value) : Number(el.defaultValue));
    else if ((el.type === "checkbox" && el.closest(".gc-check")) || el.classList.contains("gc-text")) save(card);
  });
  bindProseCites(root);
  root.addEventListener("click", async (event) => {
    const node = (event.target as Element).closest<SVGElement>(".gc-diagram [data-cited]");

    if (node) { openCite(node, event);

 return; }
    const original = (event.target as Element).closest<HTMLAnchorElement>(".gc-source-link");
    const selected = original?.closest(".gc-diagram")?.querySelector<SVGElement>("[data-cited].gc-sel");

    if (selected && !event.metaKey && !event.ctrlKey && !event.shiftKey) { event.preventDefault(); openCite(selected, event);

 return; }
    const face = (event.target as Element).closest<HTMLButtonElement>(".gen-card .gc-face, .gen-card .gc-audit-btn");
    const card = face?.closest<HTMLElement>(".gen-card");

    if (face && card) { showFace(card, face.dataset.face ?? "answer");

 return; }
    const step = (event.target as Element).closest<HTMLButtonElement>(".gen-card .gc-bump");
    const num = step?.closest(".gc-input")?.querySelector<HTMLInputElement>(".gc-num");

    if (step && num) { setVar(num, Number(num.value) + Number(step.dataset.gcBump) * (Number(num.step) || 1));

 return; }
    const chip = (event.target as Element).closest<HTMLButtonElement>(".gen-card .gc-chip");
    const form = chip?.closest<HTMLElement>(".gen-card");

    if (chip && form && !chip.disabled) {
      setFieldValue(chip.closest<HTMLElement>(".gc-field")!, chip.dataset.gcOption ?? "");
      refreshForm(form);
      save(form);

      return;
    }
    const button = (event.target as Element).closest<HTMLButtonElement>(".gen-card .gc-btn");
    const row = (event.target as Element).closest<HTMLElement>(".gen-card .gc-linked");

    if (!button && row && !(event.target as Element).closest(".num-cite")) { void revealRow(row, event);

 return; }

    if (!button || button.closest(".gc-app")) return;
    const label = button.textContent?.trim() ?? "";

    if (button.dataset.cardSubmit !== undefined) {
      const form = button.closest<HTMLElement>(".gen-card");
      const entries = form ? formEntries(form) : {};
      const text = form ? formMessage(form) : "";

      if (!form || !text || button.disabled) return;
      if (say(text) === false) { save(form); return; }
      submittedStates.set(form, entries);
      save(form);
      refreshForm(form);

      return;
    }

    if (button.dataset.cardSay !== undefined) {
      if (button.dataset.cardSay === label && label) say(label);

      return;
    }
    const tabId = Number(button.dataset.cardTab);
    const tab = Number.isInteger(tabId) ? await chrome.tabs.get(tabId).catch(() => null) : null;

    if (!tab?.id) { button.disabled = true; noteFailure(button, "那一页已经关掉了");

 return; }
    await chrome.tabs.update(tab.id, { active: true }).catch(() => undefined);
    const targetWindow = await targetWindowId();

    if (tab.windowId !== targetWindow || isPopout) await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined);
  });
}

function proseCiteOf(el: Element | null) {
  const cite = el?.closest<HTMLElement>(".prose-cite[data-cite-url][data-cite-anchor]");
  if (!cite) return null;
  const { citeUrl: url, citeAnchor: anchor, citeBefore: before = "", citeNear: near = "" } = cite.dataset;
  return url && anchor ? { el: cite, url, anchor, before, near } : null;
}

function bindProseCites(root: HTMLElement): void {
  root.addEventListener("mouseover", (event) => {
    const hit = proseCiteOf(event.target as Element);
    if (hit) peekCitedSource(hit);
  });
  root.addEventListener("mouseout", (event) => {
    if (proseCiteOf(event.target as Element) && !proseCiteOf(event.relatedTarget as Element | null)) peekCitedSource(null);
  });
  root.addEventListener("focusin", (event) => {
    const hit = proseCiteOf(event.target as Element);
    if (hit) peekCitedSource(hit);
  });
  root.addEventListener("focusout", (event) => {
    if (proseCiteOf(event.target as Element)) peekCitedSource(null);
  });
  root.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const hit = proseCiteOf(event.target as Element);
    if (!hit) return;
    event.preventDefault();
    peekCitedSource(null);
    void openCitedSource(hit.el, hit, event);
  });
  root.addEventListener("click", (event) => {
    const hit = proseCiteOf(event.target as Element);
    if (!hit) return;
    peekCitedSource(null);
    void openCitedSource(hit.el, hit, event);
  });
}
