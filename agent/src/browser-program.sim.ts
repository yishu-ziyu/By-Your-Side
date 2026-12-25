import assert from "node:assert/strict";
import { test } from "node:test";
import { runBrowserProgram } from "./browser-program.js";
import type { ToolName } from "../../shared/protocol.js";

function fakeHost() {
  const calls: Array<{ name: ToolName; params: Record<string, unknown> }> = [];
  const call = async (name: ToolName, params: Record<string, unknown>) => {
    calls.push({ name, params });
    if (name === "snapshot") return { text: "page-snap", tabId: 7 };
    if (name === "list_tabs") return { tabs: [{ id: 7, title: "Demo", url: "https://example.test/form", working: true }] };
    if (name === "js") return { value: { readyState: "complete" } };
    if (name === "dialog_info") return { dialog: null };
    return { ok: true, name };
  };
  return { calls, call };
}

test("normal statement body runs identically", async () => {
  const host = fakeHost();
  const res = await runBrowserProgram({
    code: "const r = await browser.snapshot(); return r;",
    call: host.call,
  });
  assert.deepEqual(res.value, { text: "page-snap", tabId: 7 });
  assert.equal(res.steps, 1);
  assert.equal(host.calls.length, 1);
});

test("top-level async arrow function runs and returns value", async () => {
  for (const code of [
    "async () => { const r = await browser.snapshot(); return r; }",
    "async () => { const r = await browser.snapshot(); return r; };",
    "/* lead */\n// comment\nasync () => {\n  const r = await browser.snapshot();\n  return r;\n}; // tail",
    "(async () => { const r = await browser.snapshot(); return r; })",
    "(async () => { const r = await browser.snapshot(); return r; });",
  ]) {
    const host = fakeHost();
    const res = await runBrowserProgram({ code, call: host.call });
    assert.deepEqual(res.value, { text: "page-snap", tabId: 7 }, code);
    assert.equal(res.steps, 1, code);
  }
});

test("top-level arrow receives input and handles omitted or falsy input", async () => {
  const host = fakeHost();
  const r1 = await runBrowserProgram({
    code: "async (input) => input.x * 2",
    input: { x: 21 },
    call: host.call,
  });
  assert.equal(r1.value, 42);

  const r2 = await runBrowserProgram({
    code: "async input => input.x + 3;",
    input: { x: 10 },
    call: host.call,
  });
  assert.equal(r2.value, 13);

  const r3 = await runBrowserProgram({
    code: "async (v) => v",
    input: 0,
    call: host.call,
  });
  assert.equal(r3.value, 0);

  const r4 = await runBrowserProgram({
    code: "async (input = { fallback: true }) => input",
    call: host.call,
  });
  assert.deepEqual(r4.value, { fallback: true });

  const r5 = await runBrowserProgram({
    code: "async () => input.x + 5",
    input: { x: 7 },
    call: host.call,
  });
  assert.equal(r5.value, 12);
});

test("top-level sync arrow returning object, template literal, and regex", async () => {
  const host = fakeHost();
  const r1 = await runBrowserProgram({
    code: "() => ({ ok: true })",
    call: host.call,
  });
  assert.deepEqual(r1.value, { ok: true });

  const r2 = await runBrowserProgram({
    code: "async () => { const re = /};\\//; const s = `a=${1 + 2};}`; return { re: re.test('};/'), s }; };",
    call: host.call,
  });
  assert.deepEqual(r2.value, { re: true, s: "a=3;}" });
});

test("top-level anonymous and named function expressions/declarations execute", async () => {
  const h1 = fakeHost();
  const r1 = await runBrowserProgram({
    code: "async function() { return await browser.pageInfo(); }",
    call: h1.call,
  });
  assert.equal((r1.value as { tabId: number }).tabId, 7);
  assert.equal(r1.steps, 1);

  const h2 = fakeHost();
  const r2 = await runBrowserProgram({
    code: "async function main(input) { const info = await browser.pageInfo(); return { tabId: info.tabId, n: input.n }; };",
    input: { n: 9 },
    call: h2.call,
  });
  assert.deepEqual(r2.value, { tabId: 7, n: 9 });
  assert.equal(r2.steps, 1);

  const h3 = fakeHost();
  const r3 = await runBrowserProgram({
    code: "function fact(n) { return n <= 1 ? 1 : n * fact(n - 1); }",
    input: 5,
    call: h3.call,
  });
  assert.equal(r3.value, 120);
});

test("already-invoked IIFE executes once, never twice", async () => {
  for (const code of [
    "(async () => { const r = await browser.snapshot(); return r; })()",
    "(async () => { const r = await browser.snapshot(); return r; })();",
    "(async function() { const r = await browser.snapshot(); return r; }())",
    "return await (async () => { const r = await browser.snapshot(); return r; })();",
  ]) {
    const host = fakeHost();
    const res = await runBrowserProgram({ code, call: host.call });
    assert.deepEqual(res.value, { text: "page-snap", tabId: 7 }, code);
    assert.equal(res.steps, 1, code);
    assert.equal(host.calls.length, 1, code);
  }
});

test("helper function plus statements and multi-statement programs run as body", async () => {
  const host = fakeHost();
  const r1 = await runBrowserProgram({
    code: "function add(a, b) { return a + b; }\nreturn add(1, 2);",
    call: host.call,
  });
  assert.equal(r1.value, 3);

  const r2 = await runBrowserProgram({
    code: "() => 1; return 2;",
    call: host.call,
  });
  assert.equal(r2.value, 2);

  const r3 = await runBrowserProgram({
    code: "() => 1\nreturn 2",
    call: host.call,
  });
  assert.equal(r3.value, 2);

  const r4 = await runBrowserProgram({
    code: "await browser.snapshot();",
    call: host.call,
  });
  assert.equal(r4.value, null);
  assert.equal(r4.steps, 1);
});

test("syntax errors, runtime line numbers, PAGE_GLOBALS, and unawaited calls remain intact", async () => {
  const host = fakeHost();

  await assert.rejects(
    runBrowserProgram({ code: "const a = 1;\nconst b = ;\nreturn a;", call: host.call }),
    /SyntaxError:.*at program line 2: const b = ;/,
  );

  await assert.rejects(
    runBrowserProgram({ code: "async () => {\n  const x = ;\n}", call: host.call }),
    /SyntaxError:.*at program line 2: const x = ;/,
  );

  await assert.rejects(
    runBrowserProgram({ code: "// lead\nasync () => {\n  return missingVar;\n};", call: host.call }),
    /ReferenceError:.*at program line 3: return missingVar;/,
  );

  await assert.rejects(
    runBrowserProgram({ code: "async () => window.location.href", call: host.call }),
    /no page globals such as window/,
  );

  await assert.rejects(
    runBrowserProgram({
      code: "async () => { browser.snapshot(); return 1; }",
      call: async () => new Promise(resolve => setTimeout(() => resolve({ text: "late" }), 50)),
    }),
    /Unawaited browser calls/,
  );
});

test("waiting for a list: several rows count as appeared, whether or not they can be told apart", async () => {
  let looks = 0;
  const wait = (state: string, visible: boolean[], selector = ".row", { usable = visible, truncated = false } = {}) => runBrowserProgram({
    code: `return await browser.waitFor({ selector: ${JSON.stringify(selector)}, state: "${state}", timeoutMs: 300 });`,
    call: async (name, params) => {
      if (name === "read_elements") return { truncated, elements: (String(params.selector).includes(":not(") ? usable : visible).map(shown => ({ visible: shown })) };
      if (name !== "read_element") return {};
      looks += 1;
      throw new Error(looks === 1 ? "NOT_FOUND: 未找到元素" : "AMBIGUOUS: 选择器匹配 2 个元素");
    },
  });
  for (const [state, visible] of [["visible+enabled", [false, true]], ["visible", [true, true]], ["attached", [false, false]], ["hidden", [false, false]]] as const) {
    looks = 0;
    assert.equal(((await wait(state, [...visible])).value as { ready: boolean }).ready, true, state);
  }
  looks = 1;
  await assert.rejects(wait("visible", [false, false]), /timed out/);
  await assert.rejects(wait("detached", [true, true]), /timed out/);
  await assert.rejects(wait("visible+enabled", [true, true], ".row", { usable: [] }), /timed out/, "都还不能用就继续等");
  await assert.rejects(wait("hidden", [false, false], ".row", { truncated: true }), /AMBIGUOUS/, "没看全就不说都消失了");
  await assert.rejects(wait("visible", [true, true], "text=提交"), /AMBIGUOUS/);
});
