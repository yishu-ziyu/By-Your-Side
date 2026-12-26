import { createHash } from "node:crypto";
import type { ImageContent, Message, Tool } from "@earendil-works/pi-ai";
import type { TraceRecorder } from "../../shared/run-trace-core.js";
import { RequestShapeMeter } from "./request-shape.js";
import { warmUpSummary } from "./warm-connection.js";

export interface ModelRequestObservation {
  systemPrompt: string;
  tools: readonly Tool[];
  messages: readonly Message[];
  effort?: string;
  promptWarm?: { sinceMs: number; ms: number | null; outcome: string };
  origin?: string;
}

const CHUNK_CHARS = 16_000;

const IMAGE_CACHE_MAX = 64;

const sha256Text = (text: string): string => createHash("sha256").update(text).digest("hex");

type Uint8ArrayWithBase64 = Uint8ArrayConstructor & { fromBase64?: (data: string) => Uint8Array };

function base64Bytes(data: string): Uint8Array {
  if (typeof Buffer === "function") return Buffer.from(data, "base64");
  const fromBase64 = (Uint8Array as Uint8ArrayWithBase64).fromBase64;
  if (typeof fromBase64 === "function") {
    try { return fromBase64(data); } catch {  }
  }
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);

  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);

  return bytes;
}

const IMAGE_FULL_HASH_MAX = 8_192;
const IMAGE_SAMPLE_WINDOWS = 128;

function imageFallbackKey(data: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  let h3 = 0x85ebca6b;
  const mix = (index: number) => {
    const code = data.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 0x01000193);
    h2 = Math.imul((h2 + code) ^ (h2 >>> 13), 0x85ebca6b);
    h3 = Math.imul(h3 ^ (code + index), 0xc2b2ae35);
  };
  if (data.length <= IMAGE_FULL_HASH_MAX) {
    for (let i = 0; i < data.length; i += 1) mix(i);
  } else {
    const edge = 64;
    for (let i = 0; i < edge; i += 1) mix(i);
    for (let i = data.length - edge; i < data.length; i += 1) mix(i);
    const span = data.length - edge * 2;
    const stride = Math.max(4, Math.floor(span / IMAGE_SAMPLE_WINDOWS));
    for (let pos = edge; pos < data.length - edge; pos += stride) {
      const limit = Math.min(pos + 4, data.length - edge);
      for (let j = pos; j < limit; j += 1) mix(j);
    }
  }
  // WHY: numeric hex fingerprint keeps fallback keys tiny without holding a V8 SlicedString reference to multi-MB base64 payloads.
  return `${data.length}:${(h1 >>> 0).toString(16)}:${(h2 >>> 0).toString(16)}:${(h3 >>> 0).toString(16)}`;
}

type ToolSnapshotItem = { name: string; description: string; parameters: unknown };

function isStandardToolShape(tool: Tool): boolean {
  const keys = Object.keys(tool);
  return keys.length === 3 && keys[0] === "name" && keys[1] === "description" && keys[2] === "parameters";
}

function captureToolSnapshot(tools: readonly Tool[]): ToolSnapshotItem[] | null {
  const snapshot = new Array<ToolSnapshotItem>(tools.length);
  for (let i = 0; i < tools.length; i += 1) {
    const tool = tools[i]!;
    if (!isStandardToolShape(tool)) return null;
    snapshot[i] = { name: tool.name, description: tool.description, parameters: tool.parameters };
  }
  return snapshot;
}

type ImagePrint = { sha256: string; bytes: number };
type ImageRef = { sha256: string; mimeType: string; bytes: number };

export class ModelRequestTrace {
  private readonly written = new Set<string>();
  // WHY: WeakMap ties cached image metadata to live ImageContent objects so elided multi-MB base64 screenshots are reclaimed by GC.
  private readonly imageCache = new WeakMap<ImageContent, ImagePrint>();
  private readonly imageFallbackCache = new Map<string, ImagePrint>();
  private readonly shape = new RequestShapeMeter();
  private requestAt = 0;
  private lastSystemPrompt: string | null = null;
  private lastSystemPromptSha256 = "";
  private lastToolsRef: readonly Tool[] | null = null;
  private lastToolsSnapshot: ToolSnapshotItem[] | null = null;
  private lastToolsManifest = "";
  private lastToolsSha256 = "";

  constructor(private readonly record: (...args: Parameters<TraceRecorder["record"]>) => void) {}

  observe(request: ModelRequestObservation): void {
    try {
      this.requestAt = Date.now();
      let systemPromptSha256: string;
      if (request.systemPrompt === this.lastSystemPrompt) {
        systemPromptSha256 = this.lastSystemPromptSha256;
      } else {
        systemPromptSha256 = sha256Text(request.systemPrompt);
        this.lastSystemPrompt = request.systemPrompt;
        this.lastSystemPromptSha256 = systemPromptSha256;
      }

      let toolsSha256: string;
      let manifest: string | null = null;
      if (this.sameTools(request.tools)) {
        toolsSha256 = this.lastToolsSha256;
      } else {
        manifest = JSON.stringify(request.tools);
        toolsSha256 = manifest === this.lastToolsManifest ? this.lastToolsSha256 : sha256Text(manifest);
        this.lastToolsRef = request.tools;
        this.lastToolsSnapshot = captureToolSnapshot(request.tools);
        this.lastToolsManifest = manifest;
        this.lastToolsSha256 = toolsSha256;
      }

      this.writeOnce("system_prompt", systemPromptSha256, request.systemPrompt);
      this.writeOnce("tools_manifest", toolsSha256, manifest ?? this.lastToolsManifest);

      this.record("model_request", {
        systemPromptSha256, systemPromptChars: request.systemPrompt.length,
        toolsSha256, toolCount: request.tools.length, effort: request.effort,
        shape: this.shape.measure(`${systemPromptSha256}${toolsSha256}`, request.messages),
        images: this.images(request.messages),
        warmUp: warmUpSummary(request.origin, this.requestAt),
        ...(request.promptWarm ? { promptWarm: request.promptWarm } : {}),
      });
    } catch {  }
  }

  response(status: number): void {
    try {
      this.record("response_headers", { status, sinceRequestMs: this.requestAt ? Date.now() - this.requestAt : null });
    } catch {  }
  }

  private sameTools(tools: readonly Tool[]): boolean {
    if (this.lastToolsRef === tools) return true;
    const prev = this.lastToolsSnapshot;
    if (!prev || prev.length !== tools.length) return false;
    for (let i = 0; i < tools.length; i += 1) {
      const tool = tools[i]!;
      const before = prev[i]!;
      if (!isStandardToolShape(tool) || tool.name !== before.name || tool.description !== before.description || tool.parameters !== before.parameters) return false;
    }
    return true;
  }

  private writeOnce(type: "system_prompt" | "tools_manifest", sha256: string, text: string): void {
    const key = `${type}:${sha256}`;

    if (this.written.has(key)) return;
    this.written.add(key);
    const total = Math.max(1, Math.ceil(text.length / CHUNK_CHARS));

    for (let index = 0; index < total; index += 1) {
      this.record(type, { sha256, index, total, chars: text.length, text: text.slice(index * CHUNK_CHARS, (index + 1) * CHUNK_CHARS) });
    }
  }

  private images(messages: ModelRequestObservation["messages"]): ImageRef[] {
    const images: ImageRef[] = [];

    for (const message of messages) {
      if (message.role === "assistant" || !Array.isArray(message.content)) continue;

      for (const part of message.content) {
        if (part.type !== "image") continue;
        let print = this.imageCache.get(part);

        if (!print) {
          const fallbackKey = imageFallbackKey(part.data);
          print = this.imageFallbackCache.get(fallbackKey);

          if (!print) {
            const bytes = base64Bytes(part.data);
            print = { sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length };

            if (this.imageFallbackCache.size >= IMAGE_CACHE_MAX) this.imageFallbackCache.delete(this.imageFallbackCache.keys().next().value!);
            this.imageFallbackCache.set(fallbackKey, print);
          }

          this.imageCache.set(part, print);
        }

        images.push({ sha256: print.sha256, mimeType: part.mimeType, bytes: print.bytes });
      }
    }

    return images;
  }
}
