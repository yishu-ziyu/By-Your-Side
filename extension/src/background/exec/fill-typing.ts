import { SENSITIVE_FIELD_NAME } from "../../../../shared/trace-sanitize.js";
import { readFieldInPage } from "../../shared/field-read-in-page.js";
import { sendCommand } from "../debugger.js";
import { dispatchMouse, readPointerView, type PointerView } from "./pointer-view.js";

export class TypingInterrupted extends Error {}

type TypingGrade = "exact" | "equivalent" | "transformed" | "appended" | "unchanged";

export type PageRun = <T>(fn: (this: unknown, target: string | null, ...args: never[]) => T, args: unknown[]) => Promise<T | undefined>;

type Guard = (() => Promise<void>) & { checkNow?: () => void; noteEffect?: () => void };

const READS = 5;
const READ_GAP_MS = 50;

function prepareInPage(this: unknown, target: string | null, requested?: string): { beforeLen: number; beforeHash: number; sameRequest?: boolean; editor?: true } | null {
  const hash = (text: string) => { let h = 2166136261; for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619); return h >>> 0; };
  if (!(this instanceof Element) && target && /^(text=|loc=role:)/.test(target)) return null;
  const el = this instanceof Element ? this : target ? window.__sideagent?.dom?.resolve(target) : null;

  if (!el) return null;
  const tag = el.tagName.toLowerCase();
  const request = typeof requested === "string" ? String(hash(requested)) : null;
  const sameRequest = request !== null && el.getAttribute("data-bys-last-requested") === request;
  // WHY: a fingerprint, not the text itself: it may be a password, and tools that record pages keep attributes even where they mask fields.
  if (request !== null) el.setAttribute("data-bys-last-requested", request);
  const holdsFocus = (node: Element) => (node.getRootNode() as Document | ShadowRoot).activeElement === node;

  if (tag === "input" || tag === "textarea") {
    const field = el as HTMLInputElement;
    const typed = ["", "text", "search", "email", "url", "tel", "password"];

    if ((tag === "input" && !typed.includes(field.type)) || field.readOnly || field.matches(":disabled")) return null;
    field.focus();

    if (!holdsFocus(field)) return null;

    try { field.select(); } catch { field.ownerDocument.execCommand("selectAll"); }

    return { beforeLen: field.value.length, beforeHash: hash(field.value), sameRequest };
  }

  if (!(el as HTMLElement).isContentEditable) return null;
  let host = el as HTMLElement;

  while (host.parentElement?.isContentEditable) host = host.parentElement;
  host.focus();

  if (!holdsFocus(host)) return null;
  const scope = (el as HTMLElement).isConnected ? (el as HTMLElement) : host;
  const range = host.ownerDocument.createRange();
  range.selectNodeContents(scope);
  const selection = host.ownerDocument.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);

  const before = scope.innerText.replace(/\n$/, "");

  return { beforeLen: before.length, beforeHash: hash(before), sameRequest, editor: true };
}

function gradeInPage(this: unknown, target: string | null, requested: string, beforeLen: number, beforeHash: number, sameRequest?: boolean): TypingGrade | null {
  const hash = (text: string) => { let h = 2166136261; for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619); return h >>> 0; };
  let el = this instanceof Element ? this : target ? window.__sideagent?.dom?.resolve(target) : null;

  if (!el) return null;
  const tag = el.tagName.toLowerCase();

  if (tag !== "input" && tag !== "textarea" && !el.isConnected) while (el.parentElement?.isContentEditable) el = el.parentElement;
  const now = tag === "input" || tag === "textarea" ? (el as HTMLInputElement).value : (el as HTMLElement).innerText.replace(/\n$/, "");
  const loose = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

  if (now === requested) return "exact";

  if (loose(now) === loose(requested)) return "equivalent";

  if (requested && now.endsWith(requested) && now.length > requested.length) return "appended";

  if (sameRequest && requested && now.replace(/\s+/g, "").toLowerCase() === requested.replace(/\s+/g, "").toLowerCase()) return "transformed";

  if (beforeLen >= 0 && now.length === beforeLen && hash(now) === beforeHash) return "unchanged";

  return "transformed";
}

function clickPointInPage(this: unknown, target: string | null): [number, number] | null {
  const el = this instanceof Element ? this : target ? window.__sideagent?.dom?.resolve(target) : null;

  if (!el || window !== window.top) return null;
  const box = el.getBoundingClientRect();
  const x = box.left + box.width / 2, y = box.top + box.height / 2;
  const hit = document.elementFromPoint(x, y);

  return hit && (hit === el || el.contains(hit)) ? [Math.round(x), Math.round(y)] : null;
}

export async function grade(run: PageRun, value: string, beforeLen: number, beforeHash: number, sameRequest?: boolean): Promise<TypingGrade | null> {
  let last: TypingGrade | null | undefined;

  for (let i = 0; i < READS; i++) {
    await new Promise(resolve => setTimeout(resolve, READ_GAP_MS));
    const now = await run(gradeInPage, [value, beforeLen, beforeHash, sameRequest]).catch(() => null) ?? null;

    if (now !== null && now === last) return now;
    last = now;
  }

  return last ?? null;
}

export const written = (g: TypingGrade | null) => g === "exact" || g === "equivalent" || g === "transformed";

function editorStillSelected(this: unknown, target: string | null): boolean {
  let el = this instanceof Element ? this : target ? window.__sideagent?.dom?.resolve(target) : null;
  if (!el || !(el as HTMLElement).isContentEditable) return false;
  while (el.parentElement?.isContentEditable) el = el.parentElement;
  let active = el.ownerDocument.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  const selection = el.ownerDocument.getSelection();
  if (active !== el || !selection?.rangeCount) return false;
  const shadowRoots: ShadowRoot[] = [];
  let root = el.getRootNode();
  while (root instanceof ShadowRoot) { shadowRoots.push(root); root = root.host.getRootNode(); }
  const range = selection.getComposedRanges?.({ shadowRoots })[0] ?? selection.getRangeAt(0);
  return !!range && el.contains(range.startContainer) && el.contains(range.endContainer);
}

function repairParagraphsInPage(this: unknown, target: string | null, value: string): 'inserted' | 'focus_changed' | 'unsupported' {
  let el = this instanceof Element ? this : target ? window.__sideagent?.dom?.resolve(target) : null;
  if (!el || !(el as HTMLElement).isContentEditable) return 'focus_changed';
  let host = el as HTMLElement;
  while (host.parentElement?.isContentEditable) host = host.parentElement;
  const scope = el.isConnected ? (el as HTMLElement) : host;
  const document = host.ownerDocument;
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  const selection = document.getSelection();
  if (active !== host || !selection || !host.isConnected) return 'focus_changed';
  const content = document.createElement('div');
  for (const paragraph of value.split('\n\n')) {
    const p = document.createElement('p');
    paragraph.split('\n').forEach((line, index) => {
      if (index) p.append(document.createElement('br'));
      p.append(document.createTextNode(line));
    });
    content.append(p);
  }
  const range = document.createRange();
  range.selectNodeContents(scope);
  selection.removeAllRanges();
  selection.addRange(range);
  if (document.execCommand('insertHTML', false, content.innerHTML)) return 'inserted';
  if (typeof DataTransfer === 'function' && typeof ClipboardEvent === 'function') {
    const before = (scope.innerText ?? '').replace(/\n$/, '');
    const dt = new DataTransfer();
    dt.setData('text/plain', value);
    dt.setData('text/html', content.innerHTML);
    const pasteEvt = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
    scope.dispatchEvent(pasteEvt);
    if (pasteEvt.defaultPrevented || (scope.innerText ?? '').replace(/\n$/, '') !== before) return 'inserted';
    const beforeEvt = new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertFromPaste', dataTransfer: dt });
    scope.dispatchEvent(beforeEvt);
    if (beforeEvt.defaultPrevented || (scope.innerText ?? '').replace(/\n$/, '') !== before) return 'inserted';
  }
  return 'unsupported';
}

async function insertValue(tabId: number, value: string, guard?: Guard): Promise<void> {
  if (value) await sendCommand(tabId, "Input.insertText", { text: value }, guard);
  else for (const type of ["rawKeyDown", "keyUp"]) await sendCommand(tabId, "Input.dispatchKeyEvent", { type, key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 }, guard);
}

async function typeOnce(tabId: number, run: PageRun, value: string, guard?: Guard): Promise<{ grade: TypingGrade | null; beforeLen: number; beforeHash: number; editor?: true } | "skip"> {
  const prepared = await run(prepareInPage, [value]);

  if (!prepared) return "skip";
  await guard?.();
  await insertValue(tabId, value, guard);
  guard?.noteEffect?.();

  return { grade: await grade(run, value, prepared.beforeLen, prepared.beforeHash, prepared.sameRequest), beforeLen: prepared.beforeLen, beforeHash: prepared.beforeHash, editor: prepared.editor };
}

async function clickField(tabId: number, [x, y]: [number, number], view: PointerView, guard?: Guard): Promise<boolean> {
  try {
    await dispatchMouse(tabId, { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 }, guard, view);
  } catch (error) {
    // WHY: 没按下去就当没有这次补点，仍带着填写前的内容去走备用写法，才分得清写没写进去。
    if ((error as { executionFact?: string }).executionFact === "not_executed") return false;
    throw error;
  }
  await dispatchMouse(tabId, { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 }, guard, view);

  return true;
}

export async function typeIntoField(tabId: number, run: PageRun, value: string, guard?: Guard): Promise<"skip" | { grade: TypingGrade | null; fallback?: { beforeLen: number; beforeHash: number } }> {
  const first = await typeOnce(tabId, run, value, guard);

  if (first === "skip") return "skip";

  if (first.editor && value.includes('\n') && first.grade === 'equivalent') {
    if (!await run(editorStillSelected, [])) throw new TypingInterrupted('填写期间焦点或选区已改变，已停止；请读取当前内容。');
    await guard?.();
    const repaired = await run(repairParagraphsInPage, [value]);
    if (repaired === 'focus_changed') throw new TypingInterrupted('填写期间焦点或选区已改变，已停止；请读取当前内容。');
    if (repaired === 'inserted') {
      guard?.noteEffect?.();
      const repairedGrade = await grade(run, value, first.beforeLen, first.beforeHash);
      if (repairedGrade === null) throw new TypingInterrupted('段落修正后读不到这个输入框，无法核对正文是否完整，已停止；请读取当前内容。');
      if (!written(repairedGrade)) throw new TypingInterrupted('段落修正后正文未保持完整，已停止；请读取当前内容。');
      return { grade: repairedGrade };
    }
  }
  if (written(first.grade)) return { grade: first.grade };
  const view = await readPointerView(tabId).catch(() => null);
  const point = view && await run(clickPointInPage, []).catch(() => null);

  if (point && await clickField(tabId, point, view, guard)) {
    const second = await typeOnce(tabId, run, value, guard);

    if (second !== "skip" && written(second.grade)) return { grade: second.grade };
  }

  return { grade: first.grade, fallback: { beforeLen: first.beforeLen, beforeHash: first.beforeHash } };
}

function selectPartInPage(this: unknown, target: string | null, part: string): { refused: string } | { editor: boolean } | null {
  const el = this instanceof Element ? this : target ? window.__sideagent?.dom?.resolve(target) : null;

  if (!el) return null;
  const plain = (text: string) => text.replace(/\xa0/g, " "), wanted = plain(part);
  const find = (text: string): number | { refused: string } => {
    const at = plain(text).indexOf(wanted);

    return at < 0 ? { refused: "框里没有这段字，没有改动。先读一下现在的内容，照原文给。" }
      : plain(text).indexOf(wanted, at + 1) >= 0 ? { refused: "这段字在框里不止一处，没有改动。连着前后文多给几个字，说清是哪一处。" } : at;
  };
  const lost = (node: Element) => (node.getRootNode() as Document | ShadowRoot).activeElement === node ? null : { refused: "光标没能停在这个框里，没有改动。" };

  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    el.focus();

    if (el.readOnly || el.matches(":disabled")) return { refused: "这个框现在不能改，没有改动。" };
    const at = find(el.value);

    if (typeof at !== "number") return at;

    try { el.setSelectionRange(at, at + part.length); } catch { return { refused: "这种框不能只改一部分，请给出完整内容重填。没有改动。" }; }

    return lost(el) ?? { editor: false };
  }

  if (!(el as HTMLElement).isContentEditable) return { refused: "这里不是能编辑的地方，没有改动。" };
  let host = el as HTMLElement;

  while (host.parentElement?.isContentEditable) host = host.parentElement;
  host.focus();
  const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT), texts: Text[] = [];

  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  const at = find(texts.map(node => node.data).join(""));

  if (typeof at !== "number") return at;
  const range = el.ownerDocument.createRange(), selection = el.ownerDocument.getSelection();
  let start = 0;

  for (const node of texts) {
    const end = start + node.length;

    if (at >= start && at < end) range.setStart(node, at - start);

    if (at + part.length > start && at + part.length <= end) range.setEnd(node, at + part.length - start);
    start = end;
  }
  selection?.removeAllRanges();
  selection?.addRange(range);

  // WHY: the words are matched on bare text, where a picture or a line break between two of them does not show, yet typing over the selection would remove it.
  if (range.cloneContents().querySelector("img,picture,video,audio,canvas,svg,iframe,input,button,[contenteditable=false]") || String(selection).split("\n").length > wanted.split("\n").length) return { refused: "这段字中间隔着图片、换行或别的东西，没有改动。请分开改两边的字。" };

  return lost(host) ?? { editor: true };
}

// WHY: filling a whole editor again to change a few words drops its links, pictures and formatting, so only the words themselves are selected and typed over; there is no fallback that writes the whole field.
export async function replaceInField(tabId: number, run: PageRun, part: string, value: string, guard?: Guard): Promise<string | null> {
  // WHY: what a password or code field holds is never shown; saying whether some words are in it would let them be guessed piece by piece.
  if ((await run(readFieldInPage, [0, SENSITIVE_FIELD_NAME.source]))?.sensitive) return "这是密码或验证码一类的框，不能只改其中几个字；要改就给出完整内容重填。没有改动。";
  const selected = await run(selectPartInPage, [part]);

  if (!selected) return "找不到这个框，没有改动。";

  if ("refused" in selected) return selected.refused;

  if (selected.editor && value.includes("\n")) return "在编辑器里只改一部分时，新内容不能换行。没有改动。";
  await guard?.();
  await insertValue(tabId, value, guard);
  guard?.noteEffect?.();
  await new Promise(resolve => setTimeout(resolve, 2 * READ_GAP_MS));

  return null;
}

export function submitProbeInPage(this: unknown, target: string | null): { refused: string } | { labels: string[] } {
  const el = this instanceof Element ? this : target ? window.__sideagent?.dom?.resolve(target) : null;

  if (!el) return { refused: "找不到这个框，没有回车。" };
  const role = (el.getAttribute("role") ?? "").toLowerCase();
  const type = el.tagName === "INPUT" ? (el as HTMLInputElement).type : "";

  if (!(type === "search" || type === "text" || role === "searchbox" || role === "combobox") || el.tagName === "TEXTAREA" || (el as HTMLElement).isContentEditable) {
    return { refused: "只有搜索框和单行文字框能「填完回车」；多行框和编辑器里回车常常就是发送，已填好，没有回车。要回车请单独按键。" };
  }
  let active = el.ownerDocument.activeElement;

  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;

  if (active !== el) return { refused: "焦点已经不在这个框上，回车会落到别处：已填好，没有回车。" };
  const textsOf = (node: Element | null) => { const words = node && globalThis.__bysTranslation?.wordsOf(node); return [(words ?? node)?.textContent ?? "", ...words?.others ?? []]; };
  const textOf = (node: Element | null) => textsOf(node)[0]!;
  const by = (el.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean).flatMap(id => textsOf(el.ownerDocument.getElementById(id)));
  const fieldLabels = "labels" in el ? [...((el as HTMLInputElement).labels ?? [])].flatMap(textsOf) : [];
  const name = [el.getAttribute("aria-label"), ...by, ...fieldLabels, el.getAttribute("placeholder"), el.getAttribute("name"), el.id, el.getAttribute("title")].join(" ");

  if (/消息|留言|回复|评论|聊天|弹幕|message|reply|comment|chat/i.test(name)) return { refused: "这个框像是发消息的，回车可能直接发出去：已填好，没有回车。要发送请点「发送」，会先问用户。" };
  const form = (el as HTMLInputElement).form ?? el.closest("form");
  let region: Element | null = form;

  if (!region) {
    region = el.parentElement;

    // WHY: display:contents 的外层没有版面，不算一层；算进去就够不到旁边的发送按钮。
    for (let boxes = 0; region?.parentElement && region.parentElement !== el.ownerDocument.body; region = region.parentElement) {
      if (getComputedStyle(region).display !== "contents" && ++boxes >= 3) break;
    }
  }

  if (!region || region === el.ownerDocument.body || region === el.ownerDocument.documentElement) return { labels: [] };
  const maybe = /发送|send|支付|付款|购买|下单|结账|pay|buy|order|checkout|purchase|[¥￥$€£]/i;
  const found = new Set<string>();

  for (const node of new Set([...(form?.elements ?? []), ...region.querySelectorAll("*")])) {
    if (node === el) continue;
    const own = node.tagName === "INPUT" ? [(node as HTMLInputElement).value] : textsOf(node);

    const labelled = (node.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean)
      .map(id => textOf(el.ownerDocument.getElementById(id))).join(" ");
    const button = node.tagName === "BUTTON" || node.getAttribute("role") === "button"
      || node.tagName === "INPUT" && ["image","submit","button"].includes((node as HTMLInputElement).type);
    for (const raw of [node.getAttribute("aria-label"), labelled, node.getAttribute("title"), node.getAttribute("alt"), ...own]) {
      const text = (raw ?? "").trim().replace(/\s+/g, " ");

      if (text && (button || text.length <= 40) && maybe.test(text)) found.add(text);
    }
  }

  return { labels: [...found] };
}
