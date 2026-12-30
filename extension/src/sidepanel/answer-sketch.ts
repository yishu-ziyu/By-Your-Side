import { resolveDiagramCite, type AnswerSourceMap } from "../../../shared/answer-source.js";
import { sketchFacts, sketchSample, type Sketch, type SketchCite, type SketchKind } from "../../../shared/answer-sketch.js";
import { escapeHtml as esc } from "../shared/display.js";

const slot = (name: string, text: string | undefined) => (text ? `<span class="gc-sketch-${name}">${esc(text)}</span>` : "");

const trigger = (sketch: Sketch) => slot("trigger", sketch.text.trigger);

const VIEWS: Record<SketchKind, (sketch: Sketch) => string> = {
  tooltip: (sketch) => `<span class="gc-sketch-float is-tip">${slot("body", sketch.text.body)}</span>${trigger(sketch)}`,
  popover: (sketch) => `<span class="gc-sketch-float${sketch.dismiss ? " has-close" : ""}">${slot("heading", sketch.text.heading)}${slot("body", sketch.text.body)}${slot("link", sketch.text.link)}</span>${trigger(sketch)}`,
};

function citeHtml(cite: SketchCite, name: string, sources?: AnswerSourceMap): string {
  const found = resolveDiagramCite(cite, sources);

  if (!found) return "来源未能核对";
  if (!found.url || !found.anchor) return `“${esc(found.text)}”${found.from ? `（${esc(found.from)}）` : ""}`;

  return `<span class="prose-cite" role="button" tabindex="0" data-cite-url="${esc(found.url)}" data-cite-anchor="${esc(found.anchor)}" data-cite-before="${esc(found.before ?? "")}" data-cite-near="${esc(found.near ?? "")}" title="${esc(found.text)}" aria-label="${esc(`查看原文：${name}，${found.text}`)}">查看原文</span>`;
}

export function sketchHtml(sketch: Sketch, sources?: AnswerSourceMap): string {
  const sample = sketchSample(sketch);
  const facts = sketchFacts(sketch).map(({ label, text }) => ({ label, html: esc(text) }));

  if (!sketch.kind && sample) facts.push({ label: "示例", html: esc(sample) });
  const origin = sketch.cites ? `<span class="gc-sketch-origin">${sketch.cites.map((cite) => citeHtml(cite, sketch.text.name ?? "", sources)).join("、") || "没有附原文"}</span>` : "";
  const drawing = sketch.kind ? `<div class="gc-sketch-stage" role="img" aria-label="${esc(`${sketch.text.name ?? ""}示意图：${sample}`)}">${VIEWS[sketch.kind](sketch)}</div>` : "";

  return `<div class="gc-sketch"${sketch.kind ? ` data-sketch="${sketch.kind}"` : ""}><div class="gc-sketch-head">${slot("name", sketch.text.name)}${origin}</div>${drawing}<dl class="gc-sketch-facts">${facts.map(({ label, html }) => `<dt>${label}</dt><dd>${html}</dd>`).join("")}</dl></div>`;
}

export const SKETCH_HINT = '<div class="gc-sketch-hint">示意图，图中文字是举例，按钮和链接不能点</div>';
