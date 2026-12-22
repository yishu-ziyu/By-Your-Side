import { POINT_SLOT_VALUE_MAX, POINT_SLOTS_MAX, type PointBlock, type PointSlot } from "../../../shared/page-point.js";
import { extractEditableFields } from "./point-dom.js";

const TEXT_BLOCKS = "p,li,h1,h2,h3,h4,h5,h6,td,th,blockquote,figcaption,dt,dd,label,a,span,div";
const INSERTABLE = "p,li,dd,dt,blockquote,div";

const squash = (text: string) => text.replace(/\s+/g, " ").trim();

const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

function textBlocks(root: HTMLElement): HTMLElement[] {
  const out: HTMLElement[] = [];

  const visit = (el: HTMLElement) => {
    if (el.matches("script,style,noscript,template,svg,canvas,video,select,textarea,input,button,[aria-hidden=true]") || !el.checkVisibility({ visibilityProperty: true })) return;
    const own = [...el.childNodes].some(node => node.nodeType === Node.TEXT_NODE && squash(node.nodeValue ?? ""));
    const children = [...el.children].filter((child): child is HTMLElement => child instanceof HTMLElement);

    if (own && el.matches(TEXT_BLOCKS) && !el.querySelector("input,textarea,select,button,img,svg,video")) { out.push(el); return; }

    for (const child of children) visit(child);
  };

  visit(root);

  return out;
}

interface Writing { op: "edit" | "insert"; slot: PointSlot; target: HTMLElement; undo(): void; text: string; settled: boolean }

export interface EditOutcome { count: number; page: boolean; missed: number }

export class PageEdits {
  readonly slots: PointSlot[] = [];
  private readonly elements = new Map<string, HTMLElement>();
  private readonly writings = new Map<number, Writing | null>();
  private readonly undos: Array<() => void> = [];

  constructor(picks: ReadonlyArray<{ number: number; element: HTMLElement; region: boolean }>) {
    for (const { number, element, region } of picks) {
      const { fields, elements } = extractEditableFields(element, `p${number}f`);

      for (const field of fields) this.add({ id: field.fieldId, pick: number, kind: field.kind === "text" ? "field" : field.kind === "checkbox" ? "check" : "select", label: field.label, value: field.currentValue, ...(field.options ? { options: field.options } : {}) }, elements.get(field.fieldId)!);
      const editor = element.isContentEditable ? element : element.querySelector<HTMLElement>('[contenteditable]:not([contenteditable="false"])');

      if (editor) this.add({ id: `p${number}e_1`, pick: number, kind: "field", label: "正文", value: editor.innerText }, editor);
      else if (!region) for (const [index, block] of textBlocks(element).entries()) this.add({ id: `p${number}t_${index + 1}`, pick: number, kind: "text", label: block.tagName.toLowerCase(), value: block.innerText }, block);
    }
  }

  private add(slot: PointSlot, element: HTMLElement): void {
    if (this.slots.length >= POINT_SLOTS_MAX) return;
    this.slots.push({ ...slot, label: squash(slot.label).slice(0, 160), value: slot.value.trim().slice(0, POINT_SLOT_VALUE_MAX) });
    this.elements.set(slot.id, element);
  }

  get active(): HTMLElement | null {
    return [...this.writings.values()].filter(writing => writing && !writing.settled).at(-1)?.target ?? null;
  }

  get touched(): HTMLElement[] {
    return [...this.writings.values()].flatMap(writing => writing ? [writing.target] : []);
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
      (earlier?.target ?? element).after(added);
      const undo = () => added.remove();
      this.undos.push(undo);

      return { op, slot, target: added, undo, text: "", settled: false };
    }

    if (slot.kind === "text") {
      const kept = [...element.childNodes];
      const undo = () => { if (element.isConnected) element.replaceChildren(...kept); };
      element.replaceChildren();
      this.undos.push(undo);

      return { op, slot, target: element, undo, text: "", settled: false };
    }

    const undo = this.keepField(element);
    this.undos.push(undo);

    return { op, slot, target: element, undo, text: "", settled: false };
  }

  private keepField(element: HTMLElement): () => void {
    if (element instanceof HTMLInputElement && (element.type === "checkbox" || element.type === "radio")) {
      const was = element.checked;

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
    const { target, slot } = writing;

    if (target instanceof HTMLSelectElement) {
      if (!done) return;
      const wanted = squash(text).toLowerCase();
      const option = [...target.options].find(o => squash(o.text).toLowerCase() === wanted || o.value.toLowerCase() === wanted);

      if (option) setValue(target, option.value, true);
    } else if (target instanceof HTMLInputElement && slot.kind === "check") {
      if (!done) return;

      if (target.checked !== /^(true|是|1)$/i.test(text.trim())) target.click();
    } else if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
      if (text !== writing.text || done) setValue(target, text, done);
    } else if (slot.kind === "field") {
      if (done) typeInto(target, text);
    } else this.stream(target, writing.text, text, done);

    writing.text = text;
    writing.settled = done;
  }

  private stream(target: HTMLElement, before: string, text: string, done: boolean): void {
    if (done) { target.textContent = text; return; }

    if (!text.startsWith(before) || text === before) return;
    const piece = document.createElement("span");
    piece.textContent = text.slice(before.length);
    target.append(piece);

    if (!calm()) piece.animate([{ opacity: 0, filter: "blur(3px)" }, { opacity: 1, filter: "blur(0)" }], { duration: 260, easing: "cubic-bezier(.22,1,.36,1)" });
  }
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
