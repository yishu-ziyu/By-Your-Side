import type { Block } from "./answer-cards.js";
import type { Sketch, SketchCite } from "./answer-sketch.js";

export const CITE = /<cite(?=[\s/>])((?:"[^"]*"|'[^']*'|[^"'<>])*)>(?:([^<]*)<\/cite>)?/y;

const ATTRIBUTE = /(?<=^|[\s"'])([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

// SAFETY: 去掉控制字符和文字方向控制符，免得示意里的字看起来和实际内容不一样。
export const clean = (text: string) => text.replace(/[\p{Cc}\p{Bidi_Control}]/gu, " ").replace(/\s+/g, " ").trim();

export function attributes(source: string): { values: Map<string, string>; wellFormed: boolean } {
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

type Reference = SketchCite & { legacy?: { text: string; from?: string } };
export type References = { cites: Reference[]; prose: string[] };
export type ReferenceBlock = Extract<Block, { kind: "sketches" | "diagram" }>;
type Target = { kind: "sketch"; sketch: Sketch } | Extract<Block, { kind: "diagram" }>;

// WHY: 只取节点元数据。正文引用留在原位，卡片内附带的正文在卡片后按普通引用显示。
export function collectReferences(text: string, refs: References, cardClosed?: boolean): string {
  const rest = text.replace(new RegExp(CITE.source, "g"), (raw: string, attrs: string, label?: string) => {
    const { values, wellFormed } = attributes(attrs);
    const node = values.get("node");
    if (!node) {
      if (cardClosed === undefined) return raw;
      if (label?.trim()) {
        refs.prose.push(raw);
        return "";
      }
    }
    const ref: Reference = { node: wellFormed ? node ?? "" : "", source: values.get("source") ?? "", anchor: values.get("anchor") ?? "" };
    if (!ref.anchor && label?.trim()) ref.legacy = { text: label.trim(), from: values.get("from") };
    refs.cites.push(ref);
    return "";
  });
  if (cardClosed && /<cite(?=[\s/>])/.test(rest)) refs.cites.push({ node: "", source: "", anchor: "" });
  return rest;
}

// WHY: 流程图的标识在形状或连线外。忽略注释、标签、样式和边文字，避免把说明里的名字认成节点。
function diagramIds(source: string): Set<string> {
  const nodes = source.replace(/"[^"]*"|%%[^\n]*|\|[^|\n]*\||:::[\w-]+/g, " ")
    .replace(/^\s*(?:graph|flowchart)\s+(?:LR|RL|TB|BT|TD)\b/i, "")
    .replace(/\[[^\]\n]*\]|\([^()\n]*\)|\{[^}\n]*\}/g, " ");
  return new Set(nodes.match(/[\p{L}\p{N}_]+(?:-[\p{L}\p{N}_]+)*/gu) ?? []);
}

// WHY: 一张显式卡片是独立范围。裸图和游离引用在整条回答解析后统一归属。
// 同一对象的 ID 和名称可以相同，不同对象命中同一标识则不按顺序或对象类型猜测。
export function bindReferences(blocks: ReferenceBlock[], cites: Reference[]): void {
  if (!blocks.length || !cites.length) return;
  const owners = new Map<string, Target | null>();
  const register = (key: string | undefined, target: Target) => {
    if (!key) return;
    const previous = owners.get(key);
    owners.set(key, previous === undefined || previous === target ? target : null);
  };
  for (const block of blocks) {
    if (block.kind === "diagram") {
      for (const id of diagramIds(block.source)) register(id, block);
    } else {
      for (const sketch of block.sketches) {
        const target: Target = { kind: "sketch", sketch };
        register(sketch.id, target);
        register(sketch.text.name, target);
      }
    }
  }
  const last = blocks[blocks.length - 1]!;
  for (const { node, source, anchor, legacy } of cites) {
    const target = owners.get(node);
    if (target?.kind === "sketch") (target.sketch.cites ??= []).push({ node, source, anchor });
    else if (target?.kind === "diagram" && !Object.hasOwn(target.cites, node)) {
      Object.defineProperty(target.cites, node, { value: legacy ?? { source, anchor }, enumerable: true });
    } else last.stray = (last.stray ?? 0) + 1;
  }
}
