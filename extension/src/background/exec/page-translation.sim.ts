import assert from "node:assert/strict";
import { test } from "node:test";
import { h, installFakePage, type FakeElement } from "../../testing/fake-page.js";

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

test("role=button and links that act keep their own words", async () => {
  for (const control of [role("Delete this harbour"), role(...letters("Publish")), link("#", "Publish"), link(null, "Submit the form"), link("javascript:void 0", "Pay now"), link("/cart", "Buy now"), link("/c/1/delete", "Delete"), h("a", { ...inline, role: "button", href: "/cart" }, "Place your order for the chart")]) assert.deepEqual(await offered(control), [], control.textContent);
});

test("content links, cards, accordions and tables of contents are still offered", async () => {
  for (const content of [
    role("How are the soundings corrected?"), role("Captions on"), link("/story", "Delete key worn out after ten years at sea"), link("/join", "Register"), link("/guide", "Submit papers"),
    link("/pay-gap", h("h3", {}, "Pay gap")), h("p", {}, "Learn how to ", link("/help", "delete records"), "."),
  ]) assert.equal((await offered(content)).join(""), content.textContent);
  assert.deepEqual(await offered(link("#erase", "Delete a record"), h("section", { id: "erase" }, "Records are erased here.")), ["Delete a record", "Records are erased here."]);
});

test("with a translation already on the page, the original words decide", async () => {
  const shown = async (original: string, translation: string, ...before: string[]) => {
    const control = button(...before.map(text => span(text)), translation);
    const node = control.childNodes.at(-1);
    Object.assign(globalThis, { __bysTranslation: { url: "https://site.example/before", mode: "translated", blocks: new Map([[control, { segments: [{ node, original, translation }] }]]) } });
    try { return (await offered(control)).length; } finally { Object.assign(globalThis, { __bysTranslation: undefined }); }
  };
  assert.equal(await shown("How are old records cleared out here?", "删除旧记录的办法"), 1);
  assert.equal(await shown("elete the harbour record for good", "港口记录的说明和办法", "D"), 0);
});
