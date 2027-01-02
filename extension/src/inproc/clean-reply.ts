import { createAssistantMessageEventStream, type AssistantMessage, type AssistantMessageEvent, type AssistantMessageEventStream, type TextContent, type ToolCall } from "@earendil-works/pi-ai";
import { cleanHidden, HiddenCharacterFilter, withoutHidden } from "../../../shared/hidden-characters.js";

type Content = AssistantMessage["content"][number];

function cleanContent(part: Content): Content {
  return part.type === "text" || part.type === "toolCall" ? cleanHidden(part) : part;
}

export function cleanReply(reply: AssistantMessage): AssistantMessage {
  let copy: Content[] | null = null;
  const src = reply.content;
  for (let i = 0; i < src.length; i += 1) {
    const part = src[i]!;
    const next = cleanContent(part);
    if (next !== part && copy === null) copy = src.slice(0, i);
    if (copy !== null) copy.push(next);
  }

  return copy !== null ? { ...reply, content: copy } : reply;
}

class IncrementalText {
  raw = "";
  clean = "";
  private filter = new HiddenCharacterFilter();

  update(nextRaw: string): string {
    if (nextRaw === this.raw) return this.clean;
    if (this.raw.length > 0 && nextRaw.length > this.raw.length && nextRaw.slice(0, this.raw.length) === this.raw) {
      const suffix = nextRaw.slice(this.raw.length);
      const piece = this.filter.push(suffix);
      const out = this.clean.length === this.raw.length && piece === suffix ? nextRaw : this.clean + piece;
      this.raw = nextRaw;
      // WHY: withoutHidden 只删字符从不替换或插入；长度相等时清洗结果必与原串逐字相同，直接归并回原引用保住 === 零拷贝快路径。
      this.clean = out.length === nextRaw.length ? nextRaw : out;
      return this.clean;
    }
    this.filter = new HiddenCharacterFilter();
    const out = this.filter.push(nextRaw);
    this.raw = nextRaw;
    this.clean = out.length === nextRaw.length ? nextRaw : out;
    return this.clean;
  }
}

class StringFieldCache {
  private raw: string | undefined;
  private clean: string | undefined;

  get(value: string | undefined): string | undefined {
    if (value === this.raw) return this.clean;
    this.raw = value;
    this.clean = value === undefined ? undefined : withoutHidden(value);
    return this.clean;
  }
}

// WHY: 对象与数组可能被调用方或供应商原地变异，绝不能按容器引用 === 短路；仅在不可变 string 叶子节点维护增量状态。
type JsonSlot =
  | { kind: "string"; text: IncrementalText }
  | { kind: "array"; items: (JsonSlot | undefined)[] }
  | { kind: "object"; fields: Map<string, JsonSlot> };

function setField(target: Record<string, unknown>, key: string, value: unknown): void {
  if (key === "__proto__") {
    Object.defineProperty(target, key, { value, enumerable: true, configurable: true, writable: true });
  } else {
    target[key] = value;
  }
}

function makeJsonSlot(value: unknown): JsonSlot | undefined {
  if (typeof value === "string") return { kind: "string", text: new IncrementalText() };
  if (!value || typeof value !== "object") return undefined;
  if (Array.isArray(value)) return { kind: "array", items: [] };
  return { kind: "object", fields: new Map() };
}

function cleanJsonInSlot(value: unknown, slot: JsonSlot): unknown {
  if (slot.kind === "string" && typeof value === "string") {
    return slot.text.update(value);
  }
  if (slot.kind === "array" && Array.isArray(value)) {
    const items = slot.items;
    let copy: unknown[] | null = null;
    for (let i = 0; i < value.length; i += 1) {
      const item = value[i];
      let child = items[i];
      let next: unknown;
      if (typeof item === "string") {
        if (child?.kind !== "string") { child = { kind: "string", text: new IncrementalText() }; items[i] = child; }
        next = child.text.update(item);
      } else if (!item || typeof item !== "object") {
        if (child !== undefined) items[i] = undefined;
        next = item;
      } else if (Array.isArray(item)) {
        if (child?.kind !== "array") { child = { kind: "array", items: [] }; items[i] = child; }
        next = cleanJsonInSlot(item, child);
      } else {
        if (child?.kind !== "object") { child = { kind: "object", fields: new Map() }; items[i] = child; }
        next = cleanJsonInSlot(item, child);
      }
      if (next !== item && copy === null) copy = value.slice(0, i);
      if (copy !== null) copy.push(next);
    }
    if (items.length > value.length) items.length = value.length;
    return copy ?? value;
  }
  if (slot.kind === "object" && value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    const fields = slot.fields;
    const keys = Object.keys(record);
    let copy: Record<string, unknown> | null = null;
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i]!;
      const item = record[key];
      let child = fields.get(key);
      let next: unknown;
      if (typeof item === "string") {
        if (child?.kind !== "string") { child = { kind: "string", text: new IncrementalText() }; fields.set(key, child); }
        next = child.text.update(item);
      } else if (!item || typeof item !== "object") {
        if (child !== undefined) fields.delete(key);
        next = item;
      } else if (Array.isArray(item)) {
        if (child?.kind !== "array") { child = { kind: "array", items: [] }; fields.set(key, child); }
        next = cleanJsonInSlot(item, child);
      } else {
        if (child?.kind !== "object") { child = { kind: "object", fields: new Map() }; fields.set(key, child); }
        next = cleanJsonInSlot(item, child);
      }
      if (next !== item && copy === null) {
        copy = {};
        for (let j = 0; j < i; j += 1) {
          const prevKey = keys[j]!;
          setField(copy, prevKey, record[prevKey]);
        }
      }
      if (copy !== null) setField(copy, key, next);
    }
    return copy ?? record;
  }
  return cleanHidden(value);
}

class TextBlockCleaner {
  readonly body = new IncrementalText();
  private readonly sig = new StringFieldCache();

  clean(part: TextContent): TextContent {
    const text = this.body.update(part.text);
    const sig = this.sig.get(part.textSignature);
    if (text === part.text && sig === part.textSignature) return part;
    return sig === part.textSignature ? { ...part, text } : { ...part, text, textSignature: sig };
  }
}

class ToolCallCleaner {
  private readonly id = new StringFieldCache();
  private readonly name = new StringFieldCache();
  private readonly sig = new StringFieldCache();
  private readonly ns = new StringFieldCache();
  private readonly err = new StringFieldCache();
  private argsSlot: JsonSlot | undefined;

  clean(part: ToolCall): ToolCall {
    const id = this.id.get(part.id)!;
    const name = this.name.get(part.name)!;
    const sig = this.sig.get(part.thoughtSignature);
    const ns = this.ns.get(part.namespace);
    const err = this.err.get(part.argumentsError);
    let args: ToolCall["arguments"] = part.arguments;
    if (args && typeof args === "object") {
      if (!this.argsSlot || (Array.isArray(args) ? this.argsSlot.kind !== "array" : this.argsSlot.kind !== "object")) {
        this.argsSlot = makeJsonSlot(args);
      }
      if (this.argsSlot) args = cleanJsonInSlot(args, this.argsSlot) as ToolCall["arguments"];
    } else {
      this.argsSlot = undefined;
    }
    if (id === part.id && name === part.name && sig === part.thoughtSignature && ns === part.namespace && err === part.argumentsError && args === part.arguments) {
      return part;
    }
    return {
      ...part,
      id,
      name,
      arguments: args,
      ...(sig !== part.thoughtSignature ? { thoughtSignature: sig } : {}),
      ...(ns !== part.namespace ? { namespace: ns } : {}),
      ...(err !== part.argumentsError ? { argumentsError: err } : {}),
    };
  }
}

class StreamReplyCleaner {
  private readonly texts = new Map<number, TextBlockCleaner>();
  private readonly tools = new Map<number, ToolCallCleaner>();
  private readonly deltaFilters = new Map<number, HiddenCharacterFilter>();

  private reset(): void {
    this.texts.clear();
    this.tools.clear();
    this.deltaFilters.clear();
  }

  clean(event: AssistantMessageEvent): AssistantMessageEvent {
    if (event.type === "done") {
      const message = cleanReply(event.message);
      return message === event.message ? event : { ...event, message };
    }
    if (event.type === "error") {
      const error = cleanReply(event.error);
      return error === event.error ? event : { ...event, error };
    }
    if (event.type === "start") this.reset();

    const src = event.partial.content;
    let copy: Content[] | null = null;
    let cleanedAtEventIndex: Content | undefined;
    const targetIndex = "contentIndex" in event ? event.contentIndex : -1;
    for (let i = 0; i < src.length; i += 1) {
      const part = src[i]!;
      let cleaned: Content = part;
      if (part.type === "text") {
        let cleaner = this.texts.get(i);
        if (!cleaner) {
          cleaner = new TextBlockCleaner();
          this.texts.set(i, cleaner);
        }
        cleaned = cleaner.clean(part);
      } else if (part.type === "toolCall") {
        let cleaner = this.tools.get(i);
        if (!cleaner) {
          cleaner = new ToolCallCleaner();
          this.tools.set(i, cleaner);
        }
        cleaned = cleaner.clean(part);
      }
      if (i === targetIndex) cleanedAtEventIndex = cleaned;
      if (cleaned !== part && copy === null) copy = src.slice(0, i);
      if (copy !== null) copy.push(cleaned);
    }

    let next: AssistantMessageEvent = copy === null ? event : { ...event, partial: { ...event.partial, content: copy } };

    if (next.type === "text_delta") {
      let filter = this.deltaFilters.get(next.contentIndex);
      if (!filter) {
        filter = new HiddenCharacterFilter();
        this.deltaFilters.set(next.contentIndex, filter);
      }
      const delta = filter.push(next.delta);
      if (delta !== next.delta) next = { ...next, delta };
    } else if (next.type === "text_end") {
      const slot = this.texts.get(next.contentIndex)?.body;
      const content = slot && next.content === slot.raw ? slot.clean : cleanHidden(next.content);
      if (content !== next.content) next = { ...next, content };
    } else if (next.type === "toolcall_end") {
      const rawAtEvent = src[next.contentIndex];
      const toolCall = rawAtEvent === next.toolCall && cleanedAtEventIndex?.type === "toolCall"
        ? cleanedAtEventIndex
        : cleanHidden(next.toolCall);
      if (toolCall !== next.toolCall) next = { ...next, toolCall };
    }

    return next;
  }
}

export function cleanReplyStream(source: AssistantMessageEventStream): AssistantMessageEventStream {
  const out = createAssistantMessageEventStream();
  const cleaner = new StreamReplyCleaner();

  void (async () => {
    for await (const event of source) out.push(cleaner.clean(event));
    out.end();
  })();

  return out;
}
