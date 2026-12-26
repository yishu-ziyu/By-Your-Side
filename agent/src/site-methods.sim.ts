import assert from "node:assert/strict";
import { test } from "node:test";
import type { ToolName } from "../../shared/protocol.js";
import { runSiteMethod } from "./site-methods.js";

function flomo(draft: string) {
  const memos: Array<{ id: string; text: string }> = [];
  const page = { draft }, used: string[] = [];
  const box = { getBoundingClientRect: () => ({ width: 20, height: 20 }), localName: "svg", classList: { contains: (name: string) => name === "saveBtn" } };
  const document = {
    title: "flomo",
    querySelector: (selector: string) => selector.endsWith(".tiptap") ? { get innerText() { return page.draft; } } : selector.endsWith(".pin-right") ? { children: [box] } : null,
    querySelectorAll: () => memos.map(memo => ({ innerText: memo.text, querySelector: (selector: string) => selector.startsWith("a[") ? { getAttribute: () => `/mine?memo_id=${memo.id}` } : null })),
  };
  const call = async (name: ToolName, args: Record<string, unknown>): Promise<unknown> => {
    used.push(name);
    if (name === "list_tabs") return { tabs: [{ id: 1, url: "https://v.flomoapp.com/mine", title: "flomo", working: true }] };
    if (name === "js") return { value: new Function("document", "location", `return ${String(args.code)}`)(document, { pathname: "/mine" }) };
    if (name === "fill") page.draft = String(args.value);
    if (name === "click") { memos.push({ id: "m1", text: page.draft }); page.draft = ""; }

    return {};
  };

  return { page, used, memos, add: (text: string) => runSiteMethod({ id: "flomo.add-memo", text }, { call, check() {} }) };
}

test("flomo 里有没发出的草稿：不动它，也不发送，告诉用户", async () => {
  const site = flomo("写到一半的想法\n");
  const result = await site.add("今天的要点");
  assert.equal(site.page.draft, "写到一半的想法\n");
  assert.ok(!site.used.includes("fill") && !site.used.includes("click"));
  assert.equal(result.status, "draft_present");
});

test("flomo 编辑框是空的，或留着的正是这条：照常存", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const left of ["\n", "今天的要点"]) {
    const site = flomo(left);
    const result = site.add("今天的要点");
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(500);
    assert.equal((await result).status, "observed");
    assert.deepEqual(site.memos.map(memo => memo.text), ["今天的要点"]);
  }
});
