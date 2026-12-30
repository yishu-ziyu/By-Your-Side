import { resolveDiagramCite, type AnswerSourceMap } from "../../../shared/answer-source.js";
import { isEmptySketch, SKETCH_INCOMPLETE, sketchFacts, sketchGroupNotes, sketchSample, type Sketch, type SketchCite, type SketchGroup, type SketchKind } from "../../../shared/answer-sketch.js";
import { escapeHtml as esc } from "../shared/display.js";

const slot = (name: string, text: string | undefined) => (text ? `<span class="gc-sketch-${name}">${esc(text)}</span>` : "");

const trigger = (sketch: Sketch) => slot("trigger", sketch.text.trigger);

const VIEWS: Record<SketchKind, (sketch: Sketch) => string> = {
  tooltip: (sketch) => `<span class="gc-sketch-float is-tip">${slot("body", sketch.text.body)}</span>${trigger(sketch)}`,
  popover: (sketch) => `<span class="gc-sketch-float${sketch.dismiss ? " has-close" : ""}">${slot("heading", sketch.text.heading)}${slot("body", sketch.text.body)}${slot("link", sketch.text.link)}</span>${trigger(sketch)}`,
};

function citeHtml(cite: SketchCite, name: string, open: boolean, sources?: AnswerSourceMap): string {
  const found = resolveDiagramCite(cite, sources);

  // WHY: 边写边显示时原文可能晚一步才到，先不下「未能核对」的结论；回答停下时再露出来。
  if (!found) return `<span${open ? " data-gc-late hidden" : ""}>来源未能核对</span>`;
  if (!found.url || !found.anchor) return `<span>“${esc(found.text)}”${found.from ? `（${esc(found.from)}）` : ""}</span>`;

  return `<span class="prose-cite" role="button" tabindex="0" data-cite-url="${esc(found.url)}" data-cite-anchor="${esc(found.anchor)}" data-cite-before="${esc(found.before ?? "")}" data-cite-near="${esc(found.near ?? "")}" title="${esc(found.text)}" aria-label="${esc(`查看原文：${name}，${found.text}`)}">查看原文</span>`;
}

export function sketchHtml(sketch: Sketch, open: boolean, sources?: AnswerSourceMap): string {
  if (isEmptySketch(sketch)) return "";
  const sample = sketchSample(sketch);
  const facts = sketchFacts(sketch);

  if (!sketch.kind && sample) facts.push({ label: "示例", text: sample });
  const origin = sketch.cites ? `<span class="gc-sketch-origin">${sketch.cites.map((cite) => citeHtml(cite, sketch.text.name ?? "", open, sources)).join(" ") || "没有附原文"}</span>` : "";
  const mark = sketch.kind ? '<span class="gc-sketch-mark">举例示意，不能点</span>' : sketch.incomplete ? `<span class="gc-sketch-mark is-incomplete">${SKETCH_INCOMPLETE}</span>` : "";
  const drawing = sketch.kind ? `<div class="gc-sketch-stage" data-sample="${esc(sample)}" role="img" aria-label="${esc(`${sketch.text.name ?? ""}示意图：${sample}`)}">${VIEWS[sketch.kind](sketch)}</div>` : "";
  const rows = facts.map(({ label, text }) => `<dt>${label}</dt><dd>${esc(text)}</dd>`).join("");

  return `<div class="gc-sketch-head">${slot("name", sketch.text.name)}${mark}${origin}</div>${drawing}${rows ? `<dl class="gc-sketch-facts">${rows}</dl>` : ""}`;
}

// WHY: 「复制」取的是画面上的文字；图和「查看原文」离开侧栏就没有意义，换成完整的示例、原句和网址。
export function sketchesToText(root: HTMLElement): void {
  const line = (text: string) => {
    const div = document.createElement("div");
    div.textContent = text;

    return div;
  };

  for (const sketch of root.querySelectorAll<HTMLElement>(".gc-sketch")) {
    const stage = sketch.querySelector<HTMLElement>(":scope > .gc-sketch-stage");
    const mark = sketch.querySelector(".gc-sketch-mark");
    const origin = sketch.querySelector(".gc-sketch-origin");

    if (mark?.classList.contains("is-incomplete")) mark.textContent = `（${SKETCH_INCOMPLETE}）`;
    else mark?.remove();
    for (const facts of sketch.querySelectorAll(":scope > .gc-sketch-facts")) facts.replaceWith(...[...facts.querySelectorAll("dt")].map((dt) => line(`${dt.textContent}：${dt.nextElementSibling?.textContent ?? ""}`)));
    if (stage?.dataset.sample) sketch.append(line(`示例：${stage.dataset.sample}`));
    stage?.remove();
    for (const cite of origin?.children ?? []) {
      const { citeUrl } = cite instanceof HTMLElement ? cite.dataset : {};
      sketch.append(line(citeUrl ? `来源：“${cite.getAttribute("title") ?? ""}” ${citeUrl}` : cite.textContent ?? ""));
    }
    if (origin && !origin.children.length) sketch.append(line(origin.textContent ?? ""));
    origin?.remove();
  }
}

export function sketchNotesHtml(group: SketchGroup, key: string): string {
  const { cut, stray } = sketchGroupNotes(group);

  return `${stray ? `<div class="gc-sketch-note" data-gc-key="${key}.stray">${stray}</div>` : ""}${cut ? `<div class="gc-sketch-note" data-gc-key="${key}.cut" data-gc-late hidden>${cut}</div>` : ""}`;
}
