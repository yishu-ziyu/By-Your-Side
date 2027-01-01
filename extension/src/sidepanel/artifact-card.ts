import { readArtifact, readArtifactBlob, readArtifactMeta } from "../shared/durable-store.js";
import { base64ByteLength, base64ToBlob, base64ToBytes, makeImageThumbnail } from "../shared/image-thumb.js";
import type { AgentUiEvent } from "../../../shared/protocol.js";
import { downloadBlob } from "../shared/display.js";
import { fillInput } from "./fill-input.js";
import { bindMotionIcon } from "./motion-icon.js";

type ArtifactEvent = Extract<AgentUiEvent, { kind: "artifact" }>;

const MIME = {
  csv: "text/csv", md: "text/markdown", txt: "text/plain", json: "application/json",
  html: "text/html", htm: "text/html", svg: "image/svg+xml", js: "text/javascript", css: "text/css",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", pdf: "application/pdf",
} satisfies Record<string, string>;

const KIND_LABEL = { csv: "表格", md: "文档", txt: "文本", json: "数据", html: "网页", htm: "网页", svg: "图片", js: "脚本", css: "样式" } satisfies Record<string, string>;

export const lookup = (table: Record<string, string>, ext: string): string | undefined => (Object.hasOwn(table, ext) ? table[ext] : undefined);

export const extensionOf = (filename: string) => filename.slice(filename.lastIndexOf(".") + 1).toLowerCase();

export const bytesOf = base64ToBytes;

function formatBytes(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(bytes < 10_240 ? 1 : 0)} KB`;
}

function sizeLabel(bytes: number | undefined, content?: string, encoding?: "base64"): string {
  if (bytes !== undefined) return formatBytes(bytes);
  const text = content ?? "";
  const estimated = encoding === "base64" ? base64ByteLength(text) : new TextEncoder().encode(text).length;

  return formatBytes(estimated);
}

export const mimeOf = (filename: string): string => lookup(MIME, extensionOf(filename)) ?? "text/plain";

export type ArtifactViewItem =
  | { filename: string; content: string; encoding?: "base64" }
  | { filename: string; conversationId: string; encoding?: "base64"; revision: number };

export const VIEW_KEY_PREFIX = "artifactView:";

export function download(filename: string, content: string, encoding?: "base64"): void {
  const ext = extensionOf(filename);

  const body = encoding === "base64" ? base64ToBlob(content, mimeOf(filename))
    : new Blob([ext === "csv" ? `\uFEFF${content}` : content], { type: `${mimeOf(filename)};charset=utf-8` });

  downloadBlob(body, filename);
}

type Card = {
  root: HTMLElement;
  meta: HTMLElement;
  buttons: HTMLButtonElement[];
  filename: string;
  conversationId: string;
  inlineContent?: string;
  encoding?: "base64";
  bytes?: number;
  thumbnail?: string;
  expandedObjectUrl?: string;
  expandToken: number;
  thumbToken: number;
  version: number;
  viewKey: string;
  opened: boolean;
  previewToggle: HTMLButtonElement;
  inlineToggle: HTMLButtonElement;
  inlineRoot: HTMLElement;
  detachInline?: () => void;
};

export class ArtifactCards {
  private readonly cards = new Map<string, Card>();
  private readonly touched = new Set<string>();

  private generation = 0;
  reset(): void {
    this.generation += 1;

    for (const card of this.cards.values()) {
      this.closeInline(card);
      this.releaseImage(card);
      card.inlineContent = undefined;
    }

    this.cards.clear(); this.touched.clear(); this.revisions.clear();
  }
  private readonly revisions = new Map<string, number>();
  constructor(
    private readonly append: (el: HTMLElement) => void,
    private readonly conversation: () => string = () => "default",
  ) {}

  apply(event: ArtifactEvent): void {
    const revision = (this.revisions.get(event.filename) ?? 0) + 1;
    this.revisions.set(event.filename, revision);
    const conversation = this.conversation(), generation = this.generation;

    if (event.action === "saved" && event.content === undefined && event.bytes === undefined) {
      void readArtifactMeta(conversation, event.filename).then(meta => {
        if (this.generation !== generation || this.conversation() !== conversation || this.revisions.get(event.filename) !== revision) return;
        if (meta) {
          this.apply({
            ...event,
            ...(meta.encoding ? { encoding: meta.encoding } : {}),
            bytes: meta.bytes,
            chars: meta.chars,
            ...(meta.lines !== undefined ? { lines: meta.lines } : {}),
            ...(meta.thumbnail ? { thumbnail: meta.thumbnail } : {}),
          });
        }
      }).catch(error => console.error("文件读取失败", error));

      return;
    }

    const existing = this.cards.get(event.filename);

    if (event.action === "deleted") {
      if (!existing) return;
      this.closeInline(existing);
      this.releaseImage(existing);
      existing.inlineContent = undefined;
      existing.thumbnail = undefined;
      existing.root.dataset.deleted = "true";
      existing.meta.textContent = "已删除";

      for (const button of existing.buttons) button.disabled = true;

      existing.root.querySelector(".artifact-preview")?.remove();
      existing.root.dataset.kind = "file";
      existing.previewToggle.hidden = true;
      existing.inlineToggle.hidden = true;

      if (existing.opened) void chrome.storage.session.remove(existing.viewKey);

      return;
    }

    const card = existing ?? this.create(event.filename, conversation);
    this.touched.add(event.filename);
    const isImage = event.encoding === "base64";
    const hadContent = card.version > 0;
    card.version += 1;
    card.conversationId = conversation;
    card.encoding = event.encoding;
    card.bytes = event.bytes ?? (event.content !== undefined ? (isImage ? base64ByteLength(event.content) : new TextEncoder().encode(event.content).length) : card.bytes);
    // WHY: 折叠卡片绝不常驻数 MB 图片 Base64；仅在非持久化/内联文本事件时暂留文本正文。
    card.inlineContent = !isImage && event.content !== undefined ? event.content : undefined;
    if (event.thumbnail) card.thumbnail = event.thumbnail;
    else if (!isImage) card.thumbnail = undefined;
    card.root.dataset.deleted = "false";
    this.preview(card, hadContent, isImage ? event.content : undefined);

    for (const button of card.buttons) button.disabled = false;

    if (card.opened) void this.share(event.filename, card);
    card.meta.textContent = `${isImage ? "图片" : lookup(KIND_LABEL, extensionOf(event.filename)) ?? "文件"} · ${sizeLabel(card.bytes, event.content, event.encoding)}`;
  }

  settleAfterTurn(): void {
    for (const filename of this.touched) {
      const card = this.cards.get(filename);

      if (card) this.append(card.root);
    }

    this.touched.clear();
  }

  private create(filename: string, conversationId: string) {
    const root = document.createElement("div");
    root.className = "artifact-card";
    root.dataset.filename = filename;
    const info = document.createElement("div");
    info.className = "artifact-info";
    const name = document.createElement("div");
    name.className = "artifact-name";
    name.textContent = filename;
    const meta = document.createElement("div");
    meta.className = "artifact-meta";
    info.append(name, meta);
    const open = document.createElement("button");
    open.type = "button";
    open.className = "artifact-open";
    open.textContent = "打开";
    open.title = `在新标签页打开 ${filename}`;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "artifact-download";
    button.textContent = "下载";
    button.title = `下载 ${filename}`;
    bindMotionIcon(button, "download");
    const previewToggle = document.createElement("button");
    previewToggle.type = "button";
    previewToggle.className = "artifact-preview-toggle";
    previewToggle.textContent = "展开";
    previewToggle.title = "展开";
    previewToggle.setAttribute("aria-expanded", "false");
    previewToggle.hidden = true;
    const inlineToggle = document.createElement("button");
    inlineToggle.type = "button";
    inlineToggle.className = "artifact-inline-toggle";
    inlineToggle.textContent = "交互预览";
    inlineToggle.setAttribute("aria-expanded", "false");
    inlineToggle.hidden = true;
    const inlineRoot = document.createElement("div");
    inlineRoot.className = "artifact-inline-root";
    inlineRoot.hidden = true;
    const card: Card = {
      root, meta, previewToggle, inlineToggle, inlineRoot,
      filename, conversationId, expandToken: 0, thumbToken: 0, version: 0,
      buttons: [open, button, previewToggle, inlineToggle],
      viewKey: `${VIEW_KEY_PREFIX}${crypto.randomUUID()}`, opened: false,
    };
    open.addEventListener("click", () => void this.open(filename, card));
    button.addEventListener("click", () => void this.downloadCard(card));
    inlineToggle.addEventListener("click", () => {
      if (card.inlineRoot.hidden) void this.openInline(card);
      else this.closeInline(card);
    });
    previewToggle.addEventListener("click", () => {
      const expanded = root.dataset.expanded !== "true";
      root.dataset.expanded = String(expanded);
      previewToggle.setAttribute("aria-expanded", String(expanded));
      previewToggle.textContent = expanded ? "收起" : "展开";
      previewToggle.title = previewToggle.textContent;
      if (expanded) void this.expandImage(card);
      else this.collapseImage(card);
    });
    root.append(info, open, button, inlineToggle, previewToggle, inlineRoot);
    this.cards.set(filename, card);
    this.append(root);

    return card;
  }

  private releaseImage(card: Card): void {
    card.expandToken += 1;
    card.thumbToken += 1;
    if (card.expandedObjectUrl) {
      URL.revokeObjectURL(card.expandedObjectUrl);
      card.expandedObjectUrl = undefined;
    }
  }

  private collapseImage(card: Card): void {
    card.expandToken += 1;
    const img = card.root.querySelector<HTMLImageElement>(".artifact-preview");
    if (img) {
      if (card.thumbnail) img.src = card.thumbnail;
      else img.removeAttribute("src");
    }
    if (card.expandedObjectUrl) {
      URL.revokeObjectURL(card.expandedObjectUrl);
      card.expandedObjectUrl = undefined;
    }
  }

  private async expandImage(card: Card): Promise<void> {
    const token = ++card.expandToken;
    const generation = this.generation;
    const stored = await readArtifactBlob(card.conversationId, card.filename).catch(() => undefined);
    if (!stored || this.generation !== generation || card.expandToken !== token || card.root.dataset.expanded !== "true") return;
    const url = URL.createObjectURL(stored.blob);
    const img = card.root.querySelector<HTMLImageElement>(".artifact-preview");
    if (!img) {
      URL.revokeObjectURL(url);
      return;
    }
    if (card.expandedObjectUrl) URL.revokeObjectURL(card.expandedObjectUrl);
    card.expandedObjectUrl = url;
    img.src = url;
  }

  private async loadThumbnail(card: Card, img: HTMLImageElement, inlineBase64?: string): Promise<void> {
    const token = ++card.thumbToken;
    const generation = this.generation;
    let blob: Blob | undefined;
    let thumb: string | undefined;

    if (inlineBase64) {
      blob = base64ToBlob(inlineBase64, mimeOf(card.filename));
      thumb = await makeImageThumbnail(blob);
    } else {
      const stored = await readArtifactBlob(card.conversationId, card.filename).catch(() => undefined);
      if (!stored) return;
      blob = stored.blob;
      thumb = stored.thumbnail ?? await makeImageThumbnail(stored.blob);
    }

    if (this.generation !== generation || card.thumbToken !== token) return;
    if (thumb) {
      card.thumbnail = thumb;
      if (card.root.dataset.expanded !== "true") img.src = thumb;
      return;
    }
    // WHY: 无 Canvas 环境下退回 ObjectURL 展示缩略图，并在收起或切会话时统一 revoke，避免拼接数 MB data: URL。
    if (blob && card.root.dataset.expanded !== "true") {
      const url = URL.createObjectURL(blob);
      if (card.expandedObjectUrl) URL.revokeObjectURL(card.expandedObjectUrl);
      card.expandedObjectUrl = url;
      img.src = url;
    }
  }

  private preview(card: Card, contentChanged: boolean, inlineImageBase64?: string): void {
    const old = card.root.querySelector<HTMLImageElement>(".artifact-preview");
    card.previewToggle.hidden = card.encoding !== "base64";
    const html = card.encoding !== "base64" && ["html", "htm"].includes(extensionOf(card.filename));
    const live = html && !card.inlineRoot.hidden;

    if (live && contentChanged && !card.inlineRoot.querySelector(".artifact-inline-stale")) {
      const notice = document.createElement("p");
      notice.className = "artifact-inline-stale";
      notice.textContent = "文件已更新。预览里还是你填的内容。收起再展开，就能看新版。";
      card.inlineRoot.appendChild(notice);
    }

    if (!live) this.closeInline(card);
    card.inlineToggle.hidden = !html;

    if (card.encoding !== "base64") {
      this.releaseImage(card);
      old?.remove();
      card.root.dataset.kind = html ? "interactive-html" : "file";

      return;
    }

    card.root.dataset.kind = "image";
    const img = old ?? document.createElement("img");
    img.className = "artifact-preview";
    img.alt = card.filename;
    img.title = "点击查看大图";

    if (!old) {
      img.addEventListener("click", () => void this.open(card.filename, card));
      card.root.prepend(img);
    }

    if (card.root.dataset.expanded === "true") {
      void this.expandImage(card);
      return;
    }

    if (card.thumbnail) {
      if (card.expandedObjectUrl) {
        URL.revokeObjectURL(card.expandedObjectUrl);
        card.expandedObjectUrl = undefined;
      }
      img.src = card.thumbnail;
    } else {
      void this.loadThumbnail(card, img, inlineImageBase64);
    }
  }

  private async downloadCard(card: Card): Promise<void> {
    if (card.inlineContent !== undefined && card.encoding !== "base64") {
      download(card.filename, card.inlineContent, card.encoding);
      return;
    }
    const stored = await readArtifactBlob(card.conversationId, card.filename).catch(() => undefined);
    if (!stored) return;
    if (extensionOf(card.filename) === "csv" && stored.encoding !== "base64") {
      const text = await stored.blob.text();
      downloadBlob(new Blob([`\uFEFF${text}`], { type: `${mimeOf(card.filename)};charset=utf-8` }), card.filename);
      return;
    }
    downloadBlob(stored.blob, card.filename);
  }

  private async openInline(card: Card): Promise<void> {
    if (card.encoding || !["html", "htm"].includes(extensionOf(card.filename))) return;
    const generation = this.generation;
    const htmlContent = card.inlineContent ?? (await readArtifact(card.conversationId, card.filename).catch(() => undefined))?.content;
    if (htmlContent === undefined || this.generation !== generation || this.cards.get(card.filename) !== card) return;
    this.closeInline(card);
    const frame = document.createElement("iframe");
    frame.className = "artifact-inline-frame";
    frame.title = `${card.filename} · 独立交互预览`;
    frame.setAttribute("sandbox", "allow-scripts");
    frame.setAttribute("referrerpolicy", "no-referrer");
    const feedback = document.createElement("div");
    feedback.className = "artifact-inline-feedback";
    feedback.hidden = true;
    const choice = document.createElement("span");
    const apply = document.createElement("button");
    apply.type = "button";
    apply.className = "artifact-apply-choice";
    apply.textContent = "填入输入框";
    let selected = "";
    apply.addEventListener("click", () => {
      if (!selected) return;
      fillInput(`我选择：${selected}`);
      apply.textContent = "已填入";
      apply.disabled = true;
    });
    feedback.append(choice, apply);
    card.inlineRoot.replaceChildren(frame, feedback);
    card.inlineRoot.hidden = false;
    card.inlineToggle.textContent = "收起预览";
    card.inlineToggle.setAttribute("aria-expanded", "true");
    let ready = false;
    const onMessage = (event: MessageEvent<unknown>) => {
      if (event.source !== frame.contentWindow || event.origin !== "null") return;
      const data = event.data;

      if (!data || typeof data !== "object") return;

      if ("artifactSandbox" in data && data.artifactSandbox === "ready") {
        if (ready) return;
        ready = true;
        frame.contentWindow?.postMessage({ html: htmlContent }, "*");

        return;
      }

      if (!("sideagentResultChoice" in data) || data.sideagentResultChoice !== 1 ||
        !("label" in data) || typeof data.label !== "string" || data.label.length > 120) return;
      selected = data.label.replace(/\s+/g, " ").trim();

      if (!selected) return;
      choice.textContent = `已选：${selected}`;
      feedback.hidden = false;
      apply.textContent = "填入输入框";
      apply.disabled = false;
    };
    window.addEventListener("message", onMessage);
    card.detachInline = () => {
      window.removeEventListener("message", onMessage);
      frame.remove();
    };
    frame.src = chrome.runtime.getURL("artifact-sandbox.html");
  }

  private closeInline(card: Card): void {
    card.detachInline?.();
    card.detachInline = undefined;
    card.inlineRoot.replaceChildren();
    card.inlineRoot.hidden = true;
    card.inlineToggle.textContent = "交互预览";
    card.inlineToggle.setAttribute("aria-expanded", "false");
  }

  private share(filename: string, card: Card): Promise<void> {
    // WHY: 新标签页查看器直接读 IDB Blob，只经 session storage 传轻量指针，不再把数 MB Base64 写进 chrome.storage.session。
    const item: ArtifactViewItem = card.inlineContent !== undefined && card.encoding !== "base64"
      ? { filename, content: card.inlineContent }
      : { filename, conversationId: card.conversationId, ...(card.encoding ? { encoding: card.encoding } : {}), revision: card.version };

    return chrome.storage.session.set({ [card.viewKey]: item });
  }

  private async open(filename: string, card: Card): Promise<void> {
    await this.share(filename, card);
    card.opened = true;
    const id = card.viewKey.slice(VIEW_KEY_PREFIX.length);
    await chrome.tabs.create({ url: chrome.runtime.getURL(`artifact-viewer.html?id=${encodeURIComponent(id)}&conv=${encodeURIComponent(card.conversationId)}&name=${encodeURIComponent(filename)}`) });
  }
}
