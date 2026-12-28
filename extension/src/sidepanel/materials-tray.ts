import { createElement as icon, AtSign, FileText, Globe2, TextQuote, X } from "lucide";
import type { PendingAsk } from "../shared/ask-selection.js";
import type { AttachmentSnapshot } from "./attachments.js";
import type { TaskActionRequest, TaskReceipt } from "../../../shared/task-actions.js";
import { siteGlyph } from "./answer-actions.js";
import { clip } from "./open-threads.js";
import { hostOf, type MentionedTab } from "./tab-mentions.js";

export interface TrayPage {
  tabId: number;
  title: string;
  url: string;
}

export type TrayMaterialKind = "page" | "selection" | "attachment";

export interface TrayMaterial {
  key: string;
  kind: TrayMaterialKind;
  label: string;
  detail: string;
  state: "ready" | "reading" | "unread" | "context";
  status: string;
  removable: boolean;
  tabId?: number;
  attachmentId?: string;
  progress?: number;
  secret?: boolean;
}

export interface TrayRemoval {
  kind: "selection" | "mention" | "attachment";
  key: string;
  tabId?: number;
  attachmentId?: string;
}

interface MaterialsTrayOptions {
  root: HTMLElement;
  app: HTMLElement;
  inputHasText(): boolean;
  conversationId(): string;
  onRetry(request: TaskActionRequest): boolean;
  onReceiptDetails(receipt: TaskReceipt): void;
  page(): TrayPage | null;
  selection(): PendingAsk | null;
  mentions(): MentionedTab[];
  attachments(): AttachmentSnapshot[];
  onMention(): void;
  onRemove(items: TrayRemoval[]): (() => void) | void;
}

const CLIP_LABEL = 34;
const PREVIEW_TEXT_MAX = 2000;

function pageHost(page: TrayPage): string {
  return hostOf(page.url) || page.title || "网页";
}

function mentionState(status: MentionedTab["status"]): TrayMaterial["state"] {
  if (status === "read") return "ready";
  if (status === "unread") return "unread";

  return "reading";
}

function mentionStatus(status: MentionedTab["status"]): string {
  if (status === "read") return "已读";
  if (status === "unread") return "读不到";

  return "待读";
}

export class MaterialsTray {
  private readonly root: HTMLElement;
  private readonly app: HTMLElement;
  private selected = new Set<string>();
  private materials: TrayMaterial[] = [];
  private lastSignature = "";
  private previousCount = -1;
  private expanded = false;
  private previewKey: string | null = null;
  private shownKeys: Set<string> | null = null;
  private readonly deliveries = new Map<string, { request: TaskActionRequest; receipt: TaskReceipt | null }>();
  private undo: { conversationId: string; label: string; restore: () => void; timer: ReturnType<typeof setTimeout> } | null = null;

  constructor(private readonly opts: MaterialsTrayOptions) {
    this.root = opts.root;
    this.app = opts.app;
    this.root.id = "materials-tray-root";
    this.root.addEventListener("dragover", (event) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      this.root.classList.add("is-over");
    });
    this.root.addEventListener("dragleave", (event) => {
      if (event.relatedTarget instanceof Node && this.root.contains(event.relatedTarget)) return;
      this.root.classList.remove("is-over");
    });
    this.root.addEventListener("drop", (event) => {
      if (!event.dataTransfer?.files.length) return;
      event.preventDefault();
      this.root.classList.remove("is-over");
      // WHY: 父级输入框已经统一接收拖入文件，材料条只收起高亮。
    });
    let width = 0;
    new ResizeObserver(([entry]) => {
      const next = Math.round(entry?.contentRect.width ?? 0);
      if (next === width) return;
      width = next;
      this.lastSignature = "";
      this.sync();
    }).observe(this.root);
    document.addEventListener("pointerdown", (event) => {
      if ((!this.expanded && !this.previewKey) || (event.target instanceof Node && this.root.contains(event.target))) return;
      this.closePopups();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || (!this.expanded && !this.previewKey)) return;
      this.closePopups();
    });
  }

  sync(): void {
    this.materials = this.collect();
    const draft = this.opts.inputHasText() || this.materials.some((item) => item.removable);
    if (this.undo && this.undo.conversationId !== this.opts.conversationId()) {
      clearTimeout(this.undo.timer);
      this.undo = null;
    }
    const show = draft || !!this.delivery() || !!this.undo;
    this.app.classList.toggle("materials-tray-active", draft);
    this.root.hidden = !show;

    if (this.previewKey && !this.materials.some((item) => item.key === this.previewKey)) this.previewKey = null;

    for (const key of [...this.selected]) {
      if (!this.materials.some((item) => item.key === key && item.removable)) this.selected.delete(key);
    }

    if (!show) {
      this.lastSignature = "";
      this.root.replaceChildren();

      return;
    }

    const preview = this.materials.find(item => item.key === this.previewKey);
    const previewContent = preview?.kind === "page" ? this.pageOf(preview)?.url
      : preview?.kind === "selection" ? this.opts.selection()?.text
      : preview ? this.attachmentOf(preview)?.text : undefined;
    const signature = JSON.stringify({ previewContent: previewContent?.slice(0, PREVIEW_TEXT_MAX + 1), draft, expanded: this.expanded, preview: this.previewKey, delivery: this.delivery(), materials: this.materials, selected: [...this.selected], undo: this.undo?.label ?? null });

    if (signature === this.lastSignature) return;
    this.lastSignature = signature;
    this.render(draft);
  }

  noteRequestSent(request: TaskActionRequest): void {
    this.deliveries.set(request.conversationId, { request, receipt: null });
    this.sync();
  }

  noteReceipt(receipt: TaskReceipt): void {
    const conversationId = receipt.originConversationId ?? receipt.conversationId;
    const delivery = this.deliveries.get(conversationId);

    if (!delivery || delivery.request.requestId !== receipt.requestId) return;
    if (receipt.status === "accepted" || receipt.status === "applied") this.deliveries.delete(conversationId);
    else delivery.receipt = receipt;
    this.sync();
  }

  forgetRequest(conversationId: string, requestId: string): void {
    if (this.deliveries.get(conversationId)?.request.requestId !== requestId) return;
    this.deliveries.delete(conversationId);
    this.sync();
  }

  clearPending(conversationId: string): void {
    if (!this.deliveries.delete(conversationId)) return;
    this.sync();
  }

  private delivery() {
    return this.deliveries.get(this.opts.conversationId());
  }

  private collect(): TrayMaterial[] {
    const out: TrayMaterial[] = [];
    const selection = this.opts.selection();
    const current = selection
      ? { tabId: selection.tabId, title: selection.title, url: selection.url }
      : this.opts.page();

    if (current) {
      out.push({
        key: `page:${current.tabId}`,
        kind: "page",
        label: current.title || pageHost(current),
        detail: selection ? `${pageHost(current)} · 选区来源` : `${pageHost(current)} · 自动带入`,
        state: "context",
        status: "自动带入",
        removable: false,
        tabId: current.tabId,
      });
    }

    if (selection) {
      out.push({
        key: `selection:${selection.tabId}`,
        kind: "selection",
        label: `「${clip(selection.text, CLIP_LABEL)}」`,
        detail: "选中文字 · 原文随任务送出",
        state: "context",
        status: "原文",
        removable: true,
        tabId: selection.tabId,
      });
    }

    const seenTabs = new Set(out.flatMap((item) => item.tabId === undefined ? [] : [item.tabId]));

    for (const mention of this.opts.mentions()) {
      if (seenTabs.has(mention.tabId)) continue;
      seenTabs.add(mention.tabId);
      out.push({
        key: `mention:${mention.tabId}`,
        kind: "page",
        label: mention.title || hostOf(mention.url) || "标签页",
        detail: `${hostOf(mention.url) || "网页"} · ${mentionStatus(mention.status)}`,
        state: mentionState(mention.status),
        status: mentionStatus(mention.status),
        removable: true,
        tabId: mention.tabId,
      });
    }

    for (const attachment of this.opts.attachments()) {
      out.push({
        key: `attachment:${attachment.id}`,
        kind: "attachment",
        label: attachment.name,
        detail: attachment.detail,
        state: attachment.state,
        status: attachment.pick ? "已选" : attachment.state === "ready" ? "已读" : "在读取",
        ...(attachment.pick?.secret ? { secret: true } : {}),
        removable: attachment.state === "ready",
        attachmentId: attachment.id,
        progress: attachment.progress,
      });
    }

    const picked = (item: TrayMaterial) => this.attachmentOf(item)?.pick ? 0 : 1;

    return out.sort((a, b) => picked(a) - picked(b));
  }

  private render(draft: boolean): void {
    const count = this.materials.length;
    const removables = this.materials.filter((item) => item.removable);
    const allSelected = removables.length > 0 && removables.every((item) => this.selected.has(item.key));
    const shell = document.createElement("section");
    shell.className = "materials-tray";
    shell.setAttribute("aria-label", `这次任务，共 ${count} 项材料`);

    const head = document.createElement("div");
    head.className = "mt-head";
    const mention = document.createElement("button");
    mention.type = "button";
    mention.className = "mt-chip mt-mention";
    mention.title = "加入标签页";
    mention.setAttribute("aria-label", "加入标签页");
    mention.append(icon(AtSign, { width: 14, height: 14, "stroke-width": 1.9, "aria-hidden": "true" }));
    mention.addEventListener("click", () => this.opts.onMention());
    const chips = this.materials.map((item) => this.renderChip(item));
    head.append(mention, ...chips);
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "mt-chip mt-toggle";
    toggle.title = "这一句会带上的全部材料";
    toggle.setAttribute("aria-expanded", String(this.expanded));
    toggle.setAttribute("aria-label", `${this.expanded ? "收起" : "展开"}材料，共 ${count} 项`);
    const countNumber = document.createElement("span");
    countNumber.className = "mt-count-number";
    if (this.previousCount >= 0 && count !== this.previousCount) countNumber.classList.add("is-rolling");
    this.previousCount = count;
    toggle.append(countNumber);
    toggle.addEventListener("click", () => {
      this.expanded = !this.expanded;
      this.previewKey = null;
      this.sync();
    });
    head.append(toggle);

    const pop = document.createElement("div");
    pop.className = "mt-pop";
    pop.hidden = !this.expanded && !this.undo;
    const popHead = document.createElement("div");
    popHead.className = "mt-pop-head";
    popHead.hidden = !this.expanded;
    const popTitle = document.createElement("span");
    popTitle.textContent = `这一句会带上 ${count} 项`;
    const all = document.createElement("button");
    all.type = "button";
    all.className = "mt-head-button";
    all.textContent = allSelected ? "清空选择" : "全选";
    all.hidden = removables.length < 2;
    all.addEventListener("click", () => {
      if (allSelected) this.selected.clear();
      else this.selected = new Set(removables.map((item) => item.key));
      this.sync();
    });
    popHead.append(popTitle, all);

    const list = document.createElement("div");
    list.className = "mt-list";
    list.setAttribute("role", "list");
    list.hidden = !this.expanded;

    if (!count) {
      const empty = document.createElement("p");
      empty.className = "mt-empty";
      empty.textContent = "把文件拖进来，或在输入框用 @ 加入标签页";
      list.append(empty);
    }

    for (const item of this.materials) {
      list.append(this.renderRow(item));
    }

    pop.append(popHead, list);
    shell.append(head, pop);
    const previewing = this.materials.find((item) => item.key === this.previewKey);
    if (previewing) shell.append(this.renderPreview(previewing));

    if (this.expanded && this.selected.size) {
      const actions = document.createElement("div");
      actions.className = "mt-actions";
      const copy = document.createElement("span");
      copy.className = "mt-selected-copy";
      copy.textContent = `${this.selected.size} 项已选`;
      const summary = document.createElement("button");
      summary.type = "button";
      summary.textContent = "复制摘要";
      summary.addEventListener("click", () => void this.copySummary());
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "mt-remove";
      remove.textContent = `移出 ${this.selected.size} 项`;
      remove.addEventListener("click", () => this.removeSelected());
      actions.append(copy, summary, remove);
      pop.append(actions);
    }

    let standaloneUndo: HTMLElement | undefined;
    if (this.undo) {
      const undo = document.createElement("div");
      undo.className = "mt-undo";
      const text = document.createElement("span");
      text.textContent = this.undo.label;
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "撤销";
      button.addEventListener("click", () => {
        const pending = this.undo;

        if (!pending) return;
        clearTimeout(pending.timer);
        this.undo = null;
        pending.restore();
        this.sync();
      });
      undo.append(text, button);
      if (draft) pop.append(undo);
      else standaloneUndo = undo;
    }

    this.root.replaceChildren(...(draft ? [shell] : standaloneUndo ? [standaloneUndo] : []));
    this.shownKeys = new Set(this.materials.map((item) => item.key));
    if (draft) this.fitChips(head, chips, toggle, countNumber);
    const delivery = this.delivery();

    if (delivery && !(delivery.receipt?.status === "rejected" && (delivery.receipt.newConversationRequest || delivery.receipt.needsModel))) {
      const receipt = delivery.receipt;
      const state = receipt?.status ?? "sending";
      const line = document.createElement("div");
      line.className = "mt-delivery";
      line.dataset.state = state;
      line.setAttribute("role", "status");
      const copy = document.createElement("span");
      copy.className = "mt-delivery-copy";
      copy.textContent = !receipt ? "正在发送…" : state === "queued" ? (receipt.message || "上一件完成后接着回答。") : state === "unknown" ? "尚未确认收到这条消息" : `未送达：${receipt.message}`;
      copy.title = copy.textContent;
      line.append(copy);

      if (receipt && (state === "failed" || state === "rejected" || state === "unknown")) {
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "mt-head-button";
        const canRetry = state !== "unknown" && !receipt.needsModel && !receipt.newConversationRequest;
        retry.textContent = canRetry ? "重试" : "查看详情";
        retry.addEventListener("click", () => {
          if (canRetry) this.opts.onRetry(delivery.request);
          else this.opts.onReceiptDetails(receipt);
        });
        line.append(retry);
      }
      this.root.append(line);
    }
  }

  private fitChips(head: HTMLElement, chips: HTMLElement[], toggle: HTMLButtonElement, countNumber: HTMLElement): void {
    let shown = chips.length;
    const label = () => {
      const rest = chips.length - shown;
      countNumber.textContent = rest > 0 ? `+${rest}` : "";
      toggle.toggleAttribute("data-secret", chips.some((chip) => chip.hidden && chip.dataset.secret !== undefined));
      toggle.hidden = rest <= 0 && !this.expanded;
      if (rest <= 0 && this.expanded) countNumber.textContent = "收起";
    };

    label();
    head.classList.toggle("is-tight", head.scrollWidth > head.clientWidth);
    while (shown > 0 && head.scrollWidth > head.clientWidth) {
      shown -= 1;
      chips[shown]!.hidden = true;
      label();
    }
  }

  private closePopups(): void {
    this.expanded = false;
    this.previewKey = null;
    this.sync();
  }

  private attachmentOf(item: TrayMaterial) {
    return item.attachmentId ? this.opts.attachments().find((attachment) => attachment.id === item.attachmentId) : undefined;
  }

  private pageOf(item: TrayMaterial): { title: string; url: string } | null {
    if (item.key.startsWith("mention:")) return this.opts.mentions().find((mention) => mention.tabId === item.tabId) ?? null;

    return this.opts.selection() ?? this.opts.page();
  }

  private glyphFor(item: TrayMaterial, size: number): HTMLElement {
    const glyph = document.createElement("span");
    glyph.className = "mt-glyph";
    const imageUrl = this.attachmentOf(item)?.imageUrl;

    if (imageUrl) {
      const thumb = document.createElement("img");
      thumb.className = "mt-thumb";
      thumb.src = imageUrl;
      thumb.alt = "";
      glyph.append(thumb);
    } else if (item.kind === "page" && item.tabId !== undefined) {
      const url = this.pageOf(item)?.url ?? "";
      const mark = siteGlyph(url, hostOf(url) || item.label);
      mark.classList.add("mt-site-glyph");
      glyph.append(mark);
    } else {
      glyph.append(icon(item.kind === "selection" ? TextQuote : item.kind === "page" ? Globe2 : FileText, {
        width: size,
        height: size,
        "stroke-width": 1.8,
        "aria-hidden": "true",
      }));
    }

    return glyph;
  }

  private renderChip(item: TrayMaterial): HTMLElement {
    const chip = document.createElement("span");
    chip.className = "mt-chip mt-item";
    chip.dataset.kind = item.kind;
    chip.dataset.state = item.state;
    chip.title = `${item.label}\n${item.detail}`;
    chip.tabIndex = 0;
    chip.setAttribute("role", "button");
    chip.setAttribute("aria-label", `预览 ${item.label}`);
    chip.setAttribute("aria-expanded", String(this.previewKey === item.key));
    if (item.progress !== undefined) chip.style.setProperty("--mt-progress", `${item.progress}%`);
    if (item.secret) chip.dataset.secret = "";
    if (this.shownKeys && !this.shownKeys.has(item.key)) chip.classList.add("tile-landing");
    chip.addEventListener("click", () => {
      this.previewKey = this.previewKey === item.key ? null : item.key;
      this.expanded = false;
      this.sync();
    });
    chip.addEventListener("keydown", (event) => {
      if (event.target !== chip || (event.key !== "Enter" && event.key !== " ")) return;
      event.preventDefault();
      chip.click();
    });
    const label = document.createElement("span");
    label.className = "mt-item-label";
    label.textContent = item.label;
    chip.append(this.glyphFor(item, 13), label);

    if (item.removable) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "mt-item-remove";
      remove.setAttribute("aria-label", `移出 ${item.label}`);
      remove.append(icon(X, { width: 12, height: 12, "stroke-width": 2, "aria-hidden": "true" }));
      remove.addEventListener("click", (event) => {
        event.stopPropagation();
        this.selected = new Set([item.key]);
        this.removeSelected();
      });
      chip.append(remove);
    }

    return chip;
  }

  private renderPreview(item: TrayMaterial): HTMLElement {
    const preview = document.createElement("div");
    preview.className = "mt-pop mt-preview";
    preview.dataset.kind = item.kind;
    preview.setAttribute("role", "dialog");
    preview.setAttribute("aria-label", item.label);
    const head = document.createElement("div");
    head.className = "mt-preview-head";
    const copy = document.createElement("span");
    copy.className = "mt-copy";
    const title = document.createElement("strong");
    title.textContent = item.label;
    title.title = item.label;
    const detail = document.createElement("span");
    detail.textContent = item.detail;
    copy.append(title, detail);
    const close = document.createElement("button");
    close.type = "button";
    close.className = "mt-item-remove";
    close.setAttribute("aria-label", "关闭预览");
    close.append(icon(X, { width: 12, height: 12, "stroke-width": 2, "aria-hidden": "true" }));
    close.addEventListener("click", () => this.closePopups());
    head.append(this.glyphFor(item, 15), copy, close);
    preview.append(head);

    const attachment = this.attachmentOf(item);
    const page = item.kind === "page" ? this.pageOf(item) : null;
    const text = item.kind === "selection" ? this.opts.selection()?.text : attachment?.text;

    if (attachment?.imageUrl) {
      const image = document.createElement("img");
      image.className = "mt-preview-image";
      image.src = attachment.imageUrl;
      image.alt = item.label;
      preview.append(image);
    }

    if (text !== undefined && (!attachment?.imageUrl || text.trim())) {
      const body = document.createElement("p");
      body.className = "mt-preview-text";
      const trimmed = text.trim();
      body.textContent = !trimmed ? "没有读出文字" : trimmed.length > PREVIEW_TEXT_MAX ? `${trimmed.slice(0, PREVIEW_TEXT_MAX)}…` : trimmed;
      preview.append(body);
    } else if (attachment?.imageUrl) {
      return preview;
    } else if (page?.url) {
      const url = document.createElement("p");
      url.className = "mt-preview-url";
      url.textContent = page.url;
      preview.append(url);
    } else if (item.state === "reading") {
      const body = document.createElement("p");
      body.className = "mt-preview-text";
      body.textContent = "正在读取…";
      preview.append(body);
    }

    return preview;
  }

  private renderRow(item: TrayMaterial): HTMLElement {
    const row = document.createElement("div");
    row.className = "mt-row";
    row.dataset.kind = item.kind;
    row.dataset.state = item.state;
    row.setAttribute("role", "listitem");

    if (item.removable) {
      row.dataset.removable = "";
      row.tabIndex = 0;
      row.setAttribute("role", "button");
      row.setAttribute("aria-pressed", String(this.selected.has(item.key)));
      row.classList.toggle("is-selected", this.selected.has(item.key));
      row.addEventListener("click", () => {
        if (this.selected.has(item.key)) this.selected.delete(item.key);
        else this.selected.add(item.key);
        this.sync();
      });
      row.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        row.click();
      });
    } else {
      row.classList.add("is-fixed");
      row.title = "发送时会自动带上这一页";
    }

    const check = document.createElement("span");
    check.className = "mt-check";
    check.setAttribute("aria-hidden", "true");
    if (item.removable) check.textContent = "✓";

    const glyph = this.glyphFor(item, 15);

    const copy = document.createElement("span");
    copy.className = "mt-copy";
    const label = document.createElement("strong");
    label.textContent = item.label;
    label.title = item.label;
    const detail = document.createElement("span");
    detail.textContent = item.detail;
    copy.append(label, detail);

    const state = document.createElement("span");
    state.className = "mt-state";
    state.textContent = item.status;

    row.append(check, glyph, copy, state);

    return row;
  }

  private removeSelected(): void {
    const picked = this.materials.filter((item) => item.removable && this.selected.has(item.key));

    if (!picked.length) return;
    const removals = picked.map((item): TrayRemoval => {
      if (item.kind === "selection") return { kind: "selection", key: item.key, tabId: item.tabId };
      if (item.attachmentId) return { kind: "attachment", key: item.key, attachmentId: item.attachmentId };

      return { kind: "mention", key: item.key, tabId: item.tabId };
    });
    const restore = this.opts.onRemove(removals);

    this.selected.clear();
    if (restore) {
      if (this.undo) clearTimeout(this.undo.timer);
      const timer = setTimeout(() => {
        this.undo = null;
        this.sync();
      }, 5_200);
      this.undo = { conversationId: this.opts.conversationId(), label: `已移出 ${removals.length} 项`, restore, timer };
    }
    this.sync();
  }

  private async copySummary(): Promise<void> {
    const selected = this.materials.filter((item) => this.selected.has(item.key));
    const text = selected.map((item) => `${item.label}\n${item.detail}`).join("\n\n");

    try {
      await navigator.clipboard.writeText(text);
      this.showNote("摘要已复制");
    } catch {
      this.showNote("复制失败，请重试", { stays: true });
    }
  }

  private showNote(text: string, { stays = false } = {}): void {
    const existing = this.root.querySelector(".mt-note");

    if (existing) existing.remove();
    const note = document.createElement("span");
    note.className = "mt-note";
    note.setAttribute("role", "status");
    note.textContent = text;
    this.root.append(note);
    if (!stays) setTimeout(() => note.remove(), 1_800);
  }
}
