import assert from "node:assert/strict";
import { test } from "node:test";
import { buttonPlaceInPage, commitOf } from "../../shared/commit-label.js";
import { readNamesInPage } from "../../shared/control-names.js";
import { isPayLabel, sendLabelKind } from "../../shared/mark-actions.js";
import { FakeText, h, installFakePage, type FakeElement } from "../../testing/fake-page.js";
import { enterSendButtonInPage } from "./enter-send-in-page.js";
import { submitProbeInPage } from "./fill-typing.js";
import { keyEffectInPage, payNamesNearInPage, unmarkedControlInPage } from "./key-effect-in-page.js";

const quiet = { addListener() {}, removeListener() {} };
Object.assign(globalThis, { chrome: {
  runtime: { id: "ext-test-id", getURL: (path: string) => path, onConnect: quiet, onMessage: quiet },
  tabs: { get: async (id: number) => ({ id, url: "https://site.example/", windowId: 1 }), query: async () => [], onRemoved: quiet, onUpdated: quiet, onActivated: quiet },
  windows: { get: async () => ({ id: 1, focused: true }), onFocusChanged: quiet },
  storage: { local: { get: async () => ({}), set: async () => {} }, session: { get: async () => ({}), set: async () => {} }, onChanged: quiet },
  scripting: { executeScript: async ({ func, args = [] }: { func: (...args: unknown[]) => unknown; args?: unknown[] }) => [{ result: func(...args) }] },
  debugger: { onEvent: quiet, onDetach: quiet },
}, location: { href: "https://site.example/now" } });

const { pageTranslation } = await import("./page-translation.js");
const { translationContext } = await import("../cursor-context.js");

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
