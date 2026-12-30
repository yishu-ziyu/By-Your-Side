import { capturedCite, capturedExcerpt, type AnswerSourceMap } from "./answer-source.js";

type Slot = "trigger" | "heading" | "body" | "link";

type SketchSpec = { needs: readonly Slot[]; may: readonly Slot[]; dismiss: boolean };

export const SKETCH_KINDS = {
  tooltip: { needs: ["trigger", "body"], may: [], dismiss: false },
  popover: { needs: ["trigger", "body"], may: ["heading", "link"], dismiss: true },
} as const satisfies Record<string, SketchSpec>;

export type SketchKind = keyof typeof SKETCH_KINDS;

const LIMITS = { name: 24, opens: 40, closes: 60, note: 100, trigger: 16, heading: 30, body: 80, link: 20 } as const;

type Field = keyof typeof LIMITS;

const FIELDS = Object.keys(LIMITS) as Field[];

const SLOTS: readonly Slot[] = ["trigger", "heading", "body", "link"];

export const MAX_SKETCHES = 4;

export type SketchCite = { node: string; source: string; anchor: string };

export type Sketch = { id: string; kind?: SketchKind; text: Partial<Record<Field, string>>; dismiss: boolean; cites?: SketchCite[] };

const TAG = /<sketch\b((?:"[^"]*"|'[^']*'|[^"'<>])*)>(?:([^<]*)<\/sketch>)?/g;

const CITE = /<cite\b((?:"[^"]*"|'[^']*'|[^"'<>])*)>(?:[^<]*<\/cite>)?/g;

const LEFTOVER = /<sketch\b[^<]*/g;

// SAFETY: 去掉控制字符和文字方向控制符，免得示意里的字看起来和实际内容不一样。
const clean = (text: string) => text.replace(/[\p{Cc}\p{Bidi_Control}]/gu, " ").replace(/\s+/g, " ").trim();

function attributes(source: string): Map<string, string> {
  const out = new Map<string, string>();

  for (const m of source.matchAll(/([\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g)) out.set(m[1]!, clean(m[2] ?? m[3] ?? ""));

  return out;
}

function drawableKind(kind: string, text: Sketch["text"], dismiss: boolean): SketchKind | undefined {
  if (!Object.hasOwn(SKETCH_KINDS, kind)) return undefined;
  const known = kind as SketchKind;
  const spec: SketchSpec = SKETCH_KINDS[known];
  const complete = !!text.name && !!text.opens && spec.needs.every((slot) => text[slot]);
  const fitting = SLOTS.every((slot) => !text[slot] || spec.needs.includes(slot) || spec.may.includes(slot)) && (!dismiss || spec.dismiss);
  const bounded = FIELDS.every((field) => [...(text[field] ?? "")].length <= LIMITS[field]);

  return complete && fitting && bounded ? known : undefined;
}

function readSketch(source: string, inner: string): Sketch | undefined {
  const attrs = attributes(source);
  const text: Sketch["text"] = {};

  for (const field of FIELDS) {
    const value = attrs.get(field);

    if (value) text[field] = value;
  }
  const extra = clean(inner);

  if (extra) text.note = [text.note, extra].filter(Boolean).join(" ");
  if (!Object.keys(text).length) return undefined;
  const dismiss = attrs.has("dismiss") && attrs.get("dismiss") !== "false";
  const kind = attrs.get("kind") ?? "";

  return { id: attrs.get("id") || text.name || "", kind: drawableKind(kind, text, dismiss), text, dismiss };
}

function salvage(source: string): Sketch | undefined {
  const note = clean(source.replace(/^<sketch\b/, "").replace(/\b[\w-]+\s*=\s*["']/g, " ").replace(/\/>|["'>]/g, " "));

  return note ? { id: "", text: { note }, dismiss: false } : undefined;
}

export function takeSketches(body: string, closed: boolean): { body: string; sketches: Sketch[] } {
  if (!body.includes("<sketch")) return { body, sketches: [] };
  const sketches: Sketch[] = [];
  const place = (sketch: Sketch | undefined) => {
    if (!sketch) return "";
    if (sketches.length >= MAX_SKETCHES) sketch.kind = undefined;

    return `<sketch-at n="${sketches.push(sketch) - 1}" />`;
  };
  let rest = body.replace(TAG, (_all, attrs: string, inner: string | undefined) => place(readSketch(attrs, inner ?? "")));

  if (!closed) return { body: rest, sketches };
  rest = rest.replace(LEFTOVER, (all) => (all.startsWith("<sketch-at") ? all : place(salvage(all))));
  for (const sketch of sketches) sketch.cites = [];
  rest = rest.replace(CITE, (all, attrs: string) => {
    const cite = attributes(attrs);
    const node = cite.get("node");
    const owner = node ? sketches.find((sketch) => sketch.id === node || sketch.text.name === node) : undefined;

    if (!node || !owner) return all;
    owner.cites!.push({ node, source: cite.get("source") ?? "", anchor: cite.get("anchor") ?? "" });

    return "";
  });

  return { body: rest, sketches };
}

export function sketchFacts(sketch: Sketch): Array<{ label: string; text: string }> {
  const { opens, closes, note } = sketch.text;

  return [{ label: "出现", text: opens }, { label: "关闭", text: closes }, { label: "说明", text: note }].flatMap(({ label, text }) => (text ? [{ label, text }] : []));
}

export function sketchSample(sketch: Sketch): string {
  const { trigger, heading, body, link } = sketch.text;
  const parts = [["触发处", trigger], ["标题", heading], ["正文", body], ["链接", link]].flatMap(([label, text]) => (text ? [`${label}「${text}」`] : []));

  if (sketch.dismiss) parts.push("带关闭按钮");

  return parts.join("，");
}

export function sketchClaim(sketch: Sketch): string {
  return [sketch.text.name, ...sketchFacts(sketch).map(({ label, text }) => `${label}：${text}`)].filter(Boolean).join("；");
}

export function sketchMarkdown(sketch: Sketch, sources?: AnswerSourceMap): string {
  const sample = sketchSample(sketch);
  const lines = [...sketchFacts(sketch).map(({ label, text }) => `${label}：${text}`), ...(sample ? [`示例：${sample}`] : [])];

  for (const cite of sketch.cites ?? []) {
    const match = capturedCite(cite, sources);
    const excerpt = match && capturedExcerpt(match);
    lines.push(!excerpt ? "来源未能核对" : `来源：“${excerpt.text}”${excerpt.url ? ` [查看原文](${excerpt.url})` : `（${excerpt.from}）`}`);
  }

  return sketch.text.name ? [`- **${sketch.text.name}**`, ...lines.map((line) => `  - ${line}`)].join("\n") : lines.map((line) => `- ${line}`).join("\n");
}

export function bareSketchesAsText(prose: string): string {
  return prose.replace(TAG, (_all, attrs: string, inner: string | undefined) => {
    const sketch = readSketch(attrs, inner ?? "");

    return sketch ? `\n\n${sketchMarkdown(sketch)}\n\n` : "";
  });
}
