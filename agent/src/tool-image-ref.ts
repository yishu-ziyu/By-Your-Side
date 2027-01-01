import { createHash } from "node:crypto";
import type { ImageContent, Message, TextContent, ToolResultMessage } from "@earendil-works/pi-ai";

export const EXTERNAL_TOOL_IMAGE_MIN_CHARS = 32_768;
export const TOOL_IMAGE_REF_PREFIX = "[tool-image-ref:";
export const TOOL_IMAGE_REF_SUFFIX = "]";
export const TOOL_IMAGE_URI_PREFIX = "artifact://tool-image/";

const UNAVAILABLE_TOOL_IMAGE_TEXT = "[Earlier tool image is no longer available in local storage. Capture the page again if needed.]";
const KEY_RE = /^[a-f0-9]{16,64}$/;

export interface ToolImageBlob {
  data: string;
  mimeType: string;
}

export interface ToolImageStore {
  put(key: string, image: ToolImageBlob): Promise<void>;
  get(key: string): Promise<ToolImageBlob | null>;
  delete?(key: string): Promise<void>;
}

export interface ToolImageRef {
  uri: string;
  key: string;
  mimeType: string;
  bytes: number;
}

export function base64DecodedBytes(data: string): number {
  let len = data.length;
  while (len > 0 && data.charCodeAt(len - 1) === 61) len -= 1;
  return Math.floor((len * 3) / 4);
}

export function formatToolImageRef(ref: ToolImageRef): TextContent {
  return { type: "text", text: `${TOOL_IMAGE_REF_PREFIX}${JSON.stringify(ref)}${TOOL_IMAGE_REF_SUFFIX}` };
}

export function parseToolImageRef(part: unknown): ToolImageRef | null {
  if (!part || typeof part !== "object" || !("type" in part) || (part as { type: unknown }).type !== "text") return null;
  const text = (part as { text?: unknown }).text;
  if (typeof text !== "string" || !text.startsWith(TOOL_IMAGE_REF_PREFIX) || !text.endsWith(TOOL_IMAGE_REF_SUFFIX)) return null;
  try {
    const parsed = JSON.parse(text.slice(TOOL_IMAGE_REF_PREFIX.length, -TOOL_IMAGE_REF_SUFFIX.length)) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return null;
    if (typeof parsed.uri !== "string" || !parsed.uri.startsWith(TOOL_IMAGE_URI_PREFIX)) return null;
    if (typeof parsed.key !== "string" || !KEY_RE.test(parsed.key)) return null;
    if (typeof parsed.mimeType !== "string" || !parsed.mimeType.startsWith("image/")) return null;
    if (typeof parsed.bytes !== "number" || !Number.isFinite(parsed.bytes) || parsed.bytes < 0) return null;
    return { uri: parsed.uri, key: parsed.key, mimeType: parsed.mimeType, bytes: parsed.bytes };
  } catch {
    return null;
  }
}

export function isToolImageRefPart(part: unknown): boolean {
  return parseToolImageRef(part) !== null;
}

export function hasToolImageRef(content: unknown): boolean {
  return Array.isArray(content) && content.some(part => isToolImageRefPart(part));
}

export function collectToolImageKeys(messages: readonly { role?: string; content?: unknown }[]): Set<string> {
  const keys = new Set<string>();
  for (const message of messages) {
    if (message.role !== "toolResult" || !Array.isArray(message.content)) continue;
    for (const part of message.content) {
      const ref = parseToolImageRef(part);
      if (ref) keys.add(ref.key);
    }
  }
  return keys;
}

export async function externalizeToolImages(
  parts: readonly (TextContent | ImageContent)[],
  store: ToolImageStore,
  options?: { minChars?: number },
): Promise<(TextContent | ImageContent)[]> {
  const minChars = options?.minChars ?? EXTERNAL_TOOL_IMAGE_MIN_CHARS;
  let changed = false;
  const out = new Array<TextContent | ImageContent>(parts.length);
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]!;
    if (part.type !== "image" || part.data.length <= minChars) {
      out[i] = part;
      continue;
    }
    const key = createHash("sha256").update(part.mimeType).update("\0").update(part.data).digest("hex");
    try {
      await store.put(key, { data: part.data, mimeType: part.mimeType });
      out[i] = formatToolImageRef({
        uri: `${TOOL_IMAGE_URI_PREFIX}${key}`,
        key,
        mimeType: part.mimeType,
        bytes: base64DecodedBytes(part.data),
      });
      changed = true;
    } catch (error) {
      // WHY: 外置图片写入失败时退回内联保存，确保当前工具调用结果不丢失也不中断主流程。
      console.error("[sideagent] 外置工具图片写入失败，退回内联：", error);
      out[i] = part;
    }
  }
  return changed ? out : [...parts];
}

export async function externalizeMessagesToolImages<T extends Message>(
  messages: readonly T[],
  store: ToolImageStore,
  options?: { minChars?: number },
): Promise<T[]> {
  const out = new Array<T>(messages.length);
  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i]!;
    if (message.role !== "toolResult") {
      out[i] = message;
      continue;
    }
    const toolResult = message as ToolResultMessage;
    const minChars = options?.minChars ?? EXTERNAL_TOOL_IMAGE_MIN_CHARS;
    if (!toolResult.content.some(part => part.type === "image" && part.data.length > minChars)) {
      out[i] = message;
      continue;
    }
    const content = await externalizeToolImages(toolResult.content, store, options);
    out[i] = { ...toolResult, content } as unknown as T;
  }
  return out;
}

async function loadImageCached(
  key: string,
  store: ToolImageStore,
  cache: Map<string, Promise<ToolImageBlob | null>>,
): Promise<ToolImageBlob | null> {
  let pending = cache.get(key);
  if (!pending) {
    pending = store.get(key).catch(() => null);
    cache.set(key, pending);
  }
  return pending;
}

export async function hydrateContentParts(
  parts: readonly (TextContent | ImageContent)[],
  store: ToolImageStore,
  cache = new Map<string, Promise<ToolImageBlob | null>>(),
): Promise<(TextContent | ImageContent)[]> {
  if (!hasToolImageRef(parts)) return [...parts];
  const out = new Array<TextContent | ImageContent>(parts.length);
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]!;
    const ref = parseToolImageRef(part);
    if (!ref) {
      out[i] = part;
      continue;
    }
    const loaded = await loadImageCached(ref.key, store, cache);
    out[i] = loaded && loaded.data.length > 0
      ? { type: "image", data: loaded.data, mimeType: loaded.mimeType || ref.mimeType }
      : { type: "text", text: UNAVAILABLE_TOOL_IMAGE_TEXT };
  }
  return out;
}

export async function hydrateToolImages<T extends Message>(
  messages: readonly T[],
  store: ToolImageStore | undefined,
): Promise<T[]> {
  if (!store || !messages.some(message => message.role === "toolResult" && hasToolImageRef(message.content))) {
    return messages as T[];
  }
  const cache = new Map<string, Promise<ToolImageBlob | null>>();
  const out = new Array<T>(messages.length);
  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i]!;
    if (message.role !== "toolResult" || !hasToolImageRef(message.content)) {
      out[i] = message;
      continue;
    }
    const toolResult = message as ToolResultMessage;
    const content = await hydrateContentParts(toolResult.content, store, cache);
    out[i] = { ...toolResult, content } as unknown as T;
  }
  return out;
}
