import type { PointRect } from "../../../shared/point-mode.js";
import { POINT_SLOT_VALUE_MAX, POINT_SLOTS_MAX, type PointBlock, type PointSlot } from "../../../shared/page-point.js";
import { extractEditableFields } from "./point-dom.js";

const ATOMIC_BLOCKS = "p,li,h1,h2,h3,h4,h5,h6,td,th,blockquote,figcaption,dt,dd";
const FALLBACK_BLOCKS = "label,a,span,div";
const EDITABLE_INNER = 'input,textarea,select,button,a[href],summary,[role="button"],[role="link"],[tabindex],[contenteditable]:not([contenteditable="false"])';
const BLOCK_DESCENDANT = "p,li,h1,h2,h3,h4,h5,h6,blockquote,ul,ol,table,form,article,section";
const INSERTABLE = "p,li,dd,dt,blockquote,div";
const SKIP_EL = "script,style,noscript,template,svg,canvas,video,select,textarea,input,button,[aria-hidden=true]";
const EDIT_HOST_ATTR = "data-bys-edit-host";
const ORIG_HIDDEN_ATTR = "data-bys-orig-hidden";
const STYLE_ATTR = "data-bys-edit-styles";

const squash = (text: string) => text.replace(/\s+/g, " ").trim();

export const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

function appendFading(target: HTMLElement, text: string): void {
  const piece = document.createElement("span");
  piece.textContent = text;
  target.append(piece);
  if (!calm()) piece.animate([{ opacity: 0, filter: "blur(3px)" }, { opacity: 1, filter: "blur(0)" }], { duration: 260, easing: "cubic-bezier(.22,1,.36,1)" });
}

function ensureEditStyles(): void {
  if (document.querySelector(`style[${STYLE_ATTR}="1"]`)) return;
  const style = document.createElement("style");
  style.setAttribute(STYLE_ATTR, "1");
  style.textContent = `[${ORIG_HIDDEN_ATTR}="1"] { display: none !important; }`;
  (document.head ?? document.documentElement).append(style);
}

function cleanCloneShell(target: HTMLElement): HTMLElement {
  const shell = document.createElement(target.matches("a,label") ? "span" : target.tagName.toLowerCase());
  if (target.className && typeof target.className === "string") shell.className = target.className;

  if (target instanceof HTMLTableCellElement && shell instanceof HTMLTableCellElement) {
    shell.colSpan = target.colSpan;
    shell.rowSpan = target.rowSpan;
  }

  const cs = getComputedStyle(target);
  for (const prop of ["display", "color", "font-family", "font-size", "font-weight", "font-style", "line-height", "letter-spacing", "white-space", "text-align", "text-decoration", "padding", "margin", "background-color", "border-radius"]) {
    shell.style.setProperty(prop, cs.getPropertyValue(prop));
  }
  // WHY: grid items rely on explicit placement tracks; copying them keeps the hidden original's cell occupied without shifting neighbors.
  if (cs.gridColumn && cs.gridColumn !== "auto") shell.style.gridColumn = cs.gridColumn;
  if (cs.gridRow && cs.gridRow !== "auto") shell.style.gridRow = cs.gridRow;

  return shell;
}

class TextEditOverlay {
  readonly host: HTMLElement;
  private readonly observer: MutationObserver;
  private readonly versions: Array<{ turnId: string; text: string }> = [];
  private liveTurnId = "";
  private liveText = "";
  private destroyed = false;

  constructor(readonly original: HTMLElement, private readonly onDestroy: () => void) {
    ensureEditStyles();
    this.host = cleanCloneShell(original);
    this.host.setAttribute(EDIT_HOST_ATTR, "1");
    original.after(this.host);
    original.setAttribute(ORIG_HIDDEN_ATTR, "1");

    // WHY: SPA frameworks unmount nodes on route transitions; remove the sibling overlay automatically if the original detaches.
    this.observer = new MutationObserver(() => {
      if (!this.destroyed && !original.isConnected) this.destroy();
    });
    if (original.parentElement) this.observer.observe(original.parentElement, { childList: true });
  }

  get text(): string { return this.liveText || this.versions.at(-1)?.text || ""; }

  beginTurn(turnId: string): void {
    if (this.destroyed) return;
    this.liveTurnId = turnId;
    this.liveText = "";
    this.host.replaceChildren();
  }

  stream(turnId: string, next: string, done: boolean): void {
    if (this.destroyed || turnId !== this.liveTurnId) return;

    if (done) {
      this.host.textContent = next;
      this.liveText = next;
      const existing = this.versions.findIndex(v => v.turnId === turnId);
      if (existing >= 0) this.versions[existing] = { turnId, text: next };
      else this.versions.push({ turnId, text: next });
      return;
    }

    if (!next.startsWith(this.liveText) || next === this.liveText) return;
    appendFading(this.host, next.slice(this.liveText.length));
    this.liveText = next;
  }

  revertTurn(turnId: string): void {
    if (this.destroyed) return;
    const idx = this.versions.findIndex(v => v.turnId === turnId);
    if (idx >= 0) this.versions.splice(idx, 1);

    if (!this.versions.length) { this.destroy(); return; }
    const prev = this.versions.at(-1)!;
    this.liveTurnId = prev.turnId;
    this.liveText = prev.text;
    this.host.textContent = prev.text;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.observer.disconnect();
    if (this.original.isConnected) this.original.removeAttribute(ORIG_HIDDEN_ATTR);
    this.host.remove();
    this.onDestroy();
  }
}

const overlaysByOriginal = new WeakMap<HTMLElement, TextEditOverlay>();
const originalByOverlayHost = new WeakMap<HTMLElement, HTMLElement>();

export function resolveOriginalElement(el: HTMLElement): HTMLElement {
  const host = el.closest<HTMLElement>(`[${EDIT_HOST_ATTR}="1"]`);
  return (host && originalByOverlayHost.get(host)) ?? el;
}

export function visibleEditElement(el: HTMLElement): HTMLElement {
  const origin = resolveOriginalElement(el);
  return overlaysByOriginal.get(origin)?.host ?? origin;
}

function ensureOverlay(el: HTMLElement): TextEditOverlay {
  const origin = resolveOriginalElement(el);
  const existing = overlaysByOriginal.get(origin);
  if (existing) return existing;
  const entry = new TextEditOverlay(origin, () => {
    overlaysByOriginal.delete(origin);
    originalByOverlayHost.delete(entry.host);
  });
  overlaysByOriginal.set(origin, entry);
  originalByOverlayHost.set(entry.host, origin);
  return entry;
}

function cleanBlockText(root: HTMLElement): string {
  const keep: string[] = [];
  const collect = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) { keep.push(node.nodeValue ?? ""); return; }
    if (!(node instanceof Element) || node.matches(SKIP_EL) || node.hasAttribute("hidden")) return;
    if (!node.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && getComputedStyle(node).display !== "contents") return;
    if (node.tagName === "BR") keep.push("\n");
    else node.childNodes.forEach(collect);
  };
  root.childNodes.forEach(collect);
  return keep.join("").trim();
}

function textBlocks(root: HTMLElement): HTMLElement[] {
  const origin = resolveOriginalElement(root);
  const out: HTMLElement[] = [];

  const visit = (el: HTMLElement) => {
    if (el.matches(SKIP_EL) || el.closest(EDITABLE_INNER) || el.hasAttribute(EDIT_HOST_ATTR)) return;
    const isHiddenOriginal = el.getAttribute(ORIG_HIDDEN_ATTR) === "1";
    if (!isHiddenOriginal && !el.checkVisibility({ visibilityProperty: true })) return;

    // WHY: keeping atomic blocks whole prevents fragmenting inline citations or icons into separate spans that leave stray trailing punctuation.
    if (el.matches(ATOMIC_BLOCKS) && !el.querySelector(EDITABLE_INNER) && !el.querySelector(BLOCK_DESCENDANT)) {
      if (isHiddenOriginal || cleanBlockText(el)) { out.push(el); return; }
    }

    const own = [...el.childNodes].some(node => node.nodeType === Node.TEXT_NODE && squash(node.nodeValue ?? ""));
    if (own && el.matches(FALLBACK_BLOCKS) && !el.querySelector(EDITABLE_INNER) && !el.querySelector("img,svg,video")) {
      out.push(el);
      return;
    }

    for (const child of [...el.children]) if (child instanceof HTMLElement) visit(child);
  };

  visit(origin);

  return out;
}

function fieldState(el: HTMLElement) {
  if (el instanceof HTMLInputElement && el.type === "checkbox") return el.checked;
  if (el instanceof HTMLInputElement && el.type === "radio") {
    if (!el.name) return el.checked;
    const group = el.getRootNode() as ParentNode;
    return [...group.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find(other =>
      other.name === el.name && other.form === el.form && other.checked) ?? null;
  }
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return el.value;
  return el.innerText;
}

interface Writing { field?: { expected: ReturnType<typeof fieldState> }; op: "edit" | "insert"; slot: PointSlot; target: HTMLElement; overlay?: TextEditOverlay; text: string; settled: boolean }

export interface EditOutcome { count: number; page: boolean; missed: number }

let turnSeq = 0;

export class PageEdits {
  readonly slots: PointSlot[] = [];
  private readonly turnId = `t${++turnSeq}`;
  private readonly elements = new Map<string, HTMLElement>();
  private readonly writings = new Map<number, Writing | null>();
  private readonly undos: Array<() => void> = [];

  constructor(picks: ReadonlyArray<{ number: number; element: HTMLElement; region: PointRect | false | null }>) {
    for (const { number, element, region } of picks) {
      if (region === null) continue;
      const within = (el: HTMLElement) => {
        if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
        if (!region) return true;
        const r = el.getBoundingClientRect();
        return r.left >= region.x && r.top >= region.y && r.right <= region.x + region.width && r.bottom <= region.y + region.height;
      };
      const origin = resolveOriginalElement(element);
      const { fields, elements } = extractEditableFields(origin, `p${number}f`);

      for (const field of fields) if (within(elements.get(field.fieldId)!)) this.add({ id: field.fieldId, pick: number, kind: field.kind === "text" ? "field" : field.kind === "checkbox" ? "check" : "select", label: field.label, value: field.currentValue, ...(field.options ? { options: field.options } : {}) }, elements.get(field.fieldId)!);
      const editor = origin.isContentEditable ? origin : origin.querySelector<HTMLElement>('[contenteditable]:not([contenteditable="false"])');

      if (editor && within(editor)) this.add({ id: `p${number}e_1`, pick: number, kind: "field", label: "正文", value: editor.innerText }, editor);
      else if (!region) for (const [index, block] of textBlocks(origin).entries()) {
        const overlay = overlaysByOriginal.get(block);
        this.add({
          id: `p${number}t_${index + 1}`, pick: number, kind: "text", label: block.tagName.toLowerCase(),
          value: overlay ? overlay.text : cleanBlockText(block),
          ...(overlay ? { edited: true } : {}),
        }, block);
      }
    }
  }

  private add(slot: PointSlot, element: HTMLElement): void {
    if (this.slots.length >= POINT_SLOTS_MAX) return;
    this.slots.push({ ...slot, label: squash(slot.label).slice(0, 160), value: slot.value.trim().slice(0, POINT_SLOT_VALUE_MAX) });
    this.elements.set(slot.id, element);
  }

  get active(): HTMLElement | null {
    const writing = [...this.writings.values()].filter(item => item && !item.settled).at(-1);
    return writing?.overlay?.host ?? writing?.target ?? null;
  }

  get touched(): HTMLElement[] {
    return [...this.writings.values()].flatMap(writing => {
      if (!writing) return [];
      const el = writing.overlay?.host ?? writing.target;
      return el.isConnected ? [el] : [];
    });
  }

  apply(blocks: readonly PointBlock[]): void {
    for (const [index, block] of blocks.entries()) {
      if (block.op !== "edit" && block.op !== "insert") continue;
      if (!this.writings.has(index)) this.writings.set(index, this.begin(block.op, block.slot));
      const writing = this.writings.get(index);

      if (!writing || writing.settled) continue;
      const text = block.op === "edit" && writing.slot.kind === "field" && writing.target instanceof HTMLInputElement ? block.text.replace(/\s*\n\s*/g, " ") : block.text;
      this.write(writing, text, !block.open);
    }
  }

  outcome(): EditOutcome {
    const done = [...this.writings.values()].filter((writing): writing is Writing => !!writing);

    return { count: done.length, page: done.some(writing => writing.slot.kind === "text"), missed: this.writings.size - done.length };
  }

  changes(): string[] {
    return [...this.writings.values()].flatMap(writing => writing ? [`${writing.op === "insert" ? "新增" : writing.slot.kind === "text" ? "改成" : writing.slot.label}：${squash(writing.text).slice(0, 300)}`] : []);
  }

  undo(): void {
    for (const back of this.undos.splice(0).reverse()) back();
    this.writings.clear();
  }

  private begin(op: "edit" | "insert", id: string): Writing | null {
    const slot = this.slots.find(item => item.id === id);
    const element = slot && this.elements.get(id);

    if (!slot || !element?.isConnected) return null;

    if (op === "insert") {
      if (slot.kind !== "text" || !element.matches(INSERTABLE)) return null;
      const earlier = [...this.writings.values()].filter(writing => writing?.op === "insert" && writing.slot.id === id).at(-1);
      const added = element.cloneNode(false) as HTMLElement;
      added.removeAttribute("id");
      // WHY: cloning framework data-* attributes onto synthetic list items can collide with host click delegation or keyed diffing.
      for (const attr of [...added.attributes]) if (attr.name.startsWith("data-")) added.removeAttribute(attr.name);
      const anchor = earlier?.target ?? overlaysByOriginal.get(element)?.host ?? element;
      anchor.after(added);
      this.undos.push(() => added.remove());

      return { op, slot, target: added, text: "", settled: false };
    }

    if (slot.kind === "text") {
      const overlay = ensureOverlay(element);
      overlay.beginTurn(this.turnId);
      this.undos.push(() => overlay.revertTurn(this.turnId));

      return { op, slot, target: overlay.host, overlay, text: "", settled: false };
    }

    const field = { expected: fieldState(element) };
    const restore = this.keepField(element);
    this.undos.push(() => {
      if (field.expected === fieldState(element)) restore();
    });
    return { op, slot, field, target: element, text: "", settled: false };
  }

  private keepField(element: HTMLElement): () => void {
    if (element instanceof HTMLInputElement && (element.type === "checkbox" || element.type === "radio")) {
      const was = element.checked;
      if (element.type === "radio") {
        const group = element.getRootNode() as ParentNode;
        const checked = element.name ? [...group.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find(el => el.name === element.name && el.form === element.form && el.checked) : undefined;
        return () => {
          if (checked?.isConnected) setRadio(checked, true);
          else setRadio(element, was);
        };
      }

      return () => { if (element.checked !== was) element.click(); };
    }

    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) {
      const was = element.value;

      return () => { setValue(element, was, true); };
    }

    const was = element.innerText;
    const editor = editorOf(element);

    // WHY: rich editors rebuild their nodes after a change, so the block is found again by what was written into it.
    return () => {
      const written = squash([...this.writings.values()].find(writing => writing?.target === element)?.text ?? "");
      const live = element.isConnected ? element : [...editor.querySelectorAll<HTMLElement>("*")].filter(el => squash(el.innerText) === written).at(0);

      if (live) typeInto(live, was);
    };
  }

  private write(writing: Writing, text: string, done: boolean): void {
    if (writing.overlay) {
      writing.overlay.stream(this.turnId, text, done);
      writing.text = text;
      writing.settled = done;
      return;
    }

    const { target, slot, field } = writing;
    if (field && field.expected !== fieldState(target)) {
      writing.settled = true;
      return;
    }

    if (target instanceof HTMLSelectElement) {
      if (!done) return;
      const wanted = squash(text).toLowerCase();
      const option = [...target.options].find(o => squash(o.text).toLowerCase() === wanted || o.value.toLowerCase() === wanted);

      if (option) setValue(target, option.value, true);
    } else if (target instanceof HTMLInputElement && slot.kind === "check") {
      if (!done) return;

      const next = /^(true|是|1)$/i.test(text.trim());
      if (target.type === "radio") setRadio(target, next);
      else if (target.checked !== next) target.click();
    } else if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
      if (text !== writing.text || done) setValue(target, text, done);
    } else if (slot.kind === "field") {
      if (done) typeInto(target, text);
    } else this.stream(target, writing.text, text, done);

    if (field) field.expected = fieldState(target);
    writing.text = text;
    writing.settled = done;
  }

  private stream(target: HTMLElement, before: string, text: string, done: boolean): void {
    if (done) { target.textContent = text; return; }

    if (!text.startsWith(before) || text === before) return;
    appendFading(target, text.slice(before.length));
  }
}

function setRadio(input: HTMLInputElement, checked: boolean): void {
  if (input.checked === checked) return;
  // WHY: Controlled forms listen for a click to commit a choice. Clicking a selected radio cannot clear it.
  if (checked) { input.click(); return; }
  input.checked = false;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function editorOf(element: HTMLElement): HTMLElement {
  let editor = element;
  while (editor.parentElement?.isContentEditable) editor = editor.parentElement;

  return editor;
}

function setValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string, done: boolean): void {
  const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLSelectElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  if (done) el.dispatchEvent(new Event("change", { bubbles: true }));
}

// WHY: rich editors keep their own copy of the text and only accept changes that arrive as typing.
function typeInto(el: HTMLElement, text: string): void {
  el.focus({ preventScroll: true });
  const range = document.createRange();
  range.selectNodeContents(el);
  const selection = getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  // WHY: editors learn about a selection from selectionchange, which fires later; without this nudge they replace the old one.
  document.dispatchEvent(new Event("selectionchange"));
  document.execCommand("insertText", false, text);
}
