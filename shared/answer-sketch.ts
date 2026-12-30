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

export type Sketch = {
  id: string;
  kind?: SketchKind;
  text: Partial<Record<Field, string>>;
  dismiss: boolean;
  unknownKind?: string;
  others: Array<{ name: string; text: string }>;
  raw?: string;
  incomplete: boolean;
  late: boolean;
  cites?: SketchCite[];
};

export type SketchGroup = { sketches: Sketch[]; cut: boolean; stray: number };

const TAG = /<sketch(?=[\s/>])((?:"[^"]*"|'[^']*'|[^"'<>])*)>(?:([^<]*)<\/sketch>)?/y;

const CITE = /<cite(?=[\s/>])((?:"[^"]*"|'[^']*'|[^"'<>])*)>(?:([^<]*)<\/cite>)?/y;

const ATTRIBUTE = /(?<=^|[\s"'])([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

const OPEN_ATTRIBUTE = /(?<=^|[\s"'])([\w-]+)\s*=\s*(?:"([^"]*)|'([^']*))$/;

// WHY: 引号没配对时，坏掉的一块只算到下一个已知标记或空行，免得把后面写对的内容一起吞掉。
const BOUNDARY = /<\/?(?:sketch|cite|card|button|source|callout|stat|step|steps|option|table|tr|check|checklist|field|input|diagram)(?=[\s/>])|\n[^\S\n]*\n/g;

// SAFETY: 去掉控制字符和文字方向控制符，免得示意里的字看起来和实际内容不一样。
const clean = (text: string) => text.replace(/[\p{Cc}\p{Bidi_Control}]/gu, " ").replace(/\s+/g, " ").trim();

function matchAt(pattern: RegExp, text: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at;

  return pattern.exec(text);
}

function attributes(source: string): { values: Map<string, string>; wellFormed: boolean } {
  const values = new Map<string, string>();
  let repeated = false;
  const rest = source.replace(ATTRIBUTE, (_all, name: string, double?: string, single?: string) => {
    repeated ||= values.has(name);
    values.set(name, clean(double ?? single ?? ""));

    return " ";
  });
  const flags = rest.split(/[\s/]+/).filter(Boolean);

  for (const flag of flags) if (flag === "dismiss") values.set(flag, "");

  return { values, wellFormed: !repeated && flags.every((flag) => flag === "dismiss") };
}

const blank = (): Sketch => ({ id: "", text: {}, dismiss: false, others: [], incomplete: true, late: false });

function rawSketch(source: string): Sketch | undefined {
  const raw = clean(source.replace(/^<sketch/, "").replace(/[\w-]+\s*=\s*["'“”]/g, " ").replace(/\/?>\s*$/, "").replace(/["'“”]/g, " "));

  return raw ? { ...blank(), raw } : undefined;
}

function fieldsSketch(values: Map<string, string>, inner: string): Sketch {
  const sketch = blank();
  const { text } = sketch;

  for (const [name, value] of values) {
    if (!value || name === "id" || name === "kind" || name === "dismiss") continue;
    if (Object.hasOwn(LIMITS, name)) text[name as Field] = value;
    else sketch.others.push({ name, text: value });
  }
  const extra = clean(inner);

  if (extra) text.note = [text.note, extra].filter(Boolean).join(" ");
  sketch.dismiss = values.has("dismiss") && values.get("dismiss") !== "false";
  sketch.id = values.get("id") ?? "";
  const kind = values.get("kind") ?? "";

  if (!Object.hasOwn(SKETCH_KINDS, kind)) {
    if (kind) sketch.unknownKind = kind;
    sketch.incomplete = !kind || !text.name;

    return sketch;
  }
  const known = kind as SketchKind;
  const spec: SketchSpec = SKETCH_KINDS[known];
  sketch.incomplete = !text.name || !text.opens || spec.needs.some((slot) => !text[slot]);
  const fitting = SLOTS.every((slot) => !text[slot] || spec.needs.includes(slot) || spec.may.includes(slot)) && (!sketch.dismiss || spec.dismiss);
  const bounded = FIELDS.every((field) => [...(text[field] ?? "")].length <= LIMITS[field]);

  if (!sketch.incomplete && fitting && bounded && !sketch.others.length) sketch.kind = known;

  return sketch;
}

const hasContent = (sketch: Sketch) => !!sketch.raw || !!sketch.unknownKind || sketch.others.length > 0 || Object.keys(sketch.text).length > 0;

function openValue(source: string): Map<string, string> | undefined {
  const open = OPEN_ATTRIBUTE.exec(source);
  const settled = (open ? source.slice(0, open.index) : source).replace(/^<sketch/, "").replace(/(?<=[\s"'])(?!dismiss\b)[\w-]*\s*=?\s*$/, "");
  const { values, wellFormed } = attributes(settled);

  if (!wellFormed || (open && values.has(open[1]!))) return undefined;

  return open ? values.set(open[1]!, clean(open[2] ?? open[3] ?? "")) : values;
}

function unfinishedSketch(source: string): Sketch | undefined {
  const values = openValue(source);

  if (!values) return rawSketch(source);
  const sketch = fieldsSketch(values, "");

  return hasContent(sketch) ? { ...sketch, kind: undefined, incomplete: true } : undefined;
}

type Piece = { end: number; sketch?: Sketch; openEnded: boolean };

function readAt(text: string, at: number): Piece {
  const tag = matchAt(TAG, text, at);
  const parsed = tag && attributes(tag[1]!);

  if (tag && parsed?.wellFormed) {
    const sketch = fieldsSketch(parsed.values, tag[2] ?? "");

    return { end: at + tag[0].length, sketch: hasContent(sketch) ? sketch : undefined, openEnded: false };
  }
  const rest = text.slice(at);
  // WHY: 正在写的那句话里可能提到 <button> 这类字样；到目前为止写法都对，就整段算这一块，不能在那里截断。
  const stillWriting = !/\n[^\S\n]*\n/.test(rest) && openValue(rest);
  const end = stillWriting ? text.length : matchAt(BOUNDARY, text, at + 1)?.index ?? text.length;

  return { end, sketch: unfinishedSketch(text.slice(at, end)), openEnded: end === text.length };
}

const START = /<sketch(?=[\s/>])/g;

export function takeSketches(body: string, closed: boolean): SketchGroup & { body: string } {
  const sketches: Sketch[] = [];
  let out = "";
  let at = 0;

  for (let m = matchAt(START, body, 0); m; m = matchAt(START, body, at)) {
    const { end, sketch, openEnded } = readAt(body, m.index);
    out += body.slice(at, m.index);
    at = end;
    const late = openEnded && !closed;

    if (!sketch && !late) continue;
    const item = { ...(sketch ?? blank()), late };

    if (sketches.length >= MAX_SKETCHES) item.kind = undefined;
    out += `<sketch-at n="${sketches.push(item) - 1}" />`;
  }
  if (!sketches.length) return { body: out + body.slice(at), sketches, cut: false, stray: 0 };
  if (closed) for (const sketch of sketches) sketch.cites = [];
  let stray = 0;
  const forDiagram = body.includes("<diagram>");
  const rest = (out + body.slice(at)).replace(/<cite(?=[\s/>])[\s\S]*?(?:<\/cite>|(?=<cite[\s/>])|$)/g, (piece) => {
    const tag = matchAt(CITE, piece, 0);
    const values = tag && attributes(tag[1]!).values;
    const node = values?.get("node");
    // 只有显式 ID 没有命中时才按名称找。重复 ID 不能靠同名或排列顺序决定归属。
    const ids = node ? sketches.filter((sketch) => sketch.id === node) : [];
    const matches = node && !ids.length ? sketches.filter((sketch) => sketch.text.name === node) : ids;

    if (!node || !matches.length) {
      if (!forDiagram && (tag || closed)) stray += 1;

      return piece;
    }
    if (matches.length > 1) stray += 1;
    else (matches[0]!.cites ??= []).push({ node, source: values?.get("source") ?? "", anchor: values?.get("anchor") ?? "" });

    return piece.slice(tag![0].length);
  });

  return { body: rest, sketches, cut: !closed, stray };
}

export function bareSketchesEnd(text: string, start: number): { end: number; writing: boolean; openEnded: boolean } {
  let end = start;

  for (;;) {
    const next = end + /^\s*/.exec(text.slice(end))![0].length;

    if (matchAt(START, text, next)?.index === next) {
      const piece = readAt(text, next);
      end = piece.end;
      if (piece.openEnded) return { end, writing: true, openEnded: true };
      continue;
    }
    const cite = matchAt(CITE, text, next);

    if (cite) {
      // 没有 node 的引用从第一个正文字开始交还正文。空引用仍按缺少归属处理。
      if (!cite[0].endsWith("/>") && !attributes(cite[1]!).values.get("node")) {
        const label = cite[2] ?? text.slice(next + cite[0].length);

        if (/^\s*[^\s<]/.test(label)) return { end, writing: false, openEnded: false };
        if (cite[2] === undefined && !label.trim()) return { end, writing: true, openEnded: true };
      }
      end = next + cite[0].length;
      // WHY: 来源的内容都在标记里，只差收尾的 </cite> 时已经收全，不算没写完，也别把半个收尾标记当正文。
      if (!/(?:\/|<\/cite)>$/.test(cite[0]) && /^[^<]*(?:<\/?[a-z]*)?$/.test(text.slice(end))) return { end: text.length, writing: true, openEnded: false };
      continue;
    }
    const rest = text.slice(next);
    const half = /^<(?:s(?:k(?:e(?:t(?:ch?)?)?)?)?|c(?:i(?:te?)?)?)?$|^<cite\s(?:"[^"]*"|[^">])*(?:"[^"]*)?$/.test(rest);

    return half ? { end: text.length, writing: true, openEnded: true } : { end, writing: !rest, openEnded: false };
  }
}

export function sketchFacts(sketch: Sketch): Array<{ label: string; text: string }> {
  const { opens, closes, note } = sketch.text;
  const others = sketch.others.map(({ name, text }) => `${name}「${text}」`).join("，");
  const rows: Array<[string, string | undefined]> = [["出现", opens], ["关闭", closes], ["说明", note], ["种类", sketch.unknownKind], ["其他", others], ["收到的文字", sketch.raw]];

  return rows.flatMap(([label, text]) => (text ? [{ label, text }] : []));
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

export const SKETCH_INCOMPLETE = "内容不完整";

export function sketchGroupNotes({ sketches, cut, stray }: SketchGroup): { cut?: string; stray?: string } {
  const told = sketches.some((sketch) => sketch.late && hasContent(sketch));

  return { cut: cut && !told ? "回答没有写完，后面的内容或来源可能缺失" : undefined, stray: stray ? `有 ${stray} 处来源未能核对` : undefined };
}

export const isEmptySketch = (sketch: Sketch) => !hasContent(sketch);

function sketchMarkdown(sketch: Sketch, sources?: AnswerSourceMap): string {
  const sample = sketchSample(sketch);
  const lines = [...sketchFacts(sketch).map(({ label, text }) => `${label}：${text}`), ...(sample ? [`示例：${sample}`] : [])];

  for (const cite of sketch.cites ?? []) {
    const match = capturedCite(cite, sources);
    const excerpt = match && capturedExcerpt(match);
    lines.push(!excerpt ? "来源未能核对" : `来源：“${excerpt.text}”${excerpt.url ? ` [查看原文](${excerpt.url})` : `（${excerpt.from}）`}`);
  }
  const title = [sketch.text.name && `**${sketch.text.name}**`, sketch.incomplete && `（${SKETCH_INCOMPLETE}）`].filter(Boolean).join("");

  return title ? [`- ${title}`, ...lines.map((line) => `  - ${line}`)].join("\n") : lines.map((line) => `- ${line}`).join("\n");
}

export function sketchesMarkdown(group: SketchGroup, sources?: AnswerSourceMap): string {
  const notes = sketchGroupNotes(group);

  return [...group.sketches.filter(hasContent).map((sketch) => sketchMarkdown(sketch, sources)), ...[notes.stray, notes.cut].flatMap((note) => (note ? [`\n${note}`] : []))].join("\n");
}
