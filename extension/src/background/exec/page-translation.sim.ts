import assert from "node:assert/strict";
import { test } from "node:test";
import { validateTranslationCommand, type TranslationScope } from "../../../../shared/page-translation.js";
import { buttonPlaceInPage, commitOf } from "../../shared/commit-label.js";
import { readNamesInPage } from "../../shared/control-names.js";
import { isPayLabel, sendLabelKind } from "../../shared/mark-actions.js";
import { FakeText, h, installFakePage, type FakeElement } from "../../testing/fake-page.js";
import { enterSendButtonInPage } from "./enter-send-in-page.js";
import { submitProbeInPage } from "./fill-typing.js";
import { keyEffectInPage, payNamesNearInPage, unmarkedControlInPage } from "./key-effect-in-page.js";

const quiet = { addListener() {}, removeListener() {} };
let cdpHandler: ((method: string, params?: Record<string, unknown>) => unknown) | null = null;
const detachListeners = new Set<(source: { tabId?: number }, reason: string) => void>();
Object.assign(globalThis, { chrome: {
  runtime: { id: "ext-test-id", getURL: (path: string) => path, onConnect: quiet, onMessage: quiet },
  tabs: { get: async (id: number) => ({ id, url: "https://site.example/", windowId: 1 }), query: async () => [], onRemoved: quiet, onUpdated: quiet, onActivated: quiet },
  windows: { get: async () => ({ id: 1, focused: true }), onFocusChanged: quiet },
  storage: { local: { get: async () => ({}), set: async () => {} }, session: { get: async () => ({}), set: async () => {} }, onChanged: quiet },
  scripting: { executeScript: async ({ func, args = [] }: { func: (...args: unknown[]) => unknown; args?: unknown[] }) => [{ result: func(...args) }] },
  debugger: {
    attach: async () => {},
    detach: async () => {},
    getTargets: async () => [],
    sendCommand: async (_target: unknown, method: string, params?: Record<string, unknown>) => cdpHandler ? cdpHandler(method, params) : {},
    onEvent: quiet,
    onDetach: { addListener: (fn: (source: { tabId?: number }, reason: string) => void) => detachListeners.add(fn), removeListener: (fn: (source: { tabId?: number }, reason: string) => void) => detachListeners.delete(fn) },
  },
}, location: { href: "https://site.example/now" } });

const { pageTranslation } = await import("./page-translation.js");
const { translationContext } = await import("../cursor-context.js");
const { invalidateAxOnRouteChange, recordAxSnapshot } = await import("../axstate.js");

const inline = { style: { display: "inline" } };
const span = (...children: Array<FakeElement | string>) => h("span", inline, ...children);
const letters = (word: string) => [...word].map(letter => span(letter));
const button = (...children: Array<FakeElement | string>) => h("button", { type: "button" }, ...children);
const role = (...children: Array<FakeElement | string>) => h("div", { role: "button" }, ...children);
const link = (href: string | null, ...children: Array<FakeElement | string>) => h("a", { ...inline, ...(href === null ? {} : { href }) }, ...children);

async function offered(...content: FakeElement[]): Promise<string[]> {
  installFakePage(h("body", {}, ...content.map(el => h("div", {}, el))));
  const { blocks } = await pageTranslation({ action: "peek", tabId: 1 }, "lead");
  return blocks.map(block => block.segments.map(segment => segment.text).join(""));
}

test("a button split into pieces is read as the word it shows", async () => {
  assert.deepEqual(await offered(button(...letters("Publish"))), []);
  assert.deepEqual(await offered(button(h("u", inline, "D"), "elete the harbour record for good")), []);
  assert.deepEqual(await offered(button(...letters("Captions"))), []);
  assert.deepEqual(await offered(button(...letters("How"), " are the soundings corrected?")), ["How are the soundings corrected?"]);
});

test("only native buttons keep their own words; links, cards, accordions and menu items are offered", async () => {
  const p = (...children: Array<FakeElement | string>) => h("p", {}, ...children);
  for (const content of [
    role("Captions on"), role("Booking changes and refund policy"), h("h3", {}, h("span", { ...inline, role: "button" }, "Registration deadlines and fees")), role(h("h3", {}, "Register of historic ships")),
    link("/cart", "Buy now"), link("#", "Publish"), link("/c/1/delete", "Delete this comment"), h("li", { role: "menuitem" }, "Delete"), h("summary", {}, "Delete account"),
    p("You can create, ", link("/docs/delete", "delete"), ", and list the records."), p("Something wrong with this page? ", link("/feedback", "Send feedback"), "."),
    p("You can ", h("em", inline, link("/d", "delete")), " the records at any time."), p("To remove it, click ", h("b", inline, link("/d", "Delete")), " in the settings page."),
  ]) assert.equal((await offered(content)).join(""), content.textContent);
  assert.deepEqual(await offered(button("Register of historic ships and every vessel")), []);
});

test("a scoped quote finds a sentence whose link reads like a command", async () => {
  installFakePage(h("body", {}, h("p", {}, "You can create, ", link("/docs/delete", "delete"), ", and list the records.")));
  const begun = await pageTranslation({ action: "begin", tabId: 1, scope: { url: location.href, quotes: ["You can create, delete, and list the records."] } }, "lead");
  assert.equal(begun.remaining, 1);
  await pageTranslation({ action: "restore", tabId: 1 }, "lead");
});

const names = (el: FakeElement) => readNamesInPage(el as unknown as Element, 0, 0).buttons;
const enter = (el: FakeElement) => {
  Object.assign(document, { activeElement: el });
  return keyEffectInPage(true, "", "data-own", sendLabelKind, enterSendButtonInPage, buttonPlaceInPage, payNamesNearInPage, unmarkedControlInPage);
};

async function translated(mode: "bilingual" | "translated", wording: (text: string) => string, ...content: FakeElement[]) {
  installFakePage(h("body", {}, ...content.map(el => h("div", {}, el))));
  Object.assign(globalThis, { __bysTranslation: undefined, __bysTranslationState: undefined });
  const { document: page } = await pageTranslation({ action: "begin", tabId: 1, mode }, "lead");
  const { blocks } = await pageTranslation({ action: "collect", tabId: 1, document: page, maxBlocks: 8 }, "lead");
  const translations = blocks.flatMap(block => block.segments.map(({ id, text }) => ({ id, text: wording(text) })));
  assert.equal((await pageTranslation({ action: "apply", tabId: 1, document: page, translations }, "lead")).applied, blocks.length);
  return () => pageTranslation({ action: "restore", tabId: 1 }, "lead");
}

for (const mode of ["bilingual", "translated"] as const) {
  test(`${mode}: clicks and keys are judged by the page's own words, whatever the translation says`, async () => {
    const controls = () => [
      link("/checkout/submit", "Place your order"), link("/c/1/delete", "Delete this comment"), h("li", { role: "menuitem" }, "Delete"), h("div", { onclick: "go()" }, "Publish"),
      h("summary", {}, "Delete account"), role(...letters("Publish")), h("li", { role: "menuitem" }, "Reply"),
    ];
    for (const wording of [() => "译文甲", () => "删除旧记录的办法"]) {
      const before = controls();
      installFakePage(h("body", {}, ...before));
      const plain = before.map(el => [names(el), enter(el)]);
      const after = controls();
      const restore = await translated(mode, wording, ...after);
      assert.ok(after.every(el => el.parentElement!.textContent.includes(wording())));
      assert.deepEqual(after.map(el => [names(el), enter(el)]), plain);
      await restore();
    }
  });

  test(`${mode}: words the page changed after the translation are the ones that count`, async () => {
    const open = h("li", { role: "menuitem" }, "Open the file"), drop = h("li", { role: "menuitem" }, "Delete");
    const restore = await translated(mode, () => "译文甲", open, drop);
    (open.childNodes[0] as FakeText).data = "Delete";
    (drop.childNodes[0] as FakeText).data = "Open the file";
    assert.deepEqual([names(open), names(drop)], [["Delete"], ["Open the file"]]);
    await restore();
  });

  test(`${mode}: what stands beside a box is read in the page's own words before Enter`, async () => {
    const box = h("input", { type: "text", "aria-label": "Note" });
    const pay = link("/pay", "Pay now"), send = role("Send");
    const restore = await translated(mode, () => "译文甲", h("div", {}, box, pay, send));
    Object.assign(box, { ownerDocument: document, type: "text" });
    const effect = enter(box);
    assert.ok(effect.pay.includes("Pay now") && effect.pay.includes("Send"));
    Object.assign(box, { value: "hello" });
    assert.equal(enter(box).send, "always");
    const probe = submitProbeInPage.call(box, null);
    assert.ok("labels" in probe && probe.labels.includes("Pay now") && probe.labels.includes("Send"));
    await restore();
  });
}

for (const mode of ["bilingual", "translated"] as const) {
  test(`${mode}: icon titles and other words the browser never shows take no part`, async () => {
    const icon = (title: string) => h("svg", inline, h("title", inline, title));
    const controls = () => [
      h("li", { role: "menuitem" }, icon("Trash icon"), "Delete"), h("li", { role: "menuitem" }, icon("Delete"), "Delete"), link("#", icon("Cart"), span("Place your order")),
      role("Publish", icon("Arrow")), role(h("canvas", inline, "Fallback"), "Pay now"), role(h("div", { style: { visibility: "hidden" } }, "Hidden"), "Delete"), role(h("div", {}, "Pay"), h("div", {}, "now")),
    ];
    const before = controls();
    installFakePage(h("body", {}, ...before));
    const plain = before.map(el => [names(el), enter(el)]);
    const after = controls(), restore = await translated(mode, () => "译文甲", ...after);
    assert.deepEqual(after.map(el => [names(el), enter(el)]), plain);
    await restore();
  });

  test(`${mode}: a translation the page copied into new text still stands for its original`, async () => {
    const text = (el: FakeElement) => el.childNodes[0] as FakeText;
    const copied: Array<[string, (el: FakeElement) => FakeElement]> = [
      ["loading label", el => { const shown = el.textContent; el.textContent = "Working"; el.textContent = shown; return el; }],
      ["clone", el => { const copy = el.cloneNode(); el.after(copy); el.remove(); return copy; }],
      ["split text", el => { const node = text(el), rest = new FakeText(node.data.slice(2)); node.data = node.data.slice(0, 2); el.insertBefore(rest, node.nextSibling); return el; }],
      ["same text in a second control", el => { const copy = h("div", { role: "button" }, el.textContent); el.after(copy); return copy; }],
    ];
    for (const [how, copy] of copied) {
      const menu = h("li", { role: "menuitem" }, "Delete"), send = role("Publish"), plain = role("移除"), later = role("取消订单");
      const restore = await translated(mode, words => words === "Delete" ? "移除" : words === "Publish" ? "公开这一篇" : words, menu, send, plain);
      const [menuCopy, sendCopy] = [copy(menu), copy(send)];
      plain.after(later);
      assert.equal(names(menuCopy)[0], "Delete", how);
      assert.equal(names(sendCopy)[0], "Publish", how);
      assert.equal(enter(sendCopy).send, "always", how);
      assert.deepEqual([names(plain), names(later)], [["移除"], ["取消订单"]], how);
      await restore();
      if (how === "clone" && mode === "translated") assert.equal(names(menuCopy)[0], "Delete", "after our own restore");
    }
  });

  test(`${mode}: a copy that could stand for several originals is judged by every one of them`, async () => {
    const open = h("li", { role: "menuitem" }, "Open the file"), drop = h("li", { role: "menuitem" }, "Delete");
    const restore = await translated(mode, () => "译文甲", open, drop);
    const copy = h("li", { role: "menuitem" }, "译文甲");
    drop.after(copy);
    assert.deepEqual(names(copy), ["Open the file", "Delete", "译文甲"]);
    await restore();
  });
}

for (const mode of ["bilingual", "translated"] as const) {
  test(`${mode}: a copied control of several lines keeps its original lines apart`, async () => {
    const lines: Record<string, string> = { "Delete": "移除", "this comment": "这条留言", "Pay": "交", "now": "费", "Publish": "公开", "it": "它", "Open": "打开", "the file": "文件" };
    const controls = () => [["Delete", "this comment"], ["Pay", "now"], ["Publish", "it"], ["Open", "the file"]].map(([first, second]) => h("li", { role: "menuitem" }, first!, h("br"), second!));
    const before = controls();
    installFakePage(h("body", {}, ...before));
    const judged = (el: FakeElement) => { const { send, acts } = enter(el); return [names(el)[0], acts[0], send]; };
    const plain = before.map(judged);
    const copies: Array<[string, (el: FakeElement) => FakeElement]> = [
      ["clone", el => el.cloneNode()],
      ["innerText in one piece", el => h("li", { role: "menuitem" }, [...el.childNodes].filter(node => node instanceof FakeText).map(node => node.textContent).join("\n"))],
    ];
    for (const [how, copy] of copies) {
      const shown = controls(), restore = await translated(mode, text => lines[text] ?? text, ...shown);
      const redrawn = shown.map(el => { const next = copy(el); el.after(next); el.remove(); return next; });
      assert.deepEqual(redrawn.map(judged), plain, how);
      if (mode === "translated") {
        await pageTranslation({ action: "display", tabId: 1, mode: "bilingual" }, "lead");
        assert.deepEqual(redrawn.map(judged), plain, how + ", then bilingual");
      }
      await restore();
    }
  });

  test(`${mode}: a copied control never loses a confirmation it asked for before it was translated`, async () => {
    const bold = (...text: string[]) => h("b", inline, ...text), menu = (...children: Array<FakeElement | string>) => h("li", { role: "menuitem" }, ...children);
    const box = (display: string, ...text: string[]) => h("span", { style: { display } }, ...text);
    const controls: Array<() => FakeElement> = [
      () => link("#", h("span", { style: { display: "flex" } }, "立即", h("wbr"), "支付")), () => role("确认", bold("付款")), () => menu("De", bold("lete")), () => menu("Pub", bold("lish")), () => menu("Publish", h("br"), "it"),
      () => menu("Delete", h("br"), "this comment"), () => menu("Publish ", bold("it")), () => menu("Delete", bold(" this comment")), () => menu(bold("Pay"), " ", bold("now")), () => menu("立即", h("br"), "支付"), () => role("Publish"), () => link("#", "Place your order"),
      ...["inline-block", "inline-flex"].flatMap(display => [["Delete", "this comment"], ["Post", "comment"], ["Pay", "now"], ["Close", "my account"]].flatMap(([first, second]) => [() => menu(box(display, first!), " ", box(display, second!)), () => role(bold(first!), " ", box(display, second!))])),
      () => role(h("div", {}, "Place"), h("div", {}, "your order")), () => role(span("Delete"), h("span", { style: { display: "inline", visibility: "hidden" } }, " gap "), span("this")), () => role("Post ", h("code", inline, "it")),
      // WHY: kept as they are, these show what a copy asks for without need.
      () => menu("Open", h("br"), "the file"), () => role("Settings"),
    ];
    const kept = (words: string[]) => (text: string) => { const said = words.shift(); return said === "=" ? text : said ?? "more"; };
    const wordings = [["移除", "这条留言"], ["go right on", "with it"], ["移 除", "移 除"], ["=", "="], ["=", "with it"], ["go on", "="], ["go  right", "with it"], ["go right ", "with it"], ["go right", " with it"], ["go\xa0right\xa0", "\xa0with it"], ["go\nright\n", "with it"], [" go right ", " with it "], ["", "with it"]];
    const like = (el: FakeElement, ...children: Array<FakeElement | string>) => { const next = h(el.tagName, { style: el.computed }, ...children); for (const [name, value] of el.attributes) next.setAttribute(name, value); return next; };
    const rebuilt = (el: FakeElement): FakeElement => like(el, ...el.childNodes.map(node => node instanceof FakeText ? node.data : rebuilt(node)));
    const drawn = (el: FakeElement) => {
      const read = (node: FakeElement | FakeText): string => node instanceof FakeText ? node.data.replace(/[ \t\n]+/g, " ") : node.tagName === "BR" ? "\n" : node.computed.visibility === "hidden" ? "" : node.hasAttribute("data-bys-translation") || node.tagName === "DIV" ? "\n" + node.childNodes.map(read).join("") + "\n" : node.childNodes.map(read).join("");
      return el.childNodes.map(read).join("").replace(/ *\n[ \n]*/g, "\n").replace(/ +/g, " ").trim();
    };
    const copies: Array<[string, (el: FakeElement) => FakeElement]> = [
      ["clone", el => el.cloneNode()], ["innerHTML", rebuilt], ["innerText", el => like(el, drawn(el))], ["innerText on one line", el => like(el, drawn(el).replace(/\s+/g, " "))], ["textContent", el => like(el, el.textContent)],
    ];
    const asks = (el: FakeElement) => {
      const read = names(el), { send, acts, pay } = enter(el);
      return Object.entries({ pay: read.some(isPayLabel), send: read.some(name => sendLabelKind(name) === "send"), commit: !!commitOf(read), keyPay: pay.some(isPayLabel), keySend: !!send, keyCommit: !!commitOf(acts) }).filter(([, on]) => on).map(([kind]) => kind);
    };
    const lost: string[] = [];
    for (const [how, copy] of copies) for (const make of controls) for (const wording of wordings) {
      const before = copy(make());
      installFakePage(h("body", {}, before));
      const needed = asks(before), shown = make(), say = kept([...wording]);
      const restore = await translated(mode, text => text.trim() ? say(text) : text, shown), next = copy(shown);
      shown.after(next); shown.remove();
      const check = (when: string) => {
        const now = asks(next), gone = needed.filter(kind => !now.includes(kind));
        if (gone.length) lost.push(`${how}${when} ${JSON.stringify(wording)} ${JSON.stringify(names(before))}: ${gone} ${JSON.stringify(names(next))}`);
      };
      check("");
      if (mode === "translated") for (const to of ["bilingual", "translated"] as const) { await pageTranslation({ action: "display", tabId: 1, mode: to }, "lead"); check(", then " + to); }
      await restore();
    }
    assert.deepEqual(lost.slice(0, 12), [], `${lost.length} lost`);
  });

  test(`${mode}: a translated control the page did not copy is judged by its own words alone`, async () => {
    const menu = (...children: Array<FakeElement | string>) => h("li", { role: "menuitem" }, ...children);
    const controls = () => [menu("Pay", h("b", inline, "ment method")), menu("Publish", h("br"), "ing guide"), menu(h("div", {}, "De"), h("div", {}, "lete"))];
    const before = controls();
    installFakePage(h("body", {}, ...before));
    const plain = before.map(names), after = controls(), restore = await translated(mode, () => "go right", ...after);
    assert.deepEqual(after.map(names), plain);
    await restore();
  });

  test(`${mode}: a translation that only moves spaces still stands for its original once copied`, async () => {
    const control = h("li", { role: "menuitem" }, "Delete ", h("b", inline, "this")), restore = await translated(mode, text => text.trim(), control), copy = control.cloneNode();
    control.after(copy); control.remove();
    assert.equal(names(copy)[0], "Delete this");
    await restore();
  });

  test(`${mode}: a line-break hint in a nested row parts no words`, async () => {
    const row = { style: { display: "flex" } }, words = () => h("span", row, "立即", h("wbr"), "支付");
    const controls = () => [link("#", words()), h("div", { ...row, role: "button" }, words())];
    const before = controls();
    installFakePage(h("body", {}, ...before));
    const plain = before.map(el => [names(el), enter(el)]), after = controls(), restore = await translated(mode, text => text === "立即" ? "Go" : "ahead", ...after);
    assert.deepEqual(before.map(names), [["立即支付"], ["立即支付"]]);
    assert.deepEqual(after.map(el => [names(el), enter(el)]), plain);
    await restore();
  });

  test(`${mode}: a nested box we read otherwise than the browser is still judged by its joined words`, async () => {
    // WHY: stands for any element the browser draws in a way this reading does not know yet.
    const odd = h("x-odd"), row = h("span", { style: { display: "flex" } }, "立即", odd, "支付"), control = link("#", row);
    for (const el of [row, control]) Object.defineProperty(el, "innerText", { get: () => el.textContent });
    const restore = await translated(mode, text => text === "立即" ? "Go" : "ahead", control);
    assert.ok(names(control).includes("立即支付"), names(control).join("|"));
    await restore();
  });
}

test("a click that lands on our own line is judged as the control under it", async () => {
  const menu = h("li", { role: "menuitem" }, "Delete"), text = h("p", {}, "Edit or ", link("/c/1/delete", "Delete"));
  const restore = await translated("bilingual", () => "译文甲", menu, text);
  assert.deepEqual(names(menu.querySelector("[data-bys-translation]")!), ["Delete"]);
  const copy = text.querySelector("[data-bys-translation]")!.querySelector("a")!;
  assert.deepEqual([names(copy), copy.getAttribute("href")], [["Delete"], "/c/1/delete"]);
  assert.equal(enter(copy).acts[0], "Delete");
  await restore();
});

test("a translation left behind by an earlier run of the extension stops clicks until it is gone", async () => {
  const menu = h("li", { role: "menuitem" }, "Delete");
  await translated("translated", () => "译文甲", menu);
  Object.assign(globalThis, { __bysTranslation: undefined, __bysTranslationState: undefined });
  await assert.rejects(translationContext(1), /原文/);
  await assert.rejects(pageTranslation({ action: "restore", tabId: 1 }, "lead"), /刷新/);
  await assert.rejects(translationContext(1), /原文/);
  const other = h("li", { role: "menuitem" }, "Delete");
  await translated("bilingual", () => "译文甲", other);
  Object.assign(globalThis, { __bysTranslation: undefined, __bysTranslationState: undefined });
  await pageTranslation({ action: "restore", tabId: 1 }, "lead");
  assert.deepEqual([other.textContent, await translationContext(1)], ["Delete", undefined]);
});

async function runScopedTranslation(
  scope: TranslationScope,
  mode: "bilingual" | "translated",
  wording: (text: string) => string,
) {
  Object.assign(globalThis, { __bysTranslation: undefined, __bysTranslationState: undefined });
  let receipt = await pageTranslation({ action: "begin", tabId: 1, mode, scope }, "lead");
  const documentToken = receipt.document;
  let guard = 0;
  while (receipt.remaining > 0 && ++guard <= 20) {
    const collected = await pageTranslation({ action: "collect", tabId: 1, document: documentToken, maxBlocks: 8 }, "lead");
    assert.ok(collected.blocks.length > 0, "expected blocks to collect while remaining > 0");
    const translations = collected.blocks.flatMap(b => b.segments.map(({ id, text }) => ({ id, text: /\p{L}/u.test(text) ? wording(text) : text })));
    receipt = await pageTranslation({ action: "apply", tabId: 1, document: documentToken, translations }, "lead");
  }
  assert.equal(receipt.remaining, 0);
  return { receipt, restore: () => pageTranslation({ action: "restore", tabId: 1 }, "lead") };
}

function buildElevenChapterVideoPage() {
  const chapters: ReadonlyArray<readonly [time: string | null, title: string, summary: string | null]> = [
    ["0:00", "Intro", "Why RAG fails"],
    ["0:42", "Setup", "Local index"],
    ["1:18", "Chunking", "Split by topic"],
    ["2:05", "Embeddings", "Dense vectors"],
    ["3:10", "Retrieval", "Top-k recall"],
    ["4:25", "Demo", "Live query"],
    ["5:40", "Reranking", "Cross-encoder pass"],
    ["6:55", "Hybrid", "BM25 plus dense"],
    ["8:10", "Evaluation", "Recall and MRR"],
    ["9:30", "Demo", null],
    [null, "Outro", null],
  ];
  const rowStyle = { style: { display: "flex" } };
  const chapterButtons = chapters.map(([time, title, summary], index) => {
    const content = summary
      ? h("div", {}, h("div", { "data-title": String(index) }, title), h("div", { "data-summary": String(index) }, summary))
      : h("span", { ...inline, "data-title": String(index) }, title);
    const children: FakeElement[] = time ? [content, h("span", { ...inline, "data-time": String(index) }, time)] : [content];
    return h("button", { type: "button", ...rowStyle, "data-chapter": String(index) }, ...children);
  });
  const list = h("ol", { id: "chapter-list" }, ...chapterButtons.map(btn => h("li", {}, btn)));
  const captionsBtn = h("button", { type: "button", id: "captions-btn" }, "Captions on");
  const deleteBtn = h("button", { type: "button", id: "delete-btn" }, "Delete chapter");
  const filterInput = h("input", { type: "text", id: "chapter-filter", value: "filter" });
  const codeSample = h("pre", {}, h("code", { id: "chapter-code" }, "const rag = index();"));
  const panel = h("section", { id: "chapters-panel" },
    h("header", {}, h("h3", {}, "Chapters"), captionsBtn, deleteBtn),
    filterInput,
    codeSample,
    list,
  );
  const articleHeadingIntro = h("h2", { id: "article-intro" }, "Intro");
  const articleHeadingEval = h("h2", { id: "article-eval" }, "Evaluation");
  const articleBody = h("p", { id: "article-body" }, "Main article prose stays untouched.");
  const article = h("article", {}, articleHeadingIntro, articleHeadingEval, articleBody);
  return { chapters, chapterButtons, list, panel, captionsBtn, deleteBtn, filterInput, codeSample, article, articleHeadingIntro, articleHeadingEval, articleBody };
}

for (const mode of ["bilingual", "translated"] as const) {
  test(`${mode}: container @e12 translates all 11 short clickable chapters, skips controls/inputs/code, keeps clicks, and restores cleanly`, async () => {
    const page = buildElevenChapterVideoPage();
    installFakePage(h("body", {}, page.article, page.panel));
    const beforePanelText = page.panel.textContent;
    const beforeArticleText = page.article.textContent;
    Object.assign(globalThis, { __sideagent: { refs: new Map<number, Element>([[12, page.panel as unknown as Element]]) } });

    const { receipt, restore } = await runScopedTranslation(
      { url: location.href, targets: ["@e12"] },
      mode,
      text => `译：${text}`,
    );

    // WHY: 1 panel heading + 11 chapter titles + 9 chapter summaries = 21 blocks.
    assert.equal(receipt.translated, 21);
    assert.equal(receipt.remaining, 0);
    assert.equal(page.article.textContent, beforeArticleText);
    assert.equal(page.article.querySelectorAll("[data-bys-translation]").length, 0);

    for (let i = 0; i < page.chapters.length; i++) {
      const [time, title, summary] = page.chapters[i]!;
      const btn = page.chapterButtons[i]!;
      assert.ok(btn.textContent.includes(`译：${title}`), `chapter ${i} title missing translation`);
      if (summary) assert.ok(btn.textContent.includes(`译：${summary}`), `chapter ${i} summary missing translation`);
      if (time) assert.equal(btn.querySelector(`[data-time="${i}"]`)?.textContent, time, `chapter ${i} timestamp mutated`);
      if (mode === "bilingual") {
        const outputs = btn.querySelectorAll('[data-bys-translation="true"]');
        assert.equal(outputs.length, summary ? 2 : 1, `chapter ${i} bilingual output count`);
        for (const out of outputs) assert.equal(out.closest("button"), btn, "translated line must stay clickable inside its chapter button");
      }
    }

    assert.equal(page.captionsBtn.textContent, "Captions on");
    assert.equal(page.deleteBtn.textContent, "Delete chapter");
    assert.equal(page.codeSample.textContent, "const rag = index();");
    assert.equal(page.filterInput.getAttribute("value"), "filter");

    await restore();
    assert.equal(page.panel.textContent, beforePanelText);
    assert.equal(page.panel.querySelectorAll("[data-bys-translation]").length, 0);
  });
}

test("single-element @ref and loc=css: translate duplicate short entries with zero conflict while keeping pure quotes backward compatible", async () => {
  const dupA = h("p", { id: "dup-a" }, "Shared note.");
  const dupB = h("p", { id: "dup-b" }, "Shared note.");
  const dupC = h("p", { id: "dup-c" }, "Shared note.");
  const ch1 = h("button", { type: "button", id: "only-chapter", style: { display: "flex" } },
    h("div", {}, h("div", {}, "Intro"), h("div", {}, "First overview")),
    h("span", inline, "0:00"),
  );
  const ch2 = h("button", { type: "button", id: "other-chapter", style: { display: "flex" } },
    h("div", {}, h("div", {}, "Intro"), h("div", {}, "Second overview")),
    h("span", inline, "2:00"),
  );
  installFakePage(h("body", {}, dupA, dupB, dupC, h("ol", {}, h("li", {}, ch1), h("li", {}, ch2))));
  Object.assign(globalThis, { __sideagent: { refs: new Map<number, Element>([[15, dupB as unknown as Element], [16, ch1 as unknown as Element]]) } });

  await assert.rejects(
    pageTranslation({ action: "begin", tabId: 1, scope: { url: location.href, quotes: ["Shared note."] } }, "lead"),
    /在页面上有 3 处/,
  );

  const singleP = await runScopedTranslation({ url: location.href, targets: ["@15"] }, "bilingual", text => `译：${text}`);
  assert.equal(singleP.receipt.translated, 1);
  assert.equal(dupA.textContent, "Shared note.");
  assert.ok(dupB.textContent.includes("译：Shared note."));
  assert.equal(dupC.textContent, "Shared note.");
  await singleP.restore();

  const singleCh = await runScopedTranslation({ url: location.href, targets: ["loc=css:#only-chapter"] }, "bilingual", text => `译：${text}`);
  assert.equal(singleCh.receipt.translated, 2);
  assert.ok(ch1.textContent.includes("译：Intro") && ch1.textContent.includes("译：First overview"));
  assert.equal(ch2.textContent, "IntroSecond overview2:00");
  await singleCh.restore();
});

test("clickable block/flex <a> and role=button chapter rows keep each chapter isolated and clickable", async () => {
  const rowA = h("a", { href: "#t=0", style: { display: "flex" } }, span("Intro"), span("0:00"));
  const rowB = h("a", { href: "#t=45", style: { display: "flex" } }, span("Setup"), span("0:45"));
  const rowC = h("div", { role: "button", style: { display: "flex" } }, span("Retrieval"), span("1:30"));
  const container = h("div", { id: "link-chapters" }, rowA, rowB, rowC);
  installFakePage(h("body", {}, container));
  Object.assign(globalThis, { __sideagent: { refs: new Map<number, Element>([[21, container as unknown as Element]]) } });

  const { receipt, restore } = await runScopedTranslation({ url: location.href, targets: ["@21"] }, "bilingual", text => `译：${text}`);
  assert.equal(receipt.translated, 3);
  assert.equal(rowA.querySelectorAll('[data-bys-translation="true"]').length, 1);
  assert.equal(rowB.querySelectorAll('[data-bys-translation="true"]').length, 1);
  assert.equal(rowC.querySelectorAll('[data-bys-translation="true"]').length, 1);
  assert.equal(rowA.querySelector('[data-bys-translation="true"]')?.closest("a"), rowA);
  assert.equal(rowC.querySelector('[data-bys-translation="true"]')?.closest('[role="button"]'), rowC);
  await restore();
  assert.equal(container.querySelectorAll("[data-bys-translation]").length, 0);
});

test("sibling short chapter buttons are offered while toolbars, guarded controls, inputs, and mixed section controls stay skipped", async () => {
  const rightTimed = h("ol", {},
    h("li", {}, h("button", { type: "button", style: { display: "flex" } }, span("Intro"), span("0:00"))),
    h("li", {}, h("button", { type: "button", style: { display: "flex" } }, span("Setup"), span("0:42"))),
  );
  const siblingTimed = h("ol", {},
    h("li", {}, button("Intro"), span("0:00")),
    h("li", {}, button("Chunking"), span("1:10")),
  );
  const toolbar = h("div", { role: "toolbar" }, button("Play"), button("Mute"), button("Captions on"));
  const modalActions = h("div", {}, button("Cancel"), button("Save"));
  const mixedSection = h("section", {},
    h("h2", {}, button("How are the soundings corrected?")),
    h("ul", {}, h("li", {}, link("/data", "Harbour notes"))),
    h("div", {}, "Sidebar summary"),
    button("Pay $20 now and keep the chart"),
    button("Yes, delete my account permanently"),
    button("Order of the soundings explained step by step"),
    button("Captions on"),
  );

  const rightTexts = await offered(rightTimed);
  assert.deepEqual(rightTexts, ["Intro", "Setup"]);
  const siblingTexts = await offered(siblingTimed);
  assert.deepEqual(siblingTexts, ["Intro", "Chunking"]);
  assert.deepEqual(await offered(toolbar), []);
  assert.deepEqual(await offered(modalActions), []);
  const mixedTexts = await offered(mixedSection);
  assert.ok(mixedTexts.includes("Order of the soundings explained step by step"));
  assert.ok(!mixedTexts.includes("Captions on"));
  assert.ok(!mixedTexts.includes("Pay $20 now and keep the chart"));

  const guardedBtn = h("button", { type: "button", id: "pay-now" }, "Pay $20 now");
  const codeEl = h("code", { id: "raw-code" }, "const x = 1;");
  const inputEl = h("input", { type: "text", id: "raw-input", value: "hello" });
  installFakePage(h("body", {}, guardedBtn, codeEl, inputEl));
  Object.assign(globalThis, { __sideagent: { refs: new Map<number, Element>([[31, guardedBtn as unknown as Element], [32, codeEl as unknown as Element], [33, inputEl as unknown as Element]]) } });

  await assert.rejects(pageTranslation({ action: "begin", tabId: 1, scope: { url: location.href, targets: ["@31"] } }, "lead"), /操作按钮/);
  await assert.rejects(pageTranslation({ action: "begin", tabId: 1, scope: { url: location.href, targets: ["@32"] } }, "lead"), /输入框或代码区/);
  await assert.rejects(pageTranslation({ action: "begin", tabId: 1, scope: { url: location.href, targets: ["@33"] } }, "lead"), /输入框或代码区/);
});

test("targets and quotes coexist cleanly, validate scope requirements, and resolve AX snapshot refs without DOM mutation", async (t) => {
  t.after(() => {
    cdpHandler = null;
    invalidateAxOnRouteChange(1);
    for (const listener of detachListeners) listener({ tabId: 1 }, "target_closed");
  });

  assert.doesNotThrow(() => validateTranslationCommand({ action: "begin", scope: { url: "https://site.example/now", quotes: ["Hello"] } }));
  assert.doesNotThrow(() => validateTranslationCommand({ action: "begin", scope: { url: "https://site.example/now", targets: ["@e12"] } }));
  assert.doesNotThrow(() => validateTranslationCommand({ action: "begin", scope: { url: "https://site.example/now", targets: ["@12"], quotes: ["Hello"] } }));
  assert.throws(() => validateTranslationCommand({ action: "begin", scope: { url: "https://site.example/now" } }), /限定翻译/);
  assert.throws(() => validateTranslationCommand({ action: "begin", scope: { url: "https://site.example/now", targets: [], quotes: [] } }), /限定翻译/);

  const chBox = h("ol", { id: "ax-chapters" },
    h("li", {}, h("button", { type: "button", style: { display: "flex" } }, span("Intro"), span("0:00"))),
    h("li", {}, h("button", { type: "button", style: { display: "flex" } }, span("Wrap up"), span("3:20"))),
  );
  const dupOutside = h("h2", {}, "Intro");
  const footnote = h("p", { id: "footnote" }, "Unique footnote paragraph.");
  installFakePage(h("body", {}, dupOutside, chBox, footnote));

  recordAxSnapshot(1, [42]);
  cdpHandler = (method, params) => {
    if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "frame-main" } } };
    if (method === "Page.createIsolatedWorld") return { executionContextId: 7 };
    if (method === "DOM.resolveNode" && params?.backendNodeId === 42) return { object: { objectId: "obj-42" } };
    if (method === "Runtime.callFunctionOn" && params?.objectId === "obj-42") return { result: { value: ["#ax-chapters"] } };
    return {};
  };

  await assert.rejects(
    pageTranslation({ action: "begin", tabId: 1, scope: { url: location.href, targets: ["@999"] } }, "lead"),
    (err: unknown) => err instanceof Error && /已过期|不属于/.test(err.message) && (err as { executionFact?: string }).executionFact === "not_executed",
  );

  const { receipt, restore } = await runScopedTranslation(
    { url: location.href, targets: ["@e42"], quotes: ["Intro", "Unique footnote paragraph."] },
    "bilingual",
    text => `译：${text}`,
  );
  assert.equal(receipt.translated, 3);
  assert.ok(chBox.textContent.includes("译：Intro") && chBox.textContent.includes("译：Wrap up"));
  assert.ok(footnote.textContent.includes("译：Unique footnote paragraph."));
  assert.equal(dupOutside.textContent, "Intro");
  await restore();
});

test("AX scoped target inside an open ShadowRoot collects, translates, and restores text cleanly", async (t) => {
  t.after(() => {
    cdpHandler = null;
    invalidateAxOnRouteChange(1);
    for (const listener of detachListeners) listener({ tabId: 1 }, "target_closed");
  });

  const shadowP = h("p", {}, "Shadow chapter overview inside open shadow root.");
  const shadowList = h("div", { id: "shadow-chapters" }, shadowP);
  const host = h("div", { id: "shadow-host" });
  const fakeShadowRoot = Object.assign(h("shadow-root", {}, shadowList), { nodeType: 11, host });
  for (const el of [shadowList, shadowP]) {
    el.getRootNode = () => fakeShadowRoot as unknown as Document;
  }
  (host as unknown as { shadowRoot: unknown }).shadowRoot = fakeShadowRoot;
  const lightOutside = h("p", {}, "Outside light DOM paragraph.");
  installFakePage(h("body", {}, lightOutside, host));

  recordAxSnapshot(1, [77]);
  cdpHandler = (method, params) => {
    if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "frame-main" } } };
    if (method === "Page.createIsolatedWorld") return { executionContextId: 9 };
    if (method === "DOM.resolveNode" && params?.backendNodeId === 77) return { object: { objectId: "obj-77" } };
    if (method === "Runtime.callFunctionOn" && params?.objectId === "obj-77") {
      return { result: { value: ["#shadow-host", { childIndex: 0 }] } };
    }
    return {};
  };

  const { receipt, restore } = await runScopedTranslation(
    { url: location.href, targets: ["@e77"] },
    "bilingual",
    text => `译：${text}`,
  );
  assert.equal(receipt.translated, 1);
  assert.ok(shadowP.textContent.includes("译：Shadow chapter overview inside open shadow root."));
  assert.equal(lightOutside.textContent, "Outside light DOM paragraph.");
  await restore();
  assert.equal(shadowP.textContent, "Shadow chapter overview inside open shadow root.");
});

for (const mode of ["bilingual", "translated"] as const) {
  test(`${mode}: targeting an inline element inside a larger paragraph translates only that inline subtree`, async () => {
    const selected = h("span", { ...inline, id: "selected" }, "Translate this");
    const paragraph = h("p", {}, selected, " BUT LEAVE THIS ALONE");
    installFakePage(h("body", {}, paragraph));

    const { receipt, restore } = await runScopedTranslation(
      { url: location.href, targets: ["#selected"] },
      mode,
      text => `译：${text}`,
    );
    assert.equal(receipt.translated, 1);
    assert.ok(selected.textContent.includes("译：Translate this"));
    assert.equal(paragraph.textContent.includes("译： BUT LEAVE THIS ALONE"), false);
    assert.ok(paragraph.textContent.includes("BUT LEAVE THIS ALONE"));
    if (mode === "translated") {
      assert.equal(selected.textContent, "译：Translate this");
      assert.equal(paragraph.textContent, "译：Translate this BUT LEAVE THIS ALONE");
    }
    await restore();
    assert.equal(paragraph.textContent, "Translate this BUT LEAVE THIS ALONE");
  });
}

test("translated: narrowing scope onto an inline descendant of an already-translated paragraph preserves Original on restore", async () => {
  const selected = h("span", { ...inline, id: "selected" }, "Original");
  const paragraph = h("p", { id: "whole-p" }, selected, " outside");
  installFakePage(h("body", {}, paragraph));

  // WHY: first translate the full paragraph in translated-only mode, then narrow scope onto #selected without losing the true original text.
  Object.assign(globalThis, { __bysTranslation: undefined, __bysTranslationState: undefined });
  let receipt = await pageTranslation({ action: "begin", tabId: 1, mode: "translated" }, "lead");
  const collected1 = await pageTranslation({ action: "collect", tabId: 1, document: receipt.document, maxBlocks: 8 }, "lead");
  await pageTranslation({
    action: "apply",
    tabId: 1,
    document: receipt.document,
    translations: collected1.blocks.flatMap(b => b.segments.map(s => ({ id: s.id, text: `初译：${s.text}` }))),
  }, "lead");
  assert.equal(selected.textContent, "初译：Original");

  receipt = await pageTranslation({ action: "begin", tabId: 1, mode: "translated", scope: { url: location.href, targets: ["#selected"] } }, "lead");
  const collected2 = await pageTranslation({ action: "collect", tabId: 1, document: receipt.document, maxBlocks: 8 }, "lead");
  assert.deepEqual(collected2.blocks.flatMap(b => b.segments.map(s => s.text)), ["Original"]);
  await pageTranslation({
    action: "apply",
    tabId: 1,
    document: receipt.document,
    translations: collected2.blocks.flatMap(b => b.segments.map(s => ({ id: s.id, text: `精译：${s.text}` }))),
  }, "lead");
  assert.equal(selected.textContent, "精译：Original");
  assert.equal(paragraph.textContent, "精译：Original outside");

  await pageTranslation({ action: "restore", tabId: 1 }, "lead");
  assert.equal(selected.textContent, "Original");
  assert.equal(paragraph.textContent, "Original outside");
});

test("overlapping targets (#p and its descendant #s) normalize cleanly into a single non-competing block", async () => {
  const inner = h("span", { ...inline, id: "s" }, "Inside");
  const outer = h("p", { id: "p" }, inner, " outside");
  installFakePage(h("body", {}, outer));

  const { receipt, restore } = await runScopedTranslation(
    { url: location.href, targets: ["#p", "#s"] },
    "translated",
    text => `译：${text}`,
  );
  assert.equal(receipt.remaining, 0);
  assert.equal(receipt.translated, 1);
  assert.equal(inner.textContent, "译：Inside");
  assert.equal(outer.textContent, "译：Inside译： outside");
  await restore();
  assert.equal(outer.textContent, "Inside outside");
});

test("container with direct text alongside nested paragraph translates both distinct blocks without dropping the nested paragraph", async () => {
  const nested = h("p", {}, "Important nested paragraph");
  const box = h("div", { id: "selected" }, "Introduction", nested);
  installFakePage(h("body", {}, box));

  const { receipt, restore } = await runScopedTranslation(
    { url: location.href, targets: ["#selected"] },
    "bilingual",
    text => `译：${text}`,
  );
  assert.equal(receipt.remaining, 0);
  assert.equal(receipt.translated, 2);
  assert.ok(box.textContent.includes("译：Introduction"));
  assert.ok(nested.textContent.includes("译：Important nested paragraph"));
  await restore();
  assert.equal(box.textContent, "IntroductionImportant nested paragraph");
});

for (const mode of ["bilingual", "translated"] as const) {
  test(`${mode}: inline target with direct text and nested paragraph binds cleanly across multiple paragraph groups`, async () => {
    const desc = h("p", {}, "Article description");
    const link = h("a", { ...inline, id: "selected", href: "/article" }, "Article title", desc);
    const wrap = h("div", {}, link, " untouched sibling");
    installFakePage(h("body", {}, wrap));

    const { receipt, restore } = await runScopedTranslation(
      { url: location.href, targets: ["#selected"] },
      mode,
      text => `译：${text}`,
    );
    assert.equal(receipt.remaining, 0);
    assert.equal(receipt.translated, 2);
    assert.ok(link.textContent.includes("译：Article title"));
    assert.ok(desc.textContent.includes("译：Article description"));
    assert.equal(wrap.textContent.includes("译： untouched sibling"), false);
    assert.ok(wrap.textContent.includes("untouched sibling"));
    await restore();
    assert.equal(wrap.textContent, "Article titleArticle description untouched sibling");
  });
}

test("长页面 (>64 段) 含大量短按钮侧栏时按视口挂标并在滚动后补标，且局部选中操作按钮空子节点仍准确拒译", async () => {
  const sidebarItems = Array.from({ length: 40 }, (_, i) => h("li", {}, button(span(`Topic ${i}`), span("Note"))));
  const sidebar = h("aside", {}, h("ul", {}, ...sidebarItems));
  const nearParagraphs = Array.from({ length: 12 }, (_, i) => h("p", { id: `near-${i}`, rect: [0, i * 40, 600, 30] }, `Near viewport paragraph ${i} with prose.`));
  const farParagraphs = Array.from({ length: 80 }, (_, i) => h("p", { id: `far-${i}`, rect: [0, 5_000 + i * 40, 600, 30] }, `Offscreen paragraph ${i} far below fold.`));
  const guardedInner = h("span", { ...inline, id: "pay-inner" });
  const guardedOuter = h("button", { type: "button", id: "pay-btn" }, "Pay $50 now", guardedInner);

  installFakePage(h("body", {}, sidebar, h("main", {}, ...nearParagraphs, ...farParagraphs, guardedOuter)), { width: 1200, height: 800 });
  Object.assign(globalThis, { __bysTranslation: undefined, __bysTranslationState: undefined });

  await assert.rejects(
    pageTranslation({ action: "begin", tabId: 1, scope: { url: location.href, targets: ["#pay-inner"] } }, "lead"),
    /操作按钮/,
  );

  const begun = await pageTranslation({ action: "begin", tabId: 1, mode: "bilingual" }, "lead");
  assert.equal(begun.remaining, 92, "40 个无时间戳短名侧栏按钮与付款按钮均应作为控件跳过，仅翻译 92 段正文");
  assert.equal(begun.controls, 41);
  assert.ok(nearParagraphs.every(p => p.querySelector('[data-bys-translation="pending"]') !== null), "视口附近段落应在 begin 立即挂上等待骨架");
  assert.ok(farParagraphs.every(p => p.querySelector('[data-bys-translation="pending"]') === null), "远离视口数千像素的离屏段落不在 begin 提前插入数千个动画节点");

  const firstBatch = await pageTranslation({ action: "collect", tabId: 1, document: begun.document, maxBlocks: 4 }, "lead");
  assert.deepEqual(firstBatch.blocks.map(b => b.segments[0]!.text), nearParagraphs.slice(0, 4).map(p => p.childNodes[0]!.textContent));

  // WHY: simulate scrolling down into the far section (bringing farParagraphs into near-viewport range) and verify rank & pending marks refresh.
  for (let i = 0; i < farParagraphs.length; i++) farParagraphs[i]!.rect = [0, 100 + i * 40, 600, 30];
  for (let i = 0; i < nearParagraphs.length; i++) nearParagraphs[i]!.rect = [0, -5_000 - i * 40, 600, 30];
  Object.assign(globalThis, { scrollY: 5_000 });

  const scrolledBatch = await pageTranslation({ action: "collect", tabId: 1, document: begun.document, maxBlocks: 4 }, "lead");
  assert.deepEqual(scrolledBatch.blocks.map(b => b.segments[0]!.text), farParagraphs.slice(0, 4).map(p => p.textContent.trim()));
  assert.ok(farParagraphs[0]!.querySelector('[data-bys-translation="pending"]') !== null, "滚动进入视口区域后自动补齐等待骨架");

  await pageTranslation({ action: "restore", tabId: 1 }, "lead");
  Object.assign(globalThis, { scrollY: 0 });
  assert.equal(document.querySelectorAll("[data-bys-translation]").length, 0);

  const inlineA = h("span", { ...inline, id: "inline-a" }, "First selected phrase");
  const inlineB = h("span", { ...inline, id: "inline-b" }, "Second selected phrase");
  const sharedP = h("p", { id: "shared-p" }, inlineA, " outside ", inlineB);
  installFakePage(h("body", {}, sharedP), { width: 1200, height: 800 });
  Object.assign(globalThis, { __bysTranslation: undefined, __bysTranslationState: undefined });

  const inlineBegun = await pageTranslation({ action: "begin", tabId: 1, mode: "translated", scope: { url: location.href, targets: ["#inline-a", "#inline-b"] } }, "lead");
  assert.equal(inlineBegun.remaining, 2);
  const inlineBatch = await pageTranslation({ action: "collect", tabId: 1, document: inlineBegun.document, maxBlocks: 4 }, "lead");
  assert.deepEqual(inlineBatch.blocks.map(b => b.segments[0]!.text), ["First selected phrase", "Second selected phrase"]);
  await pageTranslation({ action: "restore", tabId: 1 }, "lead");
});
