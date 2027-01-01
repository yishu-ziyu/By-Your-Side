import DOMPurify from "dompurify";
import { bytesOf, download, extensionOf, lookup, mimeOf, VIEW_KEY_PREFIX, type ArtifactViewItem } from "./artifact-card.js";
import { readArtifact, readArtifactBlob } from "../shared/durable-store.js";
import { downloadBlob } from "../shared/display.js";
import { renderMarkdownHtml } from "./markdown.js";
import { syncColorTone } from "../shared/color-tone.js";

syncColorTone();

const params = new URLSearchParams(location.search);

const key = `${VIEW_KEY_PREFIX}${params.get("id") ?? ""}`;

const queryConversation = params.get("conv") ?? "";

const filename = params.get("name") ?? "文件";

const view = document.getElementById("view")!;

const downloadButton = document.querySelector<HTMLButtonElement>("#download")!;

const KIND = { html: "网页", htm: "网页", md: "Markdown", csv: "表格", json: "数据", txt: "文本", svg: "图片", png: "图片", jpg: "图片", jpeg: "图片", gif: "图片", webp: "图片", pdf: "PDF" } satisfies Record<string, string>;

const IMAGE = new Set(["svg", "png", "jpg", "jpeg", "gif", "webp"]);

type LoadedContent =
  | { kind: "inline"; filename: string; content: string; encoding?: "base64" }
  | { kind: "blob"; filename: string; blob: Blob; encoding?: "base64" };

let current: LoadedContent | null = null;

let blobUrl: string | null = null;

let loadGeneration = 0;

function revokeBlobUrl(): void {
  if (!blobUrl) return;
  URL.revokeObjectURL(blobUrl);
  blobUrl = null;
}

window.addEventListener("pagehide", revokeBlobUrl);

DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A") {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  }
});

const ext = extensionOf(filename);

document.title = filename;

document.getElementById("name")!.textContent = filename;

document.getElementById("kind")!.textContent = lookup(KIND, ext) ?? "文件";

downloadButton.addEventListener("click", () => {
  if (!current) return;
  if (current.kind === "inline") {
    download(current.filename, current.content, current.encoding);
    return;
  }
  if (ext === "csv" && current.encoding !== "base64") {
    void current.blob.text().then(text => downloadBlob(new Blob([`\uFEFF${text}`], { type: `${mimeOf(current!.filename)};charset=utf-8` }), current!.filename));
    return;
  }
  downloadBlob(current.blob, current.filename);
});

function blobOf(source: Blob | { content: string; encoding?: "base64" }): string {
  revokeBlobUrl();
  const body = source instanceof Blob
    ? source
    : new Blob([source.encoding === "base64" ? bytesOf(source.content) : source.content], { type: mimeOf(filename) });
  blobUrl = URL.createObjectURL(body);

  return blobUrl;
}

function renderHtml(content: string): HTMLElement {
  const frame = document.createElement("iframe");
  frame.className = "frame";
  frame.title = filename;
  frame.setAttribute("sandbox", "allow-scripts allow-forms allow-modals");

  const onReady = (event: MessageEvent<unknown>) => {
    if (event.source !== frame.contentWindow) return;
    window.removeEventListener("message", onReady);
    frame.contentWindow?.postMessage({ html: content }, "*");
  };

  window.addEventListener("message", onReady);
  frame.src = "artifact-sandbox.html";

  return frame;
}

function renderLoaded(loaded: LoadedContent): HTMLElement {
  if (loaded.kind === "blob") {
    if (IMAGE.has(ext)) {
      const box = document.createElement("div");
      box.className = "image";
      const img = document.createElement("img");
      img.alt = filename;
      img.src = blobOf(loaded.blob);
      box.append(img);

      return box;
    }

    const frame = document.createElement("iframe");
    frame.className = "frame";
    frame.title = filename;
    frame.src = blobOf(loaded.blob);

    return frame;
  }

  const { content, encoding } = loaded;
  if (ext === "html" || ext === "htm") return renderHtml(content);

  if (ext === "md") {
    const article = document.createElement("article");
    article.className = "doc";
    article.innerHTML = DOMPurify.sanitize(renderMarkdownHtml(content));

    return article;
  }

  if (IMAGE.has(ext)) {
    const box = document.createElement("div");
    box.className = "image";
    const img = document.createElement("img");
    img.alt = filename;
    img.src = blobOf({ content, encoding });
    box.append(img);

    return box;
  }

  if (ext === "pdf") {
    const frame = document.createElement("iframe");
    frame.className = "frame";
    frame.title = filename;
    frame.src = blobOf({ content, encoding });

    return frame;
  }

  const pre = document.createElement("pre");
  pre.className = "text";
  pre.textContent = content;

  return pre;
}

function showMissing(): void {
  revokeBlobUrl();
  current = null;
  downloadButton.hidden = true;
  const missing = document.createElement("div");
  missing.className = "missing";
  const title = document.createElement("strong");
  title.textContent = "文件已不在了";
  const hint = document.createElement("div");
  hint.textContent = "这个文件已不在本地，可能已被删除或随浏览器重启清除。回到侧栏让助手重新生成。";
  missing.append(title, hint);
  view.replaceChildren(missing);
}

async function render(item: ArtifactViewItem | undefined): Promise<void> {
  const generation = ++loadGeneration;

  if (!item) {
    showMissing();
    return;
  }

  if ("content" in item) {
    revokeBlobUrl();
    current = { kind: "inline", filename: item.filename, content: item.content, encoding: item.encoding };
    downloadButton.hidden = false;
    view.replaceChildren(renderLoaded(current));
    return;
  }

  const binaryView = IMAGE.has(ext) || ext === "pdf";
  if (binaryView) {
    const stored = await readArtifactBlob(item.conversationId, item.filename).catch(() => undefined);
    if (generation !== loadGeneration) return;
    if (!stored) { showMissing(); return; }
    current = { kind: "blob", filename: stored.filename, blob: stored.blob, encoding: stored.encoding };
    downloadButton.hidden = false;
    view.replaceChildren(renderLoaded(current));
    return;
  }

  const stored = await readArtifact(item.conversationId, item.filename).catch(() => undefined);
  if (generation !== loadGeneration) return;
  if (!stored) { showMissing(); return; }
  revokeBlobUrl();
  current = { kind: "inline", filename: stored.filename, content: stored.content, encoding: stored.encoding };
  downloadButton.hidden = false;
  view.replaceChildren(renderLoaded(current));
}

const isItem = (value: unknown): value is ArtifactViewItem => {
  if (typeof value !== "object" || value === null || !("filename" in value) || typeof value.filename !== "string") return false;
  if ("content" in value && typeof value.content === "string") return true;

  return "conversationId" in value && typeof value.conversationId === "string";
};

chrome.storage.session.onChanged.addListener((changes) => {
  const change = changes[key];

  if (!change) return;
  const next: unknown = change.newValue;
  void render(isItem(next) ? next : undefined);
});

const stored: unknown = (await chrome.storage.session.get(key))[key];

await render(isItem(stored) ? stored : queryConversation ? { filename, conversationId: queryConversation, revision: 0 } : undefined);
