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
// WHY: a WeakRef keeps its target alive through the current job. Large screenshots only use the object-keyed cache.
const IMAGE_FALLBACK_MAX_CHARS = 128 * 1024;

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

type ImagePrint = { data: string; sha256: string; bytes: number };
type ImageRef = { sha256: string; mimeType: string; bytes: number };

export class ModelRequestTrace {
  private readonly written = new Set<string>();
  // WHY: WeakMap ties cached image metadata to live ImageContent objects so elided multi-MB base64 screenshots are reclaimed by GC.
  private readonly imageCache = new WeakMap<ImageContent, ImagePrint>();
  private readonly imageFallbackCache = new Map<string, WeakRef<ImagePrint>>();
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

        if (print?.data !== part.data) {
          // WHY: only full equality permits reuse. Weak references let the image go when its last message is released.
          const key = String(part.data.length);
          print = this.imageFallbackCache.get(key)?.deref();
          if (print?.data !== part.data) {
            const bytes = base64Bytes(part.data);
            print = { data: part.data, sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length };
            if (part.data.length <= IMAGE_FALLBACK_MAX_CHARS) {
              if (this.imageFallbackCache.size >= IMAGE_CACHE_MAX) this.imageFallbackCache.delete(this.imageFallbackCache.keys().next().value!);
              this.imageFallbackCache.set(key, new WeakRef(print));
            }
          }
          this.imageCache.set(part, print);
        }

        images.push({ sha256: print.sha256, mimeType: part.mimeType, bytes: print.bytes });
      }
    }

    return images;
  }
}
