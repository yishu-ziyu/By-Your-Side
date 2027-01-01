import { el, svgNode } from "../shared/display.js";
import { base64ToBlob, makeImageThumbnail } from "../shared/image-thumb.js";
import { loadFileRead } from "../shared/file-read.js";
import { plainError } from "../../../shared/user-facing.js";
import { isAttachment, type Attachment, type FileAttachment, type FileFormat, type PickAttachment, type ImageAttachment } from "../../../shared/protocol.js";
import type { QuoteAttachment } from "../../../shared/quote.js";
import { quoteTile, syncQuoteStrip } from "./quote-selection.js";
import type { PagePick } from "../../../shared/page-pick.js";
import { pickDetail } from "./page-pick.js";
import { fileChip, fileMeta } from "./file-chip.js";
import { readableFormat, unsupportedReason } from "./file-read/formats.js";

const ATTACHMENTS_MAX = 16;

const TILE_PERIMETER = 194;

const FILE_TILE_WIDTH = 176;
const FILE_TILE_PERIMETER = Math.round(2 * (FILE_TILE_WIDTH - 3 + 53) - (8 - 2 * Math.PI) * 11);

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

type SupportedImageMime = "image/png" | "image/jpeg" | "image/webp" | "image/gif";

interface AttachmentsManagerOptions {
  composerEl: HTMLElement;
  stripEl: HTMLElement;
  quoteStripEl: HTMLElement;
  onQuoteOpen: (quote: QuoteAttachment) => void;
  onQuoteKeydown: (event: KeyboardEvent) => void;
  inputEl: HTMLTextAreaElement;
  attachBtn: HTMLButtonElement;
  menuEl: HTMLElement;
  fileInputEl: HTMLInputElement;
  onChanged?: (count: number, scope?: string) => void;
  onDisplayChanged?: (scope?: string) => void;
  onError?: (errMessage: string, scope?: string) => void;
}

export interface AttachmentSnapshot {
  id: string;
  name: string;
  detail: string;
  state: "reading" | "ready";
  progress?: number;
  imageUrl?: string;
  text?: string;
  pick?: PagePick;
}

interface FileItem {
  kind: "file";
  id: string;
  name: string;
  format: FileFormat;
  attachment: FileAttachment | null;
  ready: Promise<void>;
  dom: AttachmentItem["dom"];
}

interface QuoteItem {
  kind: "quote";
  id: string;
  name: string;
  attachment: QuoteAttachment;
  dom: { tile: HTMLElement };
}

type TextPick = { kind: "pick"; id: string; name: string; pick: PagePick; dom: AttachmentItem["dom"] };
type Item = AttachmentItem | FileItem | QuoteItem | TextPick;

const MAX_ATTACHMENT_SCOPES = 8;

interface AttachmentItem {
  kind: "image";
  id: string;
  name: string;
  mimeType: SupportedImageMime;
  dataBase64: string;
  thumbUrl?: string;
  objectUrl?: string;
  blobId?: string;
  circle?: number;
  note?: string;
  pick?: PagePick;
  dom: {
    tile: HTMLElement;
    img?: HTMLImageElement;
    path: SVGPathElement | SVGRectElement;
    pText: HTMLElement;
    dismissBtn: HTMLElement;
  };
}

function hasPick(item: Item): item is TextPick | (AttachmentItem & { pick: PagePick }) {
  return "pick" in item && !!item.pick;
}

function parseDataUrl(dataUrl: string): { mimeType: SupportedImageMime; dataBase64: string } {
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.*)$/);

  if (match && match[1] && match[2]) {
    const rawMime = match[1].toLowerCase();

    const mimeType: SupportedImageMime =
      rawMime === "image/jpeg" || rawMime === "image/webp" || rawMime === "image/gif"
        ? rawMime
        : "image/png";

    return { mimeType, dataBase64: match[2] };
  }

  return { mimeType: "image/png", dataBase64: dataUrl.replace(/^data:[^;]+;base64,/, "") };
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export class AttachmentsManager {
  private readonly itemsByScope = new Map<string, Item[]>();
  private scopeId = "default";
  private readonly reads = new Map<string, symbol>();

  private readToken(scope: string): symbol {
    const token = this.reads.get(scope) ?? Symbol();
    this.reads.set(scope, token);
    return token;
  }

  private releaseItem(item: Item): void {
    if (item.kind === "image" && item.objectUrl) {
      URL.revokeObjectURL(item.objectUrl);
      item.objectUrl = undefined;
    }
  }

  private releaseScope(scope: string): void {
    const existing = this.itemsByScope.get(scope);
    if (!existing) return;
    for (const item of existing) this.releaseItem(item);
  }

  private touchScope(scope: string): void {
    const existing = this.itemsByScope.get(scope);
    if (existing !== undefined) {
      this.itemsByScope.delete(scope);
      this.itemsByScope.set(scope, existing);
    }
    this.trimScopes();
  }

  private trimScopes(): void {
    if (this.itemsByScope.size <= MAX_ATTACHMENT_SCOPES) return;
    for (const [scope, items] of [...this.itemsByScope]) {
      if (this.itemsByScope.size <= MAX_ATTACHMENT_SCOPES) break;
      if (scope === this.scopeId || items.some(item => item.kind === "file" && !item.attachment)) continue;
      this.releaseScope(scope);
      this.reads.delete(scope);
      this.itemsByScope.delete(scope);
    }
  }

  public forget(scope: string): void {
    this.releaseScope(scope);
    this.reads.delete(scope);
    this.itemsByScope.delete(scope);
  }

  public resetAll(scope: string): void {
    for (const key of [...this.itemsByScope.keys()]) this.releaseScope(key);
    this.reads.clear();
    this.itemsByScope.clear();
    this.restore([], scope);
  }

  private get items(): Item[] { return this.scopeItems(this.scopeId); }
  private set items(items: Item[]) {
    this.itemsByScope.delete(this.scopeId);
    this.itemsByScope.set(this.scopeId, items);
    this.trimScopes();
  }
  private scopeItems(scope: string): Item[] {
    let items = this.itemsByScope.get(scope);

    if (!items) {
      items = [];
      this.itemsByScope.set(scope, items);
      this.trimScopes();
    }

    return items;
  }

  private attachImagePreview(item: AttachmentItem, scope: string): void {
    const img = item.dom.img;
    if (item.thumbUrl) {
      if (img) img.src = item.thumbUrl;
      return;
    }
    const blob = base64ToBlob(item.dataBase64, item.mimeType);
    const objectUrl = URL.createObjectURL(blob);
    item.objectUrl = objectUrl;
    if (img) img.src = objectUrl;
    void makeImageThumbnail(blob).then(thumb => {
      if (!thumb) return;
      const alive = this.itemsByScope.get(scope)?.includes(item);
      if (!alive) return;
      item.thumbUrl = thumb;
      if (item.dom.img) item.dom.img.src = thumb;
      if (item.objectUrl) {
        URL.revokeObjectURL(item.objectUrl);
        item.objectUrl = undefined;
      }
      this.notifyDisplayChanged(scope);
    });
  }

  public restore(attachments: Attachment[], scope: string): void {
    this.scopeId = scope;
    this.touchScope(scope);
    this.closeMenu();
    this.stripEl.replaceChildren();
    this.quoteStripEl.replaceChildren();
    const prior = this.scopeItems(scope);
    const stillReading = prior.filter((item) => item.kind === "file" && !item.attachment);
    for (const item of prior) {
      if (!(item.kind === "file" && !item.attachment)) this.releaseItem(item);
    }
    const restored = (Array.isArray(attachments) ? attachments : []).filter(isAttachment).map((att): Item => {
      if (att.type === "quote") return this.quoteItem(att, scope);
      if (att.type === "pick") return this.textPick(att, scope);

      if (att.type === "file") {
        const dom = this.createFileTileDom(att.id, att, scope);
        dom.tile.classList.add("complete");
        dom.pText.textContent = "100%";
        dom.path.style.strokeDashoffset = "0";
        this.stripEl.appendChild(dom.tile);

        return { kind: "file", id: att.id, name: att.name, format: att.format, attachment: att, ready: Promise.resolve(), dom };
      }

      const dom = this.createTileDom(att.id, att.name, att.thumbnail ?? "", scope);
      dom.tile.classList.add("complete");
      dom.pText.textContent = "100%";
      dom.path.style.strokeDashoffset = "0";
      this.stripEl.appendChild(dom.tile);

      const imageItem: AttachmentItem = { ...att, kind: "image", thumbUrl: att.thumbnail, dom };
      this.attachImagePreview(imageItem, scope);

      return imageItem;
    });
    this.items = [...restored, ...stillReading];
    for (const item of stillReading) this.stripEl.appendChild(item.dom.tile);
    this.updateVisibility();
    this.notifyDisplayChanged();
  }
  private readonly composerEl: HTMLElement;
  private readonly stripEl: HTMLElement;
  private readonly quoteStripEl: HTMLElement;
  private readonly onQuoteOpen: (quote: QuoteAttachment) => void;
  private readonly onQuoteKeydown: (event: KeyboardEvent) => void;
  private readonly inputEl: HTMLTextAreaElement;
  private readonly attachBtn: HTMLButtonElement;
  private readonly menuEl: HTMLElement;
  private readonly fileInputEl: HTMLInputElement;
  private readonly onChanged?: (count: number, scope?: string) => void;
  private readonly onDisplayChanged?: (scope?: string) => void;
  private readonly onError?: (errMessage: string, scope?: string) => void;

  constructor(opts: AttachmentsManagerOptions) {
    this.composerEl = opts.composerEl;
    this.stripEl = opts.stripEl;
    this.quoteStripEl = opts.quoteStripEl;
    this.onQuoteOpen = opts.onQuoteOpen;
    this.onQuoteKeydown = opts.onQuoteKeydown;
    this.inputEl = opts.inputEl;
    this.attachBtn = opts.attachBtn;
    this.menuEl = opts.menuEl;
    this.fileInputEl = opts.fileInputEl;
    this.onChanged = opts.onChanged;
    this.onDisplayChanged = opts.onDisplayChanged;
    this.onError = opts.onError;

    this.bindEvents();
    this.updateVisibility();
    this.notifyDisplayChanged();
  }

  private bindEvents(): void {
    this.attachBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.toggleMenu();

      if (e.detail === 0 && !this.menuEl.hidden) this.menuItems()[0]?.focus();
    });

    this.attachBtn.addEventListener("keydown", (e) => {
      if (e.isComposing) return;

      if (e.key === "Escape" && !this.menuEl.hidden) {
        e.preventDefault();
        this.closeMenu();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();

        if (this.menuEl.hidden) this.attachBtn.click();
        else this.menuItems()[0]?.focus();
      }
    });

    this.menuEl.addEventListener("keydown", (e) => this.moveInMenu(e));

    document.addEventListener("click", (e) => {
      if (
        !this.menuEl.hidden &&
        !this.menuEl.contains(e.target as Node) &&
        !this.attachBtn.contains(e.target as Node)
      ) {
        this.closeMenu();
      }
    });

    const screenshotBtn = this.menuEl.querySelector("#menu-action-screenshot");
    screenshotBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.closeMenu();
      void this.captureActiveTab();
    });

    const uploadBtn = this.menuEl.querySelector("#menu-action-upload");
    uploadBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.closeMenu();
      this.fileInputEl.click();
    });

    this.fileInputEl.addEventListener("change", () => {
      const files = Array.from(this.fileInputEl.files || []);

      if (files.length > 0) {
        void this.addFiles(files);
      }

      this.fileInputEl.value = "";
    });

    this.inputEl.addEventListener("paste", (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;

      if (!items || items.length === 0) return;
      const files: File[] = [];

      for (let i = 0; i < items.length; i++) {
        const item = items[i];

        if (item?.kind === "file") {
          const file = item.getAsFile();

          if (file) files.push(file);
        }
      }

      // WHY: spreadsheets and documents put their text and a picture of it on the clipboard together; a copied file puts its own name there.
      const text = (e.clipboardData?.getData("text/plain") ?? "").trim();
      const textWithPicture = !!text && files.every((file) => file.type.startsWith("image/")) && text !== files.map((file) => file.name).join("\n");

      if (files.length > 0 && !textWithPicture) {
        e.preventDefault();
        void this.addFiles(files);
      }
    });

    let dragCounter = 0;
    const carriesFiles = (e: DragEvent): boolean => !!e.dataTransfer?.types.includes("Files");
    this.composerEl.addEventListener("dragenter", (e) => {
      if (!carriesFiles(e)) return;
      e.preventDefault();
      dragCounter++;
      this.composerEl.classList.add("drag-over");
    });
    this.composerEl.addEventListener("dragover", (e) => {
      if (!carriesFiles(e)) return;
      e.preventDefault();
    });
    this.composerEl.addEventListener("dragleave", (e) => {
      if (!carriesFiles(e)) return;
      e.preventDefault();
      dragCounter--;

      if (dragCounter <= 0) {
        dragCounter = 0;
        this.composerEl.classList.remove("drag-over");
      }
    });
    this.composerEl.addEventListener("drop", (e) => {
      if (!carriesFiles(e)) return;
      e.preventDefault();
      dragCounter = 0;
      this.composerEl.classList.remove("drag-over");
      const files = Array.from(e.dataTransfer?.files || []);

      if (files.length > 0) {
        void this.addFiles(files);
      }
    });
  }

  public toggleMenu(): void {
    if (!this.menuEl.hidden) {
      this.closeMenu();

      return;
    }

    this.menuEl.hidden = false;
    this.attachBtn.classList.add("active");
    this.attachBtn.setAttribute("aria-expanded", "true");
  }

  public closeMenu(): void {
    if (this.menuEl.contains(document.activeElement)) this.attachBtn.focus();
    this.menuEl.hidden = true;
    this.attachBtn.classList.remove("active");
    this.attachBtn.setAttribute("aria-expanded", "false");
  }

  private menuItems(): HTMLElement[] {
    return Array.from(this.menuEl.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([hidden])'));
  }

  private moveInMenu(e: KeyboardEvent): void {
    if (e.isComposing) return;
    const items = this.menuItems();
    const at = items.indexOf(document.activeElement as HTMLElement);
    const targets: Record<string, number> = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 };
    const target = targets[e.key];

    if (target !== undefined) {
      e.preventDefault();
      items[(target + items.length) % items.length]?.focus();
    } else if (e.key === "Escape") {
      e.preventDefault();
      this.closeMenu();
    } else if (e.key === "Tab") this.closeMenu();
  }

  public async captureActiveTab(): Promise<void> {
    const scope = this.scopeId;
    const generation = this.readToken(scope);

    try {
      const res = await new Promise<{ ok: boolean; dataUrl?: string; title?: string; error?: string }>((resolve) => {
        chrome.runtime.sendMessage({ type: "sidepanel_capture_tab" }, (response) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
          } else {
            resolve(response || { ok: false, error: "未收到响应" });
          }
        });
      });

      if (generation !== this.reads.get(scope)) return;
      if (!res.ok || !res.dataUrl) {
        throw new Error(res.error || "截取视口失败");
      }

      const name = `${(res.title || "页面截图").replace(/[/\\?%*:|"<>]/g, "_")}.png`;
      await this.addFromDataUrl(res.dataUrl, name, scope);
    } catch (err) {
      if (this.onError) this.onError(`截图失败：${plainError(err, "请再试一次")}`, scope);
      else console.error("[sideagent-attachments] captureActiveTab failed:", err);
    }
  }

  public async addFiles(files: File[], staggerMs = 80): Promise<void> {
    const scope = this.scopeId;
    const generation = this.readToken(scope);
    const rejected: string[] = [];

    for (let i = 0; i < files.length; i++) {
      const file = files[i];

      if (!file) continue;

      if (this.scopeItems(scope).length >= ATTACHMENTS_MAX) {
        rejected.push(`一条消息最多附 ${ATTACHMENTS_MAX} 个文件，${file.name} 没有附上。`);
        continue;
      }

      if (i > 0 && staggerMs > 0) {
        await new Promise((r) => setTimeout(r, staggerMs));
      }

      if (generation !== this.reads.get(scope)) return;
      if (IMAGE_TYPES.has(file.type)) {
        try {
          const dataUrl = await readFileAsDataUrl(file);
          if (generation !== this.reads.get(scope)) return;
          await this.addFromDataUrl(dataUrl, file.name, scope);
        } catch (err) {
          rejected.push(`${file.name} 没读出来：${plainError(err, "文件内容读不了")}`);
        }

        continue;
      }

      if (!readableFormat(file)) {
        rejected.push(unsupportedReason(file));
        continue;
      }

      this.addDocument(file, scope);
    }

    if (rejected.length) this.onError?.(rejected.join("\n"), scope);
  }

  private addDocument(file: File, scope: string): void {
    const generation = this.readToken(scope);
    const id = "att_" + Math.random().toString(36).slice(2, 9);
    const format = readableFormat(file)!;
    const dom = this.createFileTileDom(id, { name: file.name, format, size: file.size }, scope, "正在读…");
    let item!: FileItem;
    const ready = (async () => {
      const progress = (fraction: number) => this.paintProgress(dom, fraction, scope);

      try {
        progress(0.04);
        const read = await loadFileRead();
        const attachment = await read.readAttachmentFile(file, id, progress);

        if (generation !== this.reads.get(scope)) return;
        item.attachment = attachment;
        dom.tile.querySelector(".file-chip-meta")!.textContent = fileMeta(attachment);

        if (attachment.note) dom.tile.title = attachment.note;
        this.paintProgress(dom, 1);
        dom.tile.classList.add("complete");
        this.updateVisibility(scope);
        this.notifyDisplayChanged(scope);
      } catch (error) {
        if (generation !== this.reads.get(scope)) return;
        this.removeItem(id, scope);
        this.onError?.(error instanceof Error && error.name === "FileReadError" ? error.message : plainError(error, `${file.name} 没有加上，请再试一次。`), scope);
      }
    })();

    item = { kind: "file", id, name: file.name, format, attachment: null, ready, dom };
    this.scopeItems(scope).push(item);
    this.notifyDisplayChanged(scope);

    if (scope === this.scopeId) {
      this.stripEl.appendChild(dom.tile);
      this.stripEl.scrollTo({ left: this.stripEl.scrollWidth, behavior: "smooth" });
    }

    this.updateVisibility(scope);
  }

  private paintProgress(dom: AttachmentItem["dom"], fraction: number, scope = this.scopeId): void {
    const percent = Math.round(Math.min(1, Math.max(0, fraction)) * 100);
    dom.pText.textContent = `${percent}%`;
    dom.path.style.strokeDashoffset = String(FILE_TILE_PERIMETER - (FILE_TILE_PERIMETER * percent) / 100);
    this.notifyDisplayChanged(scope);
  }

  public reading(scope = this.scopeId): number {
    return this.scopeItems(scope).filter(item => item.kind === "file" && !item.attachment).length;
  }

  public contentKey(): string {
    return JSON.stringify(this.items.map(item => [item.id, item.kind === "quote" ? item.attachment.note : item.kind === "image" ? item.note : undefined]).sort());
  }

  public whenRead(scope = this.scopeId): Promise<void> {
    return Promise.all(this.scopeItems(scope).flatMap(item => (item.kind === "file" ? [item.ready] : []))).then(() => {});
  }

  public async addFromDataUrl(dataUrl: string, name?: string, scope = this.scopeId, pick?: PagePick): Promise<AttachmentItem | undefined> {
    const { mimeType, dataBase64 } = parseDataUrl(dataUrl);
    const id = "att_" + Math.random().toString(36).slice(2, 9);
    const safeName = name || `image_${Date.now()}.png`;

    const dom = this.createTileDom(id, safeName, "", scope);

    const item: AttachmentItem = {
      kind: "image",
      id,
      name: safeName,
      mimeType,
      dataBase64,
      dom,
    };

    if (pick) item.pick = pick;
    this.scopeItems(scope).push(item);
    this.attachImagePreview(item, scope);

    if (scope === this.scopeId) {
      this.stripEl.appendChild(dom.tile);
      this.stripEl.scrollTo({ left: this.stripEl.scrollWidth, behavior: "smooth" });
    }

    this.updateVisibility(scope);
    this.notifyDisplayChanged(scope);

    this.animateTileProgress(item, 380);

    return item;
  }

  private createTileDom(id: string, name: string, src: string, scope = this.scopeId): AttachmentItem["dom"] {
    const tile = document.createElement("div");
    tile.className = "tile-56 tile-landing";
    tile.dataset.id = id;

    const img = document.createElement("img");
    img.className = "tile-img";
    if (src) img.src = src;
    img.alt = name;
    tile.appendChild(img);

    return { ...this.addTileControls(tile, id, scope, 56, "移除该附件"), img };
  }

  private addTileControls(tile: HTMLElement, id: string, scope: string, width: number, title: string): AttachmentItem["dom"] {
    const svg = svgNode("svg", { class: "tile-ring-svg", viewBox: `0 0 ${width} 56` });
    const path = svgNode("rect", { class: "tile-ring-path", x: 1.5, y: 1.5, width: width - 3, height: 53, rx: 11 });
    svg.appendChild(path);
    const pText = el("span", "tile-progress-text", "0%");
    const dismissBtn = el("button", "tile-dismiss-btn", "✕");
    dismissBtn.type = "button";
    dismissBtn.title = title;
    dismissBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.removeItem(id, scope);
    });
    tile.append(svg, pText, dismissBtn);

    return { tile, path, pText, dismissBtn };
  }

  private createFileTileDom(id: string, file: Pick<FileAttachment, "name" | "format" | "size"> & Partial<FileAttachment>, scope = this.scopeId, pending?: string): AttachmentItem["dom"] {
    const tile = document.createElement("div");
    tile.className = "tile-56 tile-file tile-landing";
    tile.dataset.id = id;
    tile.dataset.format = file.format;
    const chip = fileChip(file.name, file.format, pending ?? fileMeta({ format: file.format, parts: file.parts, size: file.size }));
    tile.appendChild(chip.el);

    const dom = this.addTileControls(tile, id, scope, FILE_TILE_WIDTH, "移除这个文件");
    dom.path.ownerSVGElement!.setAttribute("preserveAspectRatio", "none");
    dom.path.style.strokeDasharray = String(FILE_TILE_PERIMETER);
    dom.path.style.strokeDashoffset = String(FILE_TILE_PERIMETER);

    return dom;
  }

  private animateTileProgress(item: AttachmentItem, durationMs = 380): void {
    const { tile, path, pText } = item.dom;
    const start = performance.now();

    const step = (timestamp: number) => {
      const elapsed = timestamp - start;
      const progress = Math.min(elapsed / durationMs, 1);
      const eased = Math.sin((progress * Math.PI) / 2);
      const percent = Math.round(eased * 100);

      pText.textContent = `${percent}%`;
      const offset = TILE_PERIMETER - (TILE_PERIMETER * percent) / 100;
      path.style.strokeDashoffset = String(offset);

      if (progress < 1) {
        requestAnimationFrame(step);
      } else {
        pText.textContent = "100%";
        tile.classList.add("complete");
      }
    };

    requestAnimationFrame(step);
  }

  public removeItem(id: string, scope = this.scopeId): void {
    const items = this.scopeItems(scope);
    const index = items.findIndex((item) => item.id === id);

    if (index === -1) return;
    const removed = items.splice(index, 1);
    const item = removed[0];

    if (!item) return;

    this.releaseItem(item);
    item.dom.tile.classList.add("removing");
    this.updateVisibility(scope);
    this.notifyDisplayChanged(scope);
    setTimeout(() => { item.dom.tile.remove(); }, 250);
  }

  public clear(): void {
    for (const item of this.items) {
      this.releaseItem(item);
      item.dom.tile.remove();
    }

    this.items = [];
    this.updateVisibility();
    this.notifyDisplayChanged();
  }

  public getAttachments(scope = this.scopeId): Attachment[] {
    return this.scopeItems(scope).flatMap((item): Attachment[] => {
      if (item.kind === "file") return item.attachment ? [item.attachment] : [];

      if (item.kind === "quote") return [item.attachment];
      if (item.kind === "pick") return [{ type: "pick", id: item.id, name: item.name, pick: item.pick }];
      const attachment: ImageAttachment = { type: "image", id: item.id, name: item.name, mimeType: item.mimeType, dataBase64: item.dataBase64 };

      if (item.thumbUrl) attachment.thumbnail = item.thumbUrl;

      if (item.blobId) attachment.blobId = item.blobId;

      if (item.note) attachment.note = item.note;

      if (item.circle) attachment.circle = item.circle;

      if (item.pick) attachment.pick = item.pick;

      return [attachment];
    });
  }

  public quotes(scope = this.scopeId): QuoteAttachment[] {
    return this.scopeItems(scope).flatMap(item => item.kind === "quote" ? [item.attachment] : []);
  }

  public addQuote(quote: QuoteAttachment, scope = this.scopeId): void {
    const items = this.scopeItems(scope);

    const same = items.find(item => item.kind === "quote" && item.attachment.text === quote.text && item.attachment.before === quote.before);

    if (same?.kind === "quote") return this.focusNote(same);

    if (items.length >= ATTACHMENTS_MAX) {
      this.onError?.(`一次最多带 ${ATTACHMENTS_MAX} 项，先去掉几项再引用。`);

      return;
    }
    const added = this.quoteItem(quote, scope);
    items.push(added);
    this.updateVisibility(scope);
    this.notifyDisplayChanged(scope);
    this.focusNote(added);
  }

  private focusNote(item: QuoteItem): void {
    item.dom.tile.querySelector("textarea")?.focus({ preventScroll: true });
    this.quoteStripEl.scrollTop = item.dom.tile.offsetTop - this.quoteStripEl.offsetTop;
  }

  private quoteItem(quote: QuoteAttachment, scope: string): QuoteItem {
    const tile = quoteTile(quote, {
      jump: this.onQuoteOpen,
      remove: () => { this.removeItem(quote.id, scope); this.inputEl.focus({ preventScroll: true }); },
      write: (note) => { item.attachment = { ...quote, note }; this.updateVisibility(scope); },
      keydown: this.onQuoteKeydown,
    });
    const item: QuoteItem = { kind: "quote", id: quote.id, name: quote.name, attachment: quote, dom: { tile } };

    if (scope === this.scopeId) this.quoteStripEl.append(tile);

    return item;
  }

  public picks(scope = this.scopeId): PagePick[] {
    return this.scopeItems(scope).flatMap(item => hasPick(item) ? [item.pick] : []);
  }

  private textPick({id, name, pick}: PickAttachment, scope: string): TextPick {
    const dom = this.createFileTileDom(id, { name, format: "text", size: pick.text.length }, scope, pickDetail(pick));
    dom.tile.classList.add("complete");
    dom.path.style.strokeDashoffset = "0";
    dom.pText.textContent = "100%";
    if (scope === this.scopeId) this.stripEl.appendChild(dom.tile);
    return { kind: "pick", id, name, pick, dom };
  }

  public async addPick(pick: PagePick, dataUrl: string | null, scope = this.scopeId): Promise<unknown> {
    const taken = new Set(this.scopeItems(scope).map(item => item.name));
    let name = pick.title;
    for (let n = 2; taken.has(name); n++) name = `${pick.title} (${n})`;

    if (dataUrl) return this.addFromDataUrl(dataUrl, name, scope, pick);
    this.scopeItems(scope).push(this.textPick({ type: "pick", id: "pick_" + pick.id, name, pick }, scope));
    this.updateVisibility(scope);
    this.notifyDisplayChanged(scope);
  }

  public removePick(pickId: string, scope = this.scopeId): void {
    const item = this.scopeItems(scope).find(entry => hasPick(entry) && entry.pick.id === pickId);

    if (item) this.removeItem(item.id, scope);
  }

  public snapshot(scope = this.scopeId): AttachmentSnapshot[] {
    const picks = this.picks(scope);

    return this.scopeItems(scope).filter(item => item.kind !== "quote").map((item): AttachmentSnapshot => {
      if (hasPick(item)) {
        const number = picks.length > 1 ? `${picks.indexOf(item.pick) + 1}. ` : "";

        return { id: item.id, name: `${number}${item.pick.title}`, detail: pickDetail(item.pick), state: "ready", imageUrl: item.kind === "image" ? (item.thumbUrl ?? item.objectUrl) : undefined, text: item.pick.text, pick: item.pick };
      }

      if (item.kind === "image") {
        return {
          id: item.id,
          name: item.name,
          detail: item.circle ? `圈选图片 · 圈 ${item.circle}` : "图片 · 已读",
          state: "ready",
          imageUrl: item.thumbUrl ?? item.objectUrl,
        };
      }

      if (!item.attachment) {
        return {
          id: item.id,
          name: item.name,
          detail: `${item.format.toUpperCase()} · ${item.dom.pText.textContent ?? "正在读取"}`,
          state: "reading",
          progress: Number.parseInt(item.dom.pText.textContent ?? "", 10) || 0,
        };
      }

      return {
        id: item.id,
        name: item.name,
        detail: fileMeta(item.attachment),
        state: "ready",
        text: item.attachment.text,
      };
    });
  }

  private updateVisibility(scope = this.scopeId): void {
    const items = this.scopeItems(scope);

    if (scope === this.scopeId) {
      this.stripEl.hidden = items.every(item => item.kind === "quote");
      syncQuoteStrip(this.quoteStripEl);
    }

    if (this.onChanged) this.onChanged(items.length, scope);
  }

  private notifyDisplayChanged(scope = this.scopeId): void {
    this.onDisplayChanged?.(scope);
  }
}
