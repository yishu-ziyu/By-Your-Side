import { fullerText, rangeAttributes, type InputRangeReadout } from "../../../shared/page-readout.js";

export interface AxNodeLite {
  nodeId: string;
  parentId?: string;
  childIds?: string[];
  ignored?: boolean;
  backendDOMNodeId?: number;
  frameId?: string;
  role?: { value?: string };
  name?: { value?: string };
  description?: { value?: string };
  value?: { value?: unknown };
  properties?: { name: string; value?: { value?: unknown } }[];
}

const MAX_OUTPUT_CHARS = 24_000;

const MAX_LINE_TEXT = 200;
const MAX_PARAGRAPH_TEXT = 1000;

const MAX_NAME = 60;

const FULL_NAME_ROLES = new Set(["link", "heading"]);

const ITEM_MAX_CHARS = 40;

const MAX_NOTE_CHARS = 3_000;

export function itemNote(text: string): string {
  return ` — in item ${JSON.stringify(text.length > ITEM_MAX_CHARS ? `${text.slice(0, ITEM_MAX_CHARS - 1)}…` : text)}`;
}

const REF_ROLES = new Set([
  "link",
  "button",
  "textbox",
  "searchbox",
  "combobox",
  "listbox",
  "option",
  "checkbox",
  "radio",
  "switch",
  "slider",
  "spinbutton",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "treeitem",
  "cell",
  "gridcell",
  "row",
  "columnheader",
  "rowheader",
]);

export const RANGE_INPUT_ROLES = new Set(["InputTime", "Date", "DateTime", "spinbutton", "slider"]);

const DROP_SUBTREE_ROLES = new Set(["InlineTextBox", "LineBreak"]);

const COLLAPSE_ROLES = new Set(["generic", "none", "presentation", "Ignored"]);

const CONTENT_SCOPE_ROLES = new Set(["article", "main", "region", "blockquote"]);

const NEEDS_WS_COLLAPSE = /[^\S ]|  /;
const ICON_QUICK = /[\uE000-\uF8FF]|[\uDB80-\uDBFF]/;
const ICON_GLYPHS = /[\uE000-\uF8FF\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]/gu;
const INDENTS = Array.from({ length: 64 }, (_, i) => "  ".repeat(i));

function collapseWs(text: string): string {
  const len = text.length;
  if (len === 0) return "";
  if (text.charCodeAt(0) !== 32 && text.charCodeAt(len - 1) !== 32 && !NEEDS_WS_COLLAPSE.test(text)) return text;
  return text.replace(/\s+/g, " ").trim();
}

function clipClean(oneLine: string, max: number): string {
  return oneLine.length > max ? `${oneLine.slice(0, max - 3)}...` : oneLine;
}

function clip(text: string, max: number): string {
  return clipClean(collapseWs(text), max);
}

export function propValue(node: AxNodeLite, name: string): unknown {
  const p = node.properties?.find((x) => x.name === name);

  return p?.value?.value;
}

export function withoutIconGlyphs(text: string): string {
  if (!text || !ICON_QUICK.test(text)) return text;
  const cleaned = text.replace(ICON_GLYPHS, "");

  return cleaned.trim() || cleaned === text ? cleaned : "[图标]";
}

// WHY: an editor without a role of its own is reported as a plain group, so nothing said it could be written in.
export function withEditors(nodes: readonly AxNodeLite[]): AxNodeLite[] {
  return nodes.map(node => node.role?.value === "generic" && propValue(node, "editable") === "richtext" && propValue(node, "focusable") === true ? { ...node, role: { value: "textbox" } } : node);
}

function appendNodeProperties(parts: string[], node: AxNodeLite, role: string): void {
  const props = node.properties;
  if (!props?.length) return;
  let level: unknown, checked: unknown, selected: unknown, expanded: unknown;
  let disabled: unknown, readonly: unknown, focused: unknown, required: unknown, url: unknown;
  for (let i = 0; i < props.length; i++) {
    const p = props[i]!;
    const v = p.value?.value;
    switch (p.name) {
      case "level": if (level === undefined) level = v; break;
      case "checked": if (checked === undefined) checked = v; break;
      case "selected": if (selected === undefined) selected = v; break;
      case "expanded": if (expanded === undefined) expanded = v; break;
      case "disabled": if (disabled === undefined) disabled = v; break;
      case "readonly": if (readonly === undefined) readonly = v; break;
      case "focused": if (focused === undefined) focused = v; break;
      case "required": if (required === undefined) required = v; break;
      case "url": if (url === undefined) url = v; break;
    }
  }
  if (typeof level === "number") parts.push(`level=${level}`);
  const pushFlag = (key: string, v: unknown) => {
    if (v === true || typeof v === "string") parts.push(v === true ? key : `${key}=${JSON.stringify(String(v))}`);
  };
  pushFlag("checked", checked);
  pushFlag("selected", selected);
  pushFlag("expanded", expanded);
  pushFlag("disabled", disabled);
  pushFlag("readonly", readonly);
  pushFlag("focused", focused);
  pushFlag("required", required);
  if ((role === "link" || role === "iframe") && typeof url === "string" && url) {
    parts.push(`url=${clip(url, 120)}`);
  }
}

function fullPartOf(oneLineName: string, desc1: string | undefined, desc2: string | undefined): string {
  // WHY: 99.8% of AX nodes carry no description and are not ellipsis-truncated; gating avoids running fullerText regex normalization across every paragraph on the page.
  if (!oneLineName || (!desc1 && !desc2) || (!oneLineName.endsWith("...") && !oneLineName.endsWith("…"))) return "";
  const full = fullerText(oneLineName, [desc1, desc2]);
  return full ? ` full=${JSON.stringify(clipClean(full, MAX_LINE_TEXT))}` : "";
}

function describeElement(
  node: AxNodeLite,
  role: string,
  name: string,
  oneLineName: string,
  fullPart: string,
  inputs: ReadonlyMap<number, InputRangeReadout>,
  secret: ReadonlySet<number>,
  nameMax: number,
): string | null {
  if (COLLAPSE_ROLES.has(role)) return null;
  if (!name && !REF_ROLES.has(role) && !CONTENT_SCOPE_ROLES.has(role) && role !== "img" && role !== "iframe") {
    return null;
  }
  const parts: string[] = [role];
  if (name) parts.push(`"${clipClean(oneLineName, nameMax)}"${fullPart}`);
  const value = node.value?.value;
  const hasValue = value !== undefined && value !== null && value !== "";
  const bid = node.backendDOMNodeId;
  const range = bid === undefined || !inputs.size ? undefined : inputs.get(bid);
  const hidden = bid !== undefined && secret.size > 0 && secret.has(bid);

  if (hidden) { if (hasValue || range?.value) parts.push("value=<filled, hidden>"); }
  else if (hasValue) parts.push(`value=${JSON.stringify(clip(String(value), MAX_NAME))}`);

  if (range) {
    if (!hasValue && !hidden && range.value) parts.push(`value=${JSON.stringify(clip(range.value, MAX_NAME))}`);
    parts.push(rangeAttributes(range).trim());
    if (range.problem) parts.push(`invalid=${range.problem}`);
  }
  appendNodeProperties(parts, node, role);
  return parts.join(" ");
}

interface AxTextResult {
  text: string;
  backendIds: number[];
  truncated: boolean;
}

export interface AxLine {
  text: string;
  interactive: boolean;
  ref?: number;
  body: string;
  expandedBody?: string;
  depth: number;
  inField: boolean;
}

const FIELD_ROLES = new Set(["textbox", "searchbox", "combobox"]);

export function renderBudgeted(entries: readonly AxLine[], budget: number): { text: string; truncated: boolean; keptRefs: number[]; kept: AxLine[]; droppedRefs: number; droppedText: number } {
  let spare = budget - entries.reduce((sum, entry) => sum + entry.text.length + 1, 0);
  if (spare > 0) entries = entries.map(entry => {
    if (!entry.expandedBody) return entry;
    const extra = entry.expandedBody.length - entry.body.length;
    if (extra <= 0 || extra > spare) return entry;
    spare -= extra;
    const start = entry.text.indexOf(entry.body);
    return { ...entry, body: entry.expandedBody, text: entry.text.slice(0, start) + entry.expandedBody + entry.text.slice(start + entry.body.length) };
  });
  const interactiveCost = entries.reduce((sum, entry) => sum + (entry.interactive ? entry.text.length + 1 : 0), 0);

  const interactivePaid = interactiveCost <= budget;
  let left = interactivePaid ? budget - interactiveCost : budget;
  const kept: AxLine[] = [];
  const keptRefs: number[] = [];
  let droppedRefs = 0, droppedText = 0;

  for (const entry of entries) {
    const cost = interactivePaid && entry.interactive ? 0 : entry.text.length + 1;

    if (cost > left) { if (entry.interactive) droppedRefs++; else droppedText++; continue; }

    left -= cost;
    kept.push(entry);

    if (entry.ref !== undefined) keptRefs.push(entry.ref);
  }

  return { text: kept.map(entry => entry.text).join("\n"), truncated: droppedRefs + droppedText > 0, keptRefs, kept, droppedRefs, droppedText };
}

export function axTreeToText(nodes: AxNodeLite[], budget: number = MAX_OUTPUT_CHARS, inputs: ReadonlyMap<number, InputRangeReadout> = new Map(), secret: ReadonlySet<number> = new Set(), zeroSize: ReadonlyMap<number, boolean> = new Map(), items: ReadonlyMap<number, ItemNote> = new Map()): AxTextResult & { entries: AxLine[]; shown: AxLine[] } {
  const entries = axTreeLines(nodes, inputs, secret, zeroSize, items);
  const { text, truncated, keptRefs, kept, droppedRefs, droppedText } = renderBudgeted(entries, budget);
  const recover = "有效恢复方式：先滚动目标进入视口再 snapshot(scope=viewport)，或用 read_element / js 精确提取";

  const finalText = !truncated ? text
    : droppedRefs > 0
      ? `${text}\n... [truncated：这一页超出 ${budget} 字符预算，按文档顺序截掉了后面的 ${droppedRefs + droppedText} 行（其中 ${droppedRefs} 行带 ref），页面后半部分没有给出。${recover}]`
      : `${text}\n... [truncated，带 ref 的行都在；${droppedText} 行不带 ref 的文本超出 ${budget} 字符预算没有给出。${recover}]`;

  return { text: finalText, backendIds: keptRefs, truncated, entries: truncated ? entries : kept, shown: kept };
}

function axTreeLines(nodes: AxNodeLite[], inputs: ReadonlyMap<number, InputRangeReadout>, secret: ReadonlySet<number>, zeroSize: ReadonlyMap<number, boolean>, items: ReadonlyMap<number, ItemNote>): AxLine[] {
  const index = getTreeIndex(nodes);
  const { parentIdx, childOffsets, childTargets, flags } = index;
  const hasZero = zeroSize.size > 0;
  const hasSecret = secret.size > 0;
  const hasItems = items.size > 0;
  const noted = new Set<number>();
  let noteChars = 0;
  const noteFor = (ref: number): string => {
    if (!hasItems) return "";
    const found = items.get(ref);

    if (!found || noted.has(found.item)) return "";
    noted.add(found.item);
    const note = itemNote(found.text);

    if (noteChars + note.length > MAX_NOTE_CHARS) return "";
    noteChars += note.length;

    return note;
  };
  const todo: number[] = [];
  const textBelowSaysIt = (idx: number, name: string): boolean => {
    todo.length = 0;
    const s0 = childOffsets[idx]!, e0 = childOffsets[idx + 1]!;
    for (let k = s0; k < e0; k++) {
      const c = childTargets[k]!;
      if ((flags[c]! & FLAG_INLINE) === 0) todo.push(c);
    }

    for (let seen = 0; todo.length; seen++) {
      if (seen >= 200) return true;
      const cIdx = todo.pop()!;
      const n = nodes[cIdx]!;

      if (!n.ignored && (n.role?.value ?? "") === "StaticText") {
        const nm = String(n.name?.value ?? "");
        if (nm && nm !== name) return true;
      }

      const s = childOffsets[cIdx]!, e = childOffsets[cIdx + 1]!;
      for (let k = s; k < e; k++) {
        const c = childTargets[k]!;
        if ((flags[c]! & FLAG_INLINE) === 0) todo.push(c);
      }
    }

    return false;
  };

  const entries: AxLine[] = [];
  const spoken = new Map<string, number>();
  const say = (text: string): void => { spoken.set(text, (spoken.get(text) ?? 0) + 1); };

  const unsay = (text: string): void => {
    const next = (spoken.get(text) ?? 0) - 1;

    if (next > 0) spoken.set(text, next); else spoken.delete(text);
  };

  const walk = (idx: number, depth: number, parentFlat = false, inField = false): void => {
    if ((flags[idx]! & FLAG_DROP) !== 0) return;
    const node = nodes[idx]!;
    const role = node.role?.value ?? "";
    const backendId = node.backendDOMNodeId;
    const zero = hasZero && backendId !== undefined ? zeroSize.get(backendId) : undefined;
    const flatSelf = zero !== undefined;

    if (node.ignored) {
      const s = childOffsets[idx]!, e = childOffsets[idx + 1]!;
      for (let k = s; k < e; k++) {
        const c = childTargets[k]!;
        if ((flags[c]! & FLAG_DROP) === 0) walk(c, depth, flatSelf, inField);
      }

      return;
    }

    const rawName = node.name?.value;
    const name = rawName !== undefined && rawName !== "" ? withoutIconGlyphs(String(rawName)) : "";
    const flat = zero === false || (parentFlat && role === "StaticText");
    let described: string | null = null;
    let expandedDescribed: string | undefined;

    if (!(zero === false && (!name || role === "StaticText"))) {
      const oneLineName = name ? collapseWs(name) : "";
      const pIdx = parentIdx[idx]!;
      const fullPart = fullPartOf(
        oneLineName,
        node.description?.value,
        role === "StaticText" && pIdx >= 0 ? nodes[pIdx]!.description?.value : undefined,
      );
      if (role === "StaticText") {
        if (name) {
          const base = `text: ${clipClean(oneLineName, MAX_LINE_TEXT)}${fullPart}`;
          described = flatSelf ? `${base} zero-size` : base;
          if (name.length > MAX_LINE_TEXT) {
            const exp = oneLineName.length > MAX_LINE_TEXT ? `text: ${clipClean(oneLineName, MAX_PARAGRAPH_TEXT)}${fullPart}` : base;
            expandedDescribed = flatSelf ? `${exp} zero-size` : exp;
          }
        }
      } else {
        const nameMax = FULL_NAME_ROLES.has(role) && name.length > MAX_NAME && !textBelowSaysIt(idx, name) ? MAX_LINE_TEXT : MAX_NAME;
        const shown = describeElement(node, role, name, oneLineName, fullPart, inputs, secret, nameMax);
        described = shown !== null && flatSelf ? `${shown} zero-size` : shown;
      }
    }

    let childDepth = depth;
    let spokenWord = "";

    if (described !== null) {
      const hasRef = backendId !== undefined && role !== "RootWebArea" && role !== "WebArea" && !flat;
      const repeatedText = role === "StaticText" && name.length > 0 && (spoken.get(name) ?? 0) > 0;

      if (!repeatedText) {
        const indent = depth < 64 ? INDENTS[depth]! : "  ".repeat(depth);
        const prefix = hasRef ? `[ref=${backendId}] ` : "";
        const line: AxLine = { text: `${indent}${prefix}${described}${hasRef ? noteFor(backendId) : ""}`, interactive: hasRef, body: described, depth, inField };

        if (hasRef) line.ref = backendId;
        if (expandedDescribed !== undefined) line.expandedBody = expandedDescribed;
        entries.push(line);

        if (name) { say(name); spokenWord = name; }

        childDepth = depth + 1;
      }
    }

    if (!(hasSecret && backendId !== undefined && secret.has(backendId))) {
      const nextInField = inField || FIELD_ROLES.has(role);
      const s = childOffsets[idx]!, e = childOffsets[idx + 1]!;
      for (let k = s; k < e; k++) {
        const c = childTargets[k]!;
        if ((flags[c]! & FLAG_DROP) === 0) walk(c, childDepth, flatSelf, nextInField);
      }
    }

    if (spokenWord) unsay(spokenWord);
  };

  for (let i = 0; i < nodes.length; i++) {
    if (parentIdx[i] === -1 && (flags[i]! & FLAG_DROP) === 0) walk(i, 0);
  }

  return entries;
}

const CONTROL_ROLES = new Set(["button", "textbox", "searchbox", "combobox", "listbox", "option", "checkbox", "radio", "switch", "slider", "spinbutton", "tab", "menuitem", "menuitemcheckbox", "menuitemradio"]);

// WHY: with CSR indexing and O(1) control-skip memoization, 500–2000 repeated cards scan in single-digit ms; lifting the old 300-twin cliff preserves item disambiguation notes on large PRs and multi-card listings.
const MAX_TWINS = 2_000;
const MAX_ITEM_NODES = 500;
const FLAG_DROP = 1;
const FLAG_INLINE = 2;
const FLAG_CONTROL = 4;
const FLAG_STATIC_TEXT = 8;

export interface RepeatedItems {
  byRef: Map<number, { item: number; from: number }>;
  items: Set<number>;
}

function isControlOrEditable(node: AxNodeLite, role: string): boolean {
  return CONTROL_ROLES.has(role) || node.properties?.some(p => p.name === "editable") === true;
}

function ownStaticText(node: AxNodeLite, zeroSize: ReadonlyMap<number, boolean>): string {
  if ((node.role?.value ?? "") !== "StaticText" || node.ignored) return "";
  if (zeroSize.size > 0 && node.backendDOMNodeId !== undefined && zeroSize.get(node.backendDOMNodeId) === false) return "";

  return collapseWs(String(node.name?.value ?? ""));
}

function scanItem(byId: ReadonlyMap<string, AxNodeLite>, item: AxNodeLite, skip: AxNodeLite | undefined, zeroSize: ReadonlyMap<number, boolean>): string | null {
  let best = "";
  const todo = [item];

  for (let seen = 0; todo.length; seen++) {
    if (seen >= MAX_ITEM_NODES) return null;
    const node = todo.pop()!;
    const role = node.role?.value ?? "";

    if (node === skip || (node !== item && isControlOrEditable(node, role))) continue;
    const words = ownStaticText(node, zeroSize);

    if (words.length > best.length) best = words;

    for (const id of node.childIds ?? []) { const child = byId.get(id); if (child) todo.push(child); }
  }

  return best;
}

interface TreeIndex {
  nodes: readonly AxNodeLite[];
  nodeCount: number;
  firstNode: AxNodeLite | undefined;
  lastNode: AxNodeLite | undefined;
  byId: Map<string, number>;
  parentIdx: Int32Array;
  childOffsets: Int32Array;
  childTargets: Int32Array;
  inlineKids: Uint16Array;
  flags: Uint8Array;
  tin: Int32Array;
  tout: Int32Array;
  depth: Int32Array;
  tinToIdx: Int32Array;
  tinCount: number;
  hasCycleOrDag: boolean;
}

const treeIndexCache = new WeakMap<readonly AxNodeLite[], TreeIndex>();

function getTreeIndex(nodes: readonly AxNodeLite[]): TreeIndex {
  const cached = treeIndexCache.get(nodes);
  if (cached && cached.nodeCount === nodes.length && cached.firstNode === nodes[0] && cached.lastNode === nodes[nodes.length - 1]) {
    return cached;
  }
  const built = buildTreeIndex(nodes);
  treeIndexCache.set(nodes, built);
  return built;
}

function buildTreeIndex(nodes: readonly AxNodeLite[]): TreeIndex {
  const n = nodes.length;
  const byId = new Map<string, number>();
  const flags = new Uint8Array(n);
  let totalKids = 0;

  for (let i = 0; i < n; i++) {
    const nd = nodes[i]!;
    byId.set(nd.nodeId, i);
    const role = nd.role?.value ?? "";
    if (role === "InlineTextBox" && !(nd.childIds?.length)) {
      flags[i] = FLAG_DROP | FLAG_INLINE;
      continue;
    }
    totalKids += nd.childIds?.length ?? 0;
    let f = 0;
    if (DROP_SUBTREE_ROLES.has(role)) f |= FLAG_DROP;
    if (role === "StaticText") {
      if (!nd.ignored) f |= FLAG_STATIC_TEXT;
    } else if (isControlOrEditable(nd, role)) {
      f |= FLAG_CONTROL;
    }
    flags[i] = f;
  }
  const parentIdx = new Int32Array(n).fill(-1);
  const childOffsets = new Int32Array(n + 1);
  const childTargets = new Int32Array(totalKids);
  const inlineKids = new Uint16Array(n);
  const tin = new Int32Array(n).fill(-1);
  const tout = new Int32Array(n);
  const depth = new Int32Array(n);
  const tinToIdx = new Int32Array(n);

  let edgePos = 0;
  for (let i = 0; i < n; i++) {
    childOffsets[i] = edgePos;
    if ((flags[i]! & FLAG_INLINE) !== 0) continue;
    const nd = nodes[i]!;
    const pid = nd.parentId;

    if (pid !== undefined) {
      const p = byId.get(pid);

      if (p !== undefined) parentIdx[i] = p;
    }

    const kids = nd.childIds;
    if (kids) {
      let inlines = 0;
      for (let k = 0; k < kids.length; k++) {
        const c = byId.get(kids[k]!);
        if (c === undefined) continue;
        if ((flags[c]! & FLAG_INLINE) !== 0) { inlines++; continue; }
        childTargets[edgePos++] = c;
      }
      if (inlines > 0) inlineKids[i] = inlines > 0xffff ? 0xffff : inlines;
    }
  }
  childOffsets[n] = edgePos;

  let hasCycleOrDag = false;
  let timer = 0;
  const stackNode: number[] = [];
  const stackDepth: number[] = [];

  for (let i = n - 1; i >= 0; i--) {
    if (parentIdx[i] === -1 && (flags[i]! & FLAG_INLINE) === 0) { stackNode.push(i); stackDepth.push(0); }
  }

  while (stackNode.length) {
    const raw = stackNode.pop()!;

    if (raw < 0) { tout[~raw] = timer; continue; }
    const d = stackDepth.pop()!;

    if (tin[raw] !== -1) { hasCycleOrDag = true; continue; }
    tin[raw] = timer;
    tinToIdx[timer++] = raw;
    depth[raw] = d;
    stackNode.push(~raw);
    const s = childOffsets[raw]!, e = childOffsets[raw + 1]!;
    for (let k = e - 1; k >= s; k--) {
      stackNode.push(childTargets[k]!);
      stackDepth.push(d + 1);
    }
  }

  return {
    nodes, nodeCount: n, firstNode: nodes[0], lastNode: nodes[n - 1],
    byId, parentIdx, childOffsets, childTargets, inlineKids, flags,
    tin, tout, depth, tinToIdx, tinCount: timer, hasCycleOrDag,
  };
}

function createFastScanner(index: TreeIndex, zeroSize: ReadonlyMap<number, boolean>): (itemIdx: number, skipIdx: number) => string | null {
  const { nodes, childOffsets, childTargets, inlineKids, flags, tin, tout, hasCycleOrDag } = index;

  if (hasCycleOrDag) {
    const byIdNode = new Map<string, AxNodeLite>();

    for (let i = 0; i < nodes.length; i++) byIdNode.set(nodes[i]!.nodeId, nodes[i]!);

    return (itemIdx, skipIdx) => scanItem(byIdNode, nodes[itemIdx]!, skipIdx >= 0 ? nodes[skipIdx] : undefined, zeroSize);
  }

  const n = nodes.length;
  const hasZero = zeroSize.size > 0;
  const ownCache = new Array<string | undefined>(n);
  const ownAt = (idx: number): string => {
    if ((flags[idx]! & FLAG_STATIC_TEXT) === 0) return "";
    let cached = ownCache[idx];
    if (cached !== undefined) return cached;
    const nd = nodes[idx]!;
    cached = hasZero && nd.backendDOMNodeId !== undefined && zeroSize.get(nd.backendDOMNodeId) === false
      ? ""
      : collapseWs(String(nd.name?.value ?? ""));
    ownCache[idx] = cached;
    return cached;
  };

  const subCount = new Int32Array(n);
  const subBest = new Array<string>(n);
  const rootVerdict = new Int8Array(n);
  const rootBest = new Array<string>(n);
  const frame: number[] = [];

  const subScan = (startIdx: number): void => {
    if (subCount[startIdx] !== 0) return;
    frame.push(startIdx);

    while (frame.length) {
      const raw = frame.pop()!;

      if (raw < 0) {
        const idx = ~raw;
        let count = 1 + inlineKids[idx]!;
        let best = count > MAX_ITEM_NODES ? "" : ownAt(idx);
        const s = childOffsets[idx]!, e = childOffsets[idx + 1]!;

        for (let k = e - 1; k >= s && count <= MAX_ITEM_NODES; k--) {
          const c = childTargets[k]!;
          count += subCount[c]!;

          if (count > MAX_ITEM_NODES) { count = MAX_ITEM_NODES + 1; best = ""; break; }
          const cb = subBest[c]!;

          if (cb.length > best.length) best = cb;
        }

        subCount[idx] = count > MAX_ITEM_NODES ? MAX_ITEM_NODES + 1 : count;
        subBest[idx] = best;
        continue;
      }

      if (subCount[raw] !== 0) continue;

      if ((flags[raw]! & (FLAG_CONTROL | FLAG_INLINE)) !== 0) { subCount[raw] = 1; subBest[raw] = ""; continue; }
      const s = childOffsets[raw]!, e = childOffsets[raw + 1]!;

      if (s === e) {
        const leafCount = 1 + inlineKids[raw]!;
        subCount[raw] = leafCount > MAX_ITEM_NODES ? MAX_ITEM_NODES + 1 : leafCount;
        subBest[raw] = leafCount > MAX_ITEM_NODES ? "" : ownAt(raw);
        continue;
      }
      frame.push(~raw);

      for (let k = s; k < e; k++) {
        const c = childTargets[k]!;

        if (subCount[c] === 0) frame.push(c);
      }
    }
  };

  const todo: number[] = [];

  return (itemIdx: number, skipIdx: number): string | null => {
    const rt = tin[itemIdx]!;

    if (rt === -1) return "";
    // WHY: subScan already treats any non-root control/editable subtree as { count: 1, best: "" }, so skipping a descendant control is identical to an unskipped root scan and can hit the O(1) rootBest cache.
    const effectiveSkip = skipIdx >= 0 && skipIdx !== itemIdx && (flags[skipIdx]! & FLAG_CONTROL) !== 0 ? -1 : skipIdx;
    const re = tout[itemIdx]!;
    const st = effectiveSkip >= 0 ? tin[effectiveSkip]! : -1;
    const skipInside = st >= rt && st < re;

    if (!skipInside) {
      if (rootVerdict[itemIdx] !== 0) return rootVerdict[itemIdx] === 1 ? rootBest[itemIdx]! : null;
      if ((flags[itemIdx]! & FLAG_CONTROL) === 0) {
        if (subCount[itemIdx] === 0) subScan(itemIdx);
        if (subCount[itemIdx]! > MAX_ITEM_NODES) { rootVerdict[itemIdx] = -1; return null; }
        rootVerdict[itemIdx] = 1;
        rootBest[itemIdx] = subBest[itemIdx]!;
        return subBest[itemIdx]!;
      }
      let count = 1 + inlineKids[itemIdx]!;
      if (count > MAX_ITEM_NODES) { rootVerdict[itemIdx] = -1; return null; }
      let best = ownAt(itemIdx);
      const s = childOffsets[itemIdx]!, e = childOffsets[itemIdx + 1]!;

      for (let k = e - 1; k >= s; k--) {
        const c = childTargets[k]!;

        if (subCount[c] === 0) subScan(c);
        count += subCount[c]!;

        if (count > MAX_ITEM_NODES) { rootVerdict[itemIdx] = -1; return null; }
        const cb = subBest[c]!;

        if (cb.length > best.length) best = cb;
      }

      rootVerdict[itemIdx] = 1;
      rootBest[itemIdx] = best;
      return best;
    }

    let count = 0;
    let best = "";
    todo.length = 0;
    todo.push(itemIdx);

    while (todo.length) {
      const idx = todo.pop()!;

      if (idx === effectiveSkip) {
        count += 1;

        if (count > MAX_ITEM_NODES) return null;
        continue;
      }

      if (idx !== itemIdx) {
        const nt = tin[idx]!, ne = tout[idx]!;

        if (!(st >= nt && st < ne)) {
          if (subCount[idx] === 0) subScan(idx);
          count += subCount[idx]!;

          if (count > MAX_ITEM_NODES) return null;
          const cb = subBest[idx]!;

          if (cb.length > best.length) best = cb;
          continue;
        }
      }

      count += 1 + inlineKids[idx]!;

      if (count > MAX_ITEM_NODES) return null;

      if (idx !== itemIdx && (flags[idx]! & FLAG_CONTROL) !== 0) continue;
      const words = ownAt(idx);

      if (words.length > best.length) best = words;
      const s = childOffsets[idx]!, e = childOffsets[idx + 1]!;

      for (let k = s; k < e; k++) todo.push(childTargets[k]!);
    }

    return best;
  };
}

function hasOtherInRange(sorted: readonly number[], lo: number, hi: number, exclude: number): boolean {
  let l = 0, r = sorted.length;

  while (l < r) {
    const mid = (l + r) >>> 1;

    if (sorted[mid]! < lo) l = mid + 1; else r = mid;
  }

  for (let i = l; i < sorted.length && sorted[i]! < hi; i++) {
    if (sorted[i] !== exclude) return true;
  }

  return false;
}

export function repeatedItems(nodes: readonly AxNodeLite[], zeroSize: ReadonlyMap<number, boolean> = new Map()): RepeatedItems {
  const index = getTreeIndex(nodes);

  return computeRepeatedItems(index, createFastScanner(index, zeroSize));
}

export function repeatedItemsAndTexts(nodes: readonly AxNodeLite[], zeroSize: ReadonlyMap<number, boolean> = new Map()): { found: RepeatedItems; items: Map<number, ItemNote> } {
  const index = getTreeIndex(nodes);
  const scan = createFastScanner(index, zeroSize);
  const found = computeRepeatedItems(index, scan);

  return { found, items: computeItemTexts(index, scan, found) };
}

function computeRepeatedItems(index: TreeIndex, scan: (itemIdx: number, skipIdx: number) => string | null): RepeatedItems {
  const { nodes, childOffsets, childTargets, parentIdx, tin: order, depth } = index;
  const groups = new Map<string, number[]>();

  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    const role = n.role?.value ?? "";
    const name = String(n.name?.value ?? "").trim();

    if (n.ignored || n.backendDOMNodeId === undefined || !name || !REF_ROLES.has(role) || order[i] === -1) continue;
    const key = `${role}\u0000${name}`;
    const group = groups.get(key);

    if (group) group.push(i); else groups.set(key, [i]);
  }

  const up = (idx: number, steps: number): number => {
    let at = idx;

    for (let i = 0; i < steps && at >= 0; i++) at = parentIdx[at]!;

    return at;
  };
  const meet = (a: number, b: number): number => {
    const da = depth[a]!, db = depth[b]!;
    let x = da > db ? up(a, da - db) : a;
    let y = db > da ? up(b, db - da) : b;

    while (x >= 0 && y >= 0 && x !== y) { x = parentIdx[x]!; y = parentIdx[y]!; }

    return x >= 0 && x === y ? depth[x]! : -1;
  };
  const verdict = new Int8Array(nodes.length);
  const found: RepeatedItems = { byRef: new Map(), items: new Set() };

  for (const group of groups.values()) {
    if (group.length < 2 || group.length > MAX_TWINS) continue;
    group.sort((a, b) => order[a]! - order[b]!);

    const reach = new Int32Array(group.length);
    let start = 0x7fffffff;

    for (let i = 0; i < group.length; i++) {
      const idx = group[i]!;
      const shared = Math.max(i > 0 ? meet(idx, group[i - 1]!) : -1, i + 1 < group.length ? meet(idx, group[i + 1]!) : -1);
      const r = shared < 0 ? 0 : depth[idx]! - shared - 1;
      reach[i] = r;

      if (r > 0 && r < start) start = r;
    }

    if (start === 0x7fffffff) continue;
    const members: Array<{ idx: number; itemIdx: number; steps: number; chain: number[] }> = [];

    for (let i = 0; i < group.length; i++) {
      const maxSteps = reach[i]!;

      if (maxSteps < start) continue;
      const idx = group[i]!;
      const chain: number[] = [idx];

      for (let step = 1; step <= maxSteps; step++) {
        const next = parentIdx[chain[step - 1]!]!;

        if (next < 0) break;
        chain.push(next);
      }

      for (let steps = start; steps <= maxSteps; steps++) {
        const itemIdx = chain[steps];

        if (itemIdx === undefined || nodes[itemIdx]!.backendDOMNodeId === undefined) break;

        if (verdict[itemIdx] === 0) verdict[itemIdx] = scan(itemIdx, -1) ? 1 : -1;

        if (verdict[itemIdx] !== 1) continue;
        members.push({ idx, itemIdx, steps, chain });
        break;
      }
    }

    const othersHaveText = (m: { chain: number[] }, k: number) => {
      const atIdx = m.chain[k], viaIdx = m.chain[k - 1];

      if (atIdx === undefined) return false;
      const s = childOffsets[atIdx]!, e = childOffsets[atIdx + 1]!;

      for (let k2 = s; k2 < e; k2++) {
        const c = childTargets[k2]!;

        if (c !== viaIdx && scan(c, -1)) return true;
      }

      return false;
    };
    const textByLevel: string[][] = new Array(members.length);
    const levelCounts: Array<Map<string, number>> = [];

    for (let j = 0; j < members.length; j++) {
      const m = members[j]!;
      const texts = new Array<string>(m.steps);

      for (let i = 0; i < m.steps; i++) {
        const atIdx = m.chain[i + 1];
        const text = (atIdx !== undefined ? scan(atIdx, m.idx) : null) ?? "";
        texts[i] = text;

        if (!text) continue;
        let counts = levelCounts[i];

        if (!counts) { counts = new Map(); levelCounts[i] = counts; }
        counts.set(text, (counts.get(text) ?? 0) + 1);
      }

      textByLevel[j] = texts;
    }

    for (let j = 0; j < members.length; j++) {
      const m = members[j]!;
      let lowest = 0;
      let chosen = 1;

      for (let k = 1; k <= m.steps; k++) {
        const text = textByLevel[j]![k - 1]!;

        if (!text) continue;
        lowest ||= k;

        if ((levelCounts[k - 1]?.get(text) ?? 0) <= 1) { chosen = k; break; }

        if (k === m.steps) { chosen = lowest; break; }

        if (othersHaveText(m, k + 1)) { chosen = -1; break; }
      }

      const itemBackend = nodes[m.itemIdx]!.backendDOMNodeId!;
      found.byRef.set(nodes[m.idx]!.backendDOMNodeId!, { item: itemBackend, from: chosen });
      found.items.add(itemBackend);
    }
  }

  return found;
}

export function itemTextOf(nodes: readonly AxNodeLite[], item: number, ref: number, from = 0): string | undefined {
  const byId = new Map<string, AxNodeLite>();
  let top: AxNodeLite | undefined;
  let control: AxNodeLite | undefined;

  for (const n of nodes) {
    byId.set(n.nodeId, n);

    if (n.backendDOMNodeId === item) top = n;

    if (n.backendDOMNodeId === ref) control = n;
  }

  if (!top) return undefined;

  return control ? itemTextIn(byId, top, control, from, new Map()) : "";
}

interface ItemNote {
  item: number;
  text: string;
}

function computeItemTexts(index: TreeIndex, scan: (itemIdx: number, skipIdx: number) => string | null, found: RepeatedItems): Map<number, ItemNote> {
  if (!found.byRef.size) return new Map();
  const { nodes, childOffsets, childTargets, flags, parentIdx, tin, tout, tinToIdx, tinCount, hasCycleOrDag } = index;
  const byBackend = new Map<number, number>();

  for (let i = 0; i < nodes.length; i++) {
    const bid = nodes[i]!.backendDOMNodeId;

    if (bid !== undefined) byBackend.set(bid, i);
  }

  const wantedKeys = new Set<string>();
  const targets: Array<{ ref: number; item: number; from: number; topIdx: number; controlIdx: number; key: string }> = [];

  for (const [ref, { item, from }] of found.byRef) {
    if (from < 0) continue;
    const topIdx = byBackend.get(item), controlIdx = byBackend.get(ref);

    if (topIdx === undefined || controlIdx === undefined) continue;
    const control = nodes[controlIdx]!;
    const role = control.role?.value ?? "";

    if (!CONTROL_ROLES.has(role)) continue;
    const key = `${role}\u0000${String(control.name?.value ?? "").trim()}`;
    wantedKeys.add(key);
    targets.push({ ref, item, from, topIdx, controlIdx, key });
  }

  if (!targets.length) return new Map();
  const keyTins = new Map<string, number[]>();

  if (!hasCycleOrDag) {
    for (let t = 0; t < tinCount; t++) {
      const idx = tinToIdx[t]!;
      if ((flags[idx]! & FLAG_CONTROL) === 0) continue;
      const n = nodes[idx]!;

      if (n.ignored) continue;
      const role = n.role?.value ?? "";

      if (!CONTROL_ROLES.has(role)) continue;
      const key = `${role}\u0000${String(n.name?.value ?? "").trim()}`;

      if (!wantedKeys.has(key)) continue;
      let list = keyTins.get(key);

      if (!list) { list = []; keyTins.set(key, list); }
      list.push(t);
    }
  }

  const out = new Map<number, ItemNote>();
  const path: number[] = [];
  const todo: number[] = [];

  for (const { ref, item, from, topIdx, controlIdx, key } of targets) {
    path.length = 0;

    for (let at = parentIdx[controlIdx]!; at >= 0 && path.length < 64; at = parentIdx[at]!) {
      path.push(at);

      if (at === topIdx) break;
    }

    if (path.at(-1) !== topIdx) continue;
    const controlTin = tin[controlIdx]!;
    const sortedKeyTins = keyTins.get(key);
    let below = "";
    let chosen = "";
    let stopped = false;

    for (let i = 0; i < path.length; i++) {
      const atIdx = path[i]!;
      let hasTwin = false;

      if (!hasCycleOrDag && controlTin >= 0 && sortedKeyTins && tout[atIdx]! - tin[atIdx]! <= MAX_ITEM_NODES * 4) {
        hasTwin = hasOtherInRange(sortedKeyTins, tin[atIdx]!, tout[atIdx]!, controlTin);
      } else {
        todo.length = 0;
        todo.push(atIdx);

        for (let seen = 0; todo.length && seen < MAX_ITEM_NODES * 4; seen++) {
          const curIdx = todo.pop()!;
          const cur = nodes[curIdx]!;

          if (curIdx !== controlIdx && !cur.ignored && `${cur.role?.value ?? ""}\u0000${String(cur.name?.value ?? "").trim()}` === key) { hasTwin = true; break; }
          const s = childOffsets[curIdx]!, e = childOffsets[curIdx + 1]!;
          for (let k = s; k < e; k++) todo.push(childTargets[k]!);
        }
      }

      if (hasTwin) { chosen = below; stopped = true; break; }
      const text = scan(atIdx, controlIdx);

      if (text === null) { chosen = below; stopped = true; break; }

      if (text && i + 1 >= Math.max(from, 1)) { chosen = text; stopped = true; break; }
      if (text) below = text;
    }

    const finalText = stopped ? chosen : below;

    if (finalText) out.set(ref, { item, text: finalText });
  }

  return out;
}

function itemTextIn(
  byId: ReadonlyMap<string, AxNodeLite>,
  top: AxNodeLite,
  control: AxNodeLite,
  from: number,
  zeroSize: ReadonlyMap<number, boolean>,
): string {
  const key = `${control.role?.value ?? ""}\u0000${String(control.name?.value ?? "").trim()}`;
  const twinInside = (root: AxNodeLite) => {
    const todo = [root];

    for (let seen = 0; todo.length && seen < MAX_ITEM_NODES * 4; seen++) {
      const node = todo.pop()!;

      if (node !== control && !node.ignored && `${node.role?.value ?? ""}\u0000${String(node.name?.value ?? "").trim()}` === key) return true;

      for (const id of node.childIds ?? []) { const child = byId.get(id); if (child) todo.push(child); }
    }

    return false;
  };
  const path: AxNodeLite[] = [];

  for (let at = control.parentId ? byId.get(control.parentId) : undefined; at && path.length < 64; at = at.parentId ? byId.get(at.parentId) : undefined) {
    path.push(at);

    if (at === top) break;
  }

  if (path.at(-1) !== top || from < 0) return "";
  let below = "";

  for (const [i, at] of path.entries()) {
    if (twinInside(at)) return below;
    const text = scanItem(byId, at, control, zeroSize);

    if (text === null) return below;

    if (text && i + 1 >= Math.max(from, 1)) return text;
    below = text || below;
  }

  return below;
}

export function enclosingItem(nodes: readonly AxNodeLite[], ref: number, isItem: (id: number) => boolean): number | undefined {
  const byId = new Map<string, AxNodeLite>();
  let at: AxNodeLite | undefined;

  for (const n of nodes) { byId.set(n.nodeId, n); if (n.backendDOMNodeId === ref) at = n; }

  for (let hops = 0; at && hops < 64; hops++, at = at.parentId ? byId.get(at.parentId) : undefined) {
    if (at.backendDOMNodeId !== undefined && at.backendDOMNodeId !== ref && isItem(at.backendDOMNodeId)) return at.backendDOMNodeId;
  }

  return undefined;
}
