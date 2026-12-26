import type { Message } from "@earendil-works/pi-ai";
import { RUN_CONTEXT_HEADER, STATE_NOTE_HEADER } from "./context-fit.js";

export interface RequestShape {
  messages: number;
  chars: number;
  sharedMessages: number;
  sharedChars: number;
  byKind: Record<string, number>;
}

function hashText(text: string): number {
  let hash = 0x811c9dc5;

  for (let i = 0; i < text.length; i += 1) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);

  return hash >>> 0;
}

const opening = (message: Message): string => {
  if (typeof message.content === "string") return message.content.slice(0, 80);
  const first = message.content[0];

  return first?.type === "text" ? first.text.slice(0, 80) : "";
};

function kindOf(message: Message): string {
  if (message.role !== "user") return message.role;
  const text = opening(message);

  if (text.startsWith(RUN_CONTEXT_HEADER)) return "run_context";

  return text.startsWith(STATE_NOTE_HEADER) ? "state_note" : "user";
}

interface CachedMessageShape {
  hash: number;
  length: number;
  kind: string;
}

const messageShapeCache = new WeakMap<Message, CachedMessageShape>();

function isShapeImage(value: unknown): value is { type: "image"; data: string } {
  return !!value && typeof value === "object" && "type" in value && (value as { type: unknown }).type === "image" && "data" in value && typeof (value as { data: unknown }).data === "string";
}

function isOmittedShapeKey(key: string): boolean {
  return key === "details" || key === "timestamp" || key === "usage";
}

function hasSpecialShapeNested(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      if (isShapeImage(value[i]) || hasSpecialShapeNested(value[i])) return true;
    }
    return false;
  }
  if (isShapeImage(value)) return true;
  const record = value as Record<string, unknown>;
  for (const key in record) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
    if (isOmittedShapeKey(key) || hasSpecialShapeNested(record[key])) return true;
  }
  return false;
}

function stripValueForShape(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  if (isShapeImage(value)) return `image:${value.data.length}:${value.data.slice(-32)}`;
  if (Array.isArray(value)) return value.map(stripValueForShape);
  const record = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key in record) {
    if (!Object.prototype.hasOwnProperty.call(record, key) || isOmittedShapeKey(key)) continue;
    out[key] = stripValueForShape(record[key]);
  }
  return out;
}

function sentTextFast(message: Message): string {
  const raw = message as unknown as Record<string, unknown>;
  if (message.role === "user" && typeof message.content === "string") {
    const copy: Record<string, unknown> = { ...raw };
    delete copy.details;
    delete copy.timestamp;
    delete copy.usage;
    return JSON.stringify(copy);
  }
  if ((message.role === "user" || message.role === "toolResult") && Array.isArray(message.content)) {
    let hasImage = false;
    let needsFallback = false;
    for (let i = 0; i < message.content.length; i += 1) {
      const part = message.content[i];
      if (isShapeImage(part)) hasImage = true;
      else if (part && typeof part === "object" && ("details" in part || "timestamp" in part || "usage" in part)) { needsFallback = true; break; }
    }
    if (!needsFallback) {
      const copy: Record<string, unknown> = { ...raw };
      delete copy.details;
      delete copy.timestamp;
      delete copy.usage;
      if (hasImage) {
        copy.content = message.content.map(part => (isShapeImage(part) ? `image:${part.data.length}:${part.data.slice(-32)}` : part));
      }
      return JSON.stringify(copy);
    }
  }
  if (message.role === "assistant" && !hasSpecialShapeNested(message.content)) {
    const copy: Record<string, unknown> = { ...raw };
    delete copy.details;
    delete copy.timestamp;
    delete copy.usage;
    return JSON.stringify(copy);
  }
  return JSON.stringify(stripValueForShape(message));
}

function shapeOf(message: Message): CachedMessageShape {
  const cached = messageShapeCache.get(message);
  if (cached) return cached;
  // WHY: avoid JSON.stringify replacer deopt and memoize per immutable Message so repeated request measurements stay O(1) on unchanged prefix.
  const text = sentTextFast(message);
  const entry: CachedMessageShape = { hash: hashText(text), length: text.length, kind: kindOf(message) };
  messageShapeCache.set(message, entry);
  return entry;
}

export class RequestShapeMeter {
  private last: number[] = [];
  private lastPrefix: string | null = null;
  private lastPrefixHash = 0;

  measure(prefix: string, messages: readonly Message[]): RequestShape {
    const prefixHash = prefix === this.lastPrefix ? this.lastPrefixHash : hashText(prefix);
    this.lastPrefix = prefix;
    this.lastPrefixHash = prefixHash;

    const hashes = new Array<number>(messages.length + 1);
    const lengths = new Array<number>(messages.length + 1);
    hashes[0] = prefixHash;
    lengths[0] = prefix.length;

    let chars = prefix.length;
    const byKind: Record<string, number> = {};
    for (let i = 0; i < messages.length; i += 1) {
      const entry = shapeOf(messages[i]!);
      hashes[i + 1] = entry.hash;
      lengths[i + 1] = entry.length;
      chars += entry.length;
      byKind[entry.kind] = (byKind[entry.kind] ?? 0) + entry.length;
    }

    let shared = 0;
    let sharedChars = 0;
    while (shared < hashes.length && hashes[shared] === this.last[shared]) {
      sharedChars += lengths[shared]!;
      shared += 1;
    }
    this.last = hashes;

    return { messages: messages.length, chars, sharedMessages: Math.max(0, shared - 1), sharedChars, byKind };
  }
}
