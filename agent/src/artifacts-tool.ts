import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import type { AgentUiEvent } from "../../shared/protocol.js";
import { ANSWER_UI_GUIDE } from "./answer-ui-guide.js";
import { ANSWER_FORM_GUIDE, MINI_APP_GUIDE } from "./answer-guides.js";
import { defineTool } from "./define-tool.js";

const ARTIFACT_MAX_CHARS = 256_000;

const IMAGE_ARTIFACT_MAX_CHARS = 8_000_000;

// WHY: 元数据索引常驻内存，图片等大体积正文落盘后立即释放，只在模型显式读取时按需回读 IDB；总字符配额仍按元数据计数限制单会话容量。
const CONVERSATION_MAX_CHARS = 128_000_000;

const CONVERSATION_MAX_FILES = 500;

const TEXT_CACHE_MAX = 8;

const FILENAME = /^[^/\\:*?"<>|.][^/\\:*?"<>|]{0,99}\.[A-Za-z0-9]{1,8}$/;

export interface RenderImageRequest {
  content: string;
  width?: number;
  height?: number;
  scale?: number;
}

export interface RenderImageResult {
  base64: string;
  width: number;
  height: number;
  bytes: number;
}

export type ImageRenderer = (request: RenderImageRequest) => Promise<RenderImageResult>;

export interface SaveImageOptions {
  filename?: string;
  deliver?: boolean;
}

export type ArtifactMeta = {
  filename: string;
  encoding?: "base64";
  mimeType?: string;
  bytes?: number;
  chars?: number;
  lines?: number;
  shown?: boolean;
  thumbnail?: string;
};

export type ArtifactData = ArtifactMeta & { content?: string };

export interface ArtifactStore {
  get(filename: string): string | undefined;
  read?(filename: string): Promise<string | undefined>;
  has?(filename: string): boolean;
  meta?(filename: string): ArtifactMeta | undefined;
  isImage(filename: string): boolean;
  names(): string[];
  save(filename: string, content: string, deliver?: boolean): { overwritten: boolean; shown: boolean };
  saveImage(base64: string, options?: SaveImageOptions): { filename: string; overwritten: boolean; shown: boolean };
  delete(filename: string): boolean;
  flush?(): Promise<void>;
}

export function assertArtifactFilename(filename: string): void {
  if (!FILENAME.test(filename)) throw new Error(`文件名无效：${JSON.stringify(filename)}。只用一层文件名并带扩展名，例如 products.csv。`);
}

export interface ArtifactPersistence {
  load(): Promise<ArtifactData[]>;
  read?(filename: string): Promise<ArtifactData | undefined>;
  save(item: ArtifactMeta & { content: string }): Promise<ArtifactMeta | void>;
  delete(filename: string): Promise<void>;
}

function estimateBytes(content: string, encoding?: "base64"): number {
  if (encoding === "base64") {
    const pad = content.endsWith("==") ? 2 : content.endsWith("=") ? 1 : 0;

    return Math.max(0, Math.floor((content.length * 3) / 4) - pad);
  }

  return new TextEncoder().encode(content).length;
}

function countLines(content: string): number {
  return content.split("\n").length - (content.endsWith("\n") ? 1 : 0);
}

export function createArtifactStore(emit: (event: AgentUiEvent, runId?: string | null) => void, persistence?: ArtifactPersistence, initial: ArtifactData[] = [], currentRun?: () => string | null): ArtifactStore {
  type IndexEntry = { chars: number; bytes: number; lines: number; encoding?: "base64"; mimeType?: string; shown: boolean; thumbnail?: string };
  const externalStore = Boolean(persistence?.read);
  const index = new Map<string, IndexEntry>();
  const cache = new Map<string, string>();
  const pending = new Map<string, string>();

  const cacheText = (filename: string, content: string) => {
    if (!externalStore) {
      cache.set(filename, content);
      return;
    }
    cache.delete(filename);
    cache.set(filename, content);
    while (cache.size > TEXT_CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  };

  for (const item of initial) {
    const isImg = item.encoding === "base64";
    const chars = item.chars ?? item.content?.length ?? (item.bytes !== undefined && isImg ? Math.ceil(item.bytes / 3) * 4 : 0);
    const bytes = item.bytes ?? (item.content !== undefined ? estimateBytes(item.content, item.encoding) : 0);
    const lines = item.lines ?? (!isImg && item.content !== undefined ? countLines(item.content) : 0);
    index.set(item.filename, {
      chars,
      bytes,
      lines,
      ...(isImg ? { encoding: "base64" } : {}),
      ...(item.mimeType ? { mimeType: item.mimeType } : {}),
      shown: item.shown !== false,
      ...(item.thumbnail ? { thumbnail: item.thumbnail } : {}),
    });
    if (item.content !== undefined && !externalStore) cache.set(item.filename, item.content);
  }

  // WHY: files saved before this limit stay readable, replaceable and deletable; only growth is refused.
  const putMeta = (filename: string, content: string, encoding?: "base64", deliver?: boolean): { overwritten: boolean; entry: IndexEntry } => {
    const before = index.get(filename);
    const growth = content.length - (before?.chars ?? 0);
    let used = 0;
    for (const saved of index.values()) used += saved.chars;
    const problem = before === undefined && index.size >= CONVERSATION_MAX_FILES ? `本会话已有 ${index.size} 个文件，上限 ${CONVERSATION_MAX_FILES} 个`
      : growth > 0 && used + growth > CONVERSATION_MAX_CHARS ? `本会话的文件已有 ${used} 字符，存下后共 ${used + growth} 字符，上限 ${CONVERSATION_MAX_CHARS}` : "";

    if (problem) {
      const working = [...index.entries()].filter(([name, entry]) => name !== filename && !entry.shown)
        .sort(([, a], [, b]) => b.chars - a.chars).slice(0, 5).map(([name]) => name);

      throw new Error(`${filename} 没有保存：${problem}。已有文件都没有变。${working.length ? `可以先删掉不再需要的工作文件，例如 ${working.join("、")}。` : ""}不要为腾地方删除已交给用户的文件；放不下就告诉用户，请他在新会话里继续。`);
    }

    const shown = deliver === true || Boolean(before?.shown);
    const entry: IndexEntry = {
      chars: content.length,
      bytes: estimateBytes(content, encoding),
      lines: encoding === "base64" ? 0 : countLines(content),
      ...(encoding ? { encoding } : {}),
      shown,
    };
    index.set(filename, entry);

    return { overwritten: before !== undefined, entry };
  };

  let tail: Promise<void> = Promise.resolve();
  // WHY: one failed write must not lose the file or hold back later saves and clicks: it is reported once and written again at the next chance.
  const unsaved = new Map<string, () => Promise<void>>();
  let failure: unknown;

  const publish = (filename: string, action: "saved" | "deleted", payload: { content?: string; entry?: IndexEntry }, visible = true) => {
    if (!persistence) {
      if (!visible) return;
      if (action === "deleted") emit({ kind: "artifact", action: "deleted", filename });
      else {
        const entry = payload.entry!;
        emit({
          kind: "artifact",
          action: "saved",
          filename,
          content: payload.content,
          ...(entry.encoding ? { encoding: entry.encoding } : {}),
          bytes: entry.bytes,
          chars: entry.chars,
          lines: entry.lines,
        });
      }

      return;
    }

    const runId = currentRun?.();
    const write = async (): Promise<void> => {
      if (action === "deleted") {
        await persistence.delete(filename);
        if (visible) emit({ kind: "artifact", action: "deleted", filename }, runId);
        return;
      }

      const entry = payload.entry!;
      const content = payload.content!;
      const item: ArtifactMeta & { content: string } = {
        filename,
        content,
        shown: visible,
        bytes: entry.bytes,
        chars: entry.chars,
        lines: entry.lines,
        ...(entry.encoding ? { encoding: entry.encoding } : {}),
      };
      const persisted = await persistence.save(item);
      const current = index.get(filename);
      if (persisted && current === entry) {
        if (persisted.bytes !== undefined) current.bytes = persisted.bytes;
        if (persisted.thumbnail) current.thumbnail = persisted.thumbnail;
        if (persisted.mimeType) current.mimeType = persisted.mimeType;
      }
      // WHY: 图片正文落盘进 IDB Blob 后立刻从堆中释放，广播只带元数据与微缩略图，避免数 MB Base64 经 IPC 克隆并在内存常驻。
      if (externalStore && pending.get(filename) === content) {
        pending.delete(filename);
        if (entry.encoding !== "base64") cacheText(filename, content);
      }

      if (visible) {
        const meta = current === entry ? current : entry;
        emit({
          kind: "artifact",
          action: "saved",
          filename,
          ...(meta.encoding ? { encoding: meta.encoding } : {}),
          bytes: meta.bytes,
          chars: meta.chars,
          lines: meta.lines,
          ...(meta.thumbnail ? { thumbnail: meta.thumbnail } : {}),
        }, runId);
      }
    };

    unsaved.set(filename, write);
    tail = tail.then(() => writeUnsaved(filename, write)).catch(error => { failure = error; });
  };

  const writeUnsaved = async (filename: string, write: () => Promise<void>): Promise<void> => {
    if (unsaved.get(filename) !== write) return;
    await write();
    if (unsaved.get(filename) === write) unsaved.delete(filename);
  };

  const pad = (n: number) => String(n).padStart(2, "0");

  const metaOf = (filename: string): ArtifactMeta | undefined => {
    const entry = index.get(filename);
    if (!entry) return undefined;

    return {
      filename,
      bytes: entry.bytes,
      chars: entry.chars,
      lines: entry.lines,
      shown: entry.shown,
      ...(entry.encoding ? { encoding: entry.encoding } : {}),
      ...(entry.mimeType ? { mimeType: entry.mimeType } : {}),
      ...(entry.thumbnail ? { thumbnail: entry.thumbnail } : {}),
    };
  };

  return {
    flush: async () => {
      await tail;

      if (failure !== undefined) {
        const error = failure;
        failure = undefined;
        throw error;
      }

      if (!unsaved.size) return;
      tail = tail.then(async () => { for (const [filename, write] of [...unsaved]) await writeUnsaved(filename, write).catch(() => {}); });
      await tail;
    },
    get: filename => pending.get(filename) ?? cache.get(filename),
    async read(filename) {
      const local = pending.get(filename) ?? cache.get(filename);
      if (local !== undefined) return local;
      if (!index.has(filename) || !persistence?.read) return undefined;
      const loaded = await persistence.read(filename);
      if (!loaded || loaded.content === undefined) return undefined;
      if (loaded.encoding !== "base64") cacheText(filename, loaded.content);

      return loaded.content;
    },
    has: filename => index.has(filename),
    meta: metaOf,
    isImage: filename => index.get(filename)?.encoding === "base64",
    names: () => [...index.keys()],
    save(filename, content, deliver) {
      // WHY: 文件在封闭预览里运行，没有 bys.page；存下去用户拿到的是一个打不开页面的工具，而回答还会说它能用。
      if (/\.(html|htm)$/i.test(filename) && /\bbys\.page\b/.test(content)) throw new Error("没有保存：bys.page 只在回答里的 <app> 小程序中可用，文件里用不了。请把这段 HTML 放进 <app title=\"名字\">…</app> 直接写在回答里，不要存成文件。");
      assertArtifactFilename(filename);

      if (content.length > ARTIFACT_MAX_CHARS) throw new Error(`文件过大（${content.length} 字符，上限 ${ARTIFACT_MAX_CHARS}），未保存。请拆成多个文件或精简内容。`);
      const { overwritten, entry } = putMeta(filename, content, undefined, deliver);
      if (externalStore) pending.set(filename, content);
      else cacheText(filename, content);

      publish(filename, "saved", { content, entry }, entry.shown);

      return { overwritten, shown: entry.shown };
    },
    saveImage(base64, opts = { deliver: true }) {
      if (!base64) throw new Error("图片内容是空的，未保存。");

      if (base64.length > IMAGE_ARTIFACT_MAX_CHARS) throw new Error(`图片过大（${base64.length} 字符，上限 ${IMAGE_ARTIFACT_MAX_CHARS}），未保存。请缩小画布尺寸或拆分内容。`);
      let filename: string;

      if (opts.filename !== undefined) {
        filename = opts.filename.trim();
        assertArtifactFilename(filename);
        if (!/\.png$/i.test(filename)) throw new Error(`图片文件名必须以 .png 结尾：${JSON.stringify(filename)}。`);
      } else {
        const at = new Date();
        const stem = `截图-${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}`;
        filename = `${stem}.png`;

        for (let n = 2; index.has(filename); n += 1) filename = `${stem}-${n}.png`;
      }

      const { overwritten, entry } = putMeta(filename, base64, "base64", opts.deliver === true);
      if (externalStore) {
        cache.delete(filename);
        pending.set(filename, base64);
      } else {
        cache.set(filename, base64);
      }
      publish(filename, "saved", { content: base64, entry }, entry.shown);

      return { filename, overwritten, shown: entry.shown };
    },
    delete(filename) {
      const removed = index.get(filename);
      if (!removed) return false;
      index.delete(filename);
      cache.delete(filename);
      pending.delete(filename);
      publish(filename, "deleted", {}, removed.shown);

      return true;
    },
  };
}

export type SavedFileReceipt = { filename: string; chars: number; lines: number; overwritten: boolean; shown: boolean };

const SAVE_FILE_PARAMS = Type.Object({ filename: Type.String(), content: Type.String({ minLength: 1 }), deliver: Type.Optional(Type.Boolean()) });

export type SaveFileParams = Static<typeof SAVE_FILE_PARAMS>;

export function isSaveFileParams(value: unknown): value is SaveFileParams {
  return Check(SAVE_FILE_PARAMS, value);
}

export function rejectSaveFileParams(): never {
  throw new Error("INVALID_ARGUMENT: saveFile 需要 {filename: 字符串, content: 非空字符串, deliver?: 布尔}；表格或对象先在程序里拼成 CSV/JSON 文本，空内容不保存。");
}

export function saveFileFromProgram(store: ArtifactStore, params: SaveFileParams): SavedFileReceipt {
  const filename = params.filename.trim();
  const { content } = params;
  const { overwritten, shown } = store.save(filename, content, params.deliver === true);
  const lines = content.split("\n").length - (content.endsWith("\n") ? 1 : 0);

  return { filename, chars: content.length, lines, overwritten, shown };
}

export type RenderedImageReceipt = { filename: string; width: number; height: number; bytes: number; overwritten: boolean; shown: boolean };

const RENDER_IMAGE_PARAMS = Type.Object({
  filename: Type.String(),
  content: Type.String({ minLength: 1 }),
  width: Type.Optional(Type.Number()),
  height: Type.Optional(Type.Number()),
  scale: Type.Optional(Type.Number()),
  deliver: Type.Optional(Type.Boolean()),
});

export type RenderImageParams = Static<typeof RENDER_IMAGE_PARAMS>;

export function isRenderImageParams(value: unknown): value is RenderImageParams {
  return Check(RENDER_IMAGE_PARAMS, value);
}

export function rejectRenderImageParams(): never {
  throw new Error("INVALID_ARGUMENT: renderImage 需要 {filename: 'xxx.png', content: 非空 HTML 或 SVG 字符串, width?: 数字, height?: 数字, scale?: 1–2, deliver?: 布尔}。");
}

export async function renderImageFromProgram(store: ArtifactStore, render: ImageRenderer, params: RenderImageParams): Promise<RenderedImageReceipt> {
  const rendered = await renderAndStoreImage(store, render, params);

  return rendered.receipt;
}

async function renderAndStoreImage(
  store: ArtifactStore,
  render: ImageRenderer,
  params: RenderImageParams,
): Promise<{ receipt: RenderedImageReceipt; base64: string }> {
  const filename = params.filename.trim();
  assertArtifactFilename(filename);
  if (!/\.png$/i.test(filename)) throw new Error(`图片文件名必须以 .png 结尾：${JSON.stringify(filename)}。`);
  const rendered = await render({
    content: params.content,
    ...(params.width !== undefined ? { width: params.width } : {}),
    ...(params.height !== undefined ? { height: params.height } : {}),
    ...(params.scale !== undefined ? { scale: params.scale } : {}),
  });
  const { overwritten, shown } = store.saveImage(rendered.base64, { filename, deliver: params.deliver === true });

  return {
    receipt: { filename, width: rendered.width, height: rendered.height, bytes: rendered.bytes, overwritten, shown },
    base64: rendered.base64,
  };
}

type ArtifactsToolOptions = {
  store: ArtifactStore;
  renderImage?: ImageRenderer;
  modelSeesImages?: () => boolean;
};

type Command = "create" | "update" | "rewrite" | "get" | "delete" | "render";

export function createAnswerUiGuideTool(miniApps: () => Promise<boolean> = async () => false): ToolDefinition {
  return defineTool({
    name: "answer_ui_guide",
    label: "Interface language",
    description: "Read the full guide before writing an interactive answer: <ui> for maps, charts, checklists and diagrams; <app> for games, simulations or tools that read the current page or video. It returns syntax and the page-tool contract when apps are enabled. Plain answers need no guide.",
    parameters: Type.Object({}),
    execute: async () => ({ content: [{ type: "text", text: ANSWER_UI_GUIDE + (await miniApps().catch(() => false) ? ANSWER_FORM_GUIDE + MINI_APP_GUIDE : "") }], details: {} }),
  });
}

export function createArtifactsTool(opts: ArtifactsToolOptions): ToolDefinition {
  const { store } = opts;
  const names = store.names;

  const listed = () => (names().length ? `现有文件：${names().join("、")}` : "本会话还没有文件。");

  const save = (filename: string, content: string, verb: string, deliver: boolean) => {
    const { shown } = store.save(filename, content, deliver);

    return shown ? `${verb} ${filename}（${content.length} 字符），侧栏已显示文件卡片，用户可点击${/\.(html|htm)$/i.test(filename) ? "交互预览、打开或下载" : "下载"}。`
      : `${verb} ${filename}（${content.length} 字符）。这是工作文件：用户看不到，侧栏没有卡片。要交给用户时用 rewrite 再存一次并带 deliver: true。`;
  };

  const renderHint = opts.renderImage
    ? " For visual cards, posters, whiteboard notes, diagrams, or slides that the user expects as images: use command \"render\" with a .png filename and compact offline HTML+CSS or SVG (defaults 1080×1350; zero scripts, zero network requests — inline CSS/SVG only). When you can view images, render returns the rendered PNG so you can inspect Card 1 visually before generating the rest; for a multi-card series (3+ cards), write ONE template function + compact JSON array and call browser.renderImage inside browser_run instead of repeating HTML/CSS boilerplate."
    : "";

  const readStored = async (name: string): Promise<string | undefined> => (store.read ? store.read(name) : store.get(name));
  const exists = (name: string): boolean => (store.has ? store.has(name) : store.get(name) !== undefined);

  const executeRender = async (
    filename: string,
    params: { source?: string; content?: string; width?: number; height?: number; scale?: number; deliver?: boolean },
  ) => {
    if (!opts.renderImage) throw new Error("当前会话不支持图片渲染。");
    if (!/\.png$/i.test(filename)) throw new Error(`render 的目标文件名必须以 .png 结尾：${JSON.stringify(filename)}。`);
    let markup = typeof params.content === "string" && params.content.trim() ? params.content : undefined;

    if (!markup && typeof params.source === "string" && params.source.trim()) {
      const sourceName = params.source.trim();
      if (store.isImage(sourceName)) throw new Error(`${sourceName} 已经是图片，不能作为 render 的源文档。`);
      const saved = await readStored(sourceName);
      if (saved === undefined) throw new Error(`找不到源文档 ${sourceName}。${listed()}`);
      markup = saved;
    }
    if (!markup) throw new Error("render 需要 content（HTML 或 SVG 代码）或 source（已保存的 .html/.svg 文件名）。");
    const { receipt: rendered, base64 } = await renderAndStoreImage(store, opts.renderImage, { ...params, filename, content: markup });
    await store.flush?.();
    const kb = Math.max(1, Math.round(rendered.bytes / 1024));
    const note = rendered.shown
      ? "侧栏已显示图片卡片，用户可查看大图和下载。"
      : "当前为工作图片（用户看不到）；确认效果后带 deliver: true 再渲染即可交付。";
    const summary = `${rendered.overwritten ? "已重新渲染" : "已渲染"} ${filename}（${rendered.width}×${rendered.height}，${kb} KB）。${note}`;

    return {
      content: opts.modelSeesImages?.()
        ? [{ type: "text" as const, text: summary }, { type: "image" as const, data: base64, mimeType: "image/png" }]
        : [{ type: "text" as const, text: summary }],
      details: rendered,
    };
  };

  return defineTool({
    name: "artifacts",
    label: "Files for the user",
    description:
      "Create text files the user can download from the side panel: .csv, .md, .txt, .json, .html, .svg, .js, .css" +
      (opts.renderImage ? ", or render HTML/SVG directly to .png image cards with command \"render\"." : ".") +
      " Use it when the user asks for a file, an export, a document, a table to download, or a small standalone tool that needs nothing from the open page, and set deliver: true on that save: only then the file appears as a card with download/open buttons. Without deliver the file is a working file (for example one you will upload with upload_file): saved and readable here, but the user does not see it. Files are sealed: they cannot read the open page or its captions or control its video, so do not promise that. An HTML card also has an opt-in in-conversation interactive preview in an isolated sandbox. HTML files run offline: external scripts, stylesheets, fonts, images and network requests are blocked, so inline all CSS and JavaScript, draw charts with inline SVG or canvas, and embed images as data: URLs. A clickable choice inside HTML may call window.parent.postMessage({sideagentResultChoice:1,label:'Route B'}, '*'); this only offers the user a button to put that text in their unsent input draft and never executes a browser action. Never claim a choice has been submitted until the user actually sends it. Commands: create (filename + content; fails if it exists), update (replace old_str with new_str; preferred for small edits), rewrite (replace the whole content), get (read it back), delete" +
      (opts.renderImage ? ", render (rasterize offline HTML/CSS or SVG from content or an existing source file into a .png image; overwrites if filename exists)." : ".") +
      renderHint +
      " Files live only in this conversation. For CSV include a header row. Do not retype large data you already obtained with tools (page or API extraction longer than a few thousand characters): build the file inside browser_run with browser.saveFile({filename, content}) instead; pass deliver: true there too when the user asked for the file; it lands in this same file list, and you can get or update it here afterwards. Binary formats (pdf, docx, xlsx) are not supported.",
    parameters: Type.Object({
      command: Type.Unsafe<Command>(Type.String({ description: opts.renderImage ? "create, update, rewrite, get, delete or render" : "create, update, rewrite, get or delete" })),
      filename: Type.String({ description: "File name with extension, no folders, e.g. products.csv or card-01.png" }),
      content: Type.Optional(Type.String({ description: "Full file content, for create, rewrite, or inline HTML/SVG for render" })),
      ...(opts.renderImage ? {
        source: Type.Optional(Type.String({ description: "For render: existing .html or .svg filename in this conversation to render instead of passing content" })),
        width: Type.Optional(Type.Number({ description: "For render: canvas width in pixels (32–2400; defaults to 1080 or intrinsic SVG width)" })),
        height: Type.Optional(Type.Number({ description: "For render: canvas height in pixels (32–2400; defaults to 1350 or intrinsic SVG height)" })),
        scale: Type.Optional(Type.Number({ description: "For render: pixel scale factor (1–2, default 1)" })),
      } : {}),
      old_str: Type.Optional(Type.String({ description: "Exact text to replace, for update" })),
      new_str: Type.Optional(Type.String({ description: "Replacement text, for update" })),
      deliver: Type.Optional(Type.Boolean({ description: "true only when this file is what the user asked for (a file, image card, export, download, table or tool to keep); it then shows as a card. Omit it for working files (e.g. a file you will upload with upload_file, or a draft image you want to inspect first)." })),
    }),
    execute: async (_id, params) => {
      const filename = String(params.filename ?? "").trim();

      assertArtifactFilename(filename);

      if (params.command === "render") {
        return executeRender(filename, params as { source?: string; content?: string; width?: number; height?: number; scale?: number; deliver?: boolean });
      }

      if (store.isImage(filename) && params.command !== "delete" && params.command !== "create") {
        if (params.command === "get") {
          const base64 = opts.modelSeesImages?.() ? await readStored(filename) : undefined;
          const msg = `${filename} 是图片文件，已在会话中保存；图片内容不能当文字读取。`;
          return {
            content: base64 && opts.modelSeesImages?.()
              ? [{ type: "text" as const, text: msg }, { type: "image" as const, data: base64, mimeType: "image/png" }]
              : [{ type: "text" as const, text: msg }],
            details: undefined,
          };
        }
        throw new Error(`${filename} 是图片文件，不能用 ${String(params.command)} 修改；需要更新请用 render 重新渲染。`);
      }

      let text: string;

      switch (params.command) {
        case "create":
          if (exists(filename)) throw new Error(`${filename} 已存在；改动用 update 或 rewrite。`);

          if (!params.content) throw new Error("create 需要 content。");
          text = save(filename, params.content, "已创建", params.deliver === true);
          break;
        case "update": {
          const existing = await readStored(filename);
          if (existing === undefined) throw new Error(`找不到 ${filename}。${listed()}`);

          if (!params.old_str || params.new_str === undefined) throw new Error("update 需要 old_str 和 new_str。");

          if (!existing.includes(params.old_str)) throw new Error(`${filename} 里找不到要替换的文字。当前全文：\n\n${existing}`);
          text = save(filename, existing.replace(params.old_str, () => params.new_str!), "已修改", params.deliver === true);
          break;
        }
        case "rewrite":
          if (!exists(filename)) throw new Error(`找不到 ${filename}。${listed()}`);

          if (!params.content) throw new Error("rewrite 需要 content。");
          text = save(filename, params.content, "已重写", params.deliver === true);
          break;
        case "get": {
          const existing = await readStored(filename);
          if (existing === undefined) throw new Error(`找不到 ${filename}。${listed()}`);
          text = existing;
          break;
        }
        case "delete":
          if (!exists(filename)) throw new Error(`找不到 ${filename}。${listed()}`);
          store.delete(filename);
          text = `已删除 ${filename}。`;
          break;
        default:
          throw new Error(`未知命令 ${String(params.command)}；可用 create、update、rewrite、get、delete${opts.renderImage ? "、render" : ""}。`);
      }

      await store.flush?.();

      return { content: [{ type: "text" as const, text }], details: undefined };
    },
  });
}
