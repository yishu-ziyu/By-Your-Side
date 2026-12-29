import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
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

test("waiting asks whether any match has appeared; acting still needs exactly one", async () => {
  const asked: unknown[] = [];
  await runBrowserProgram({
    code: 'await browser.waitFor({ selector: ".row", timeoutMs: 300 }); await browser.read_element({ target: ".row" });',
    call: async (_name, params) => { asked.push(params.any); return { properties: { visible: true, enabled: true } }; },
  });
  assert.deepEqual(asked, [true, true, true, undefined]);
});

test("a page read hands the program the value itself; the older .value still reaches it", async () => {
  const read = async (value: unknown, code: string) => (await runBrowserProgram({ code: `const r = await browser.js({ code: "x" }); ${code}`, call: async () => ({ value }) })).value;
  assert.equal(await read("Choose Tuesday", 'return `[aria-label="${r}"]`;'), '[aria-label="Choose Tuesday"]');
  assert.deepEqual(await read({ found: true }, "return [r.found, r.value.found, r];"), [true, true, { found: true }]);
  assert.deepEqual(await read(["a", "b"], "return [r.map(x => x + 1), r.value.length];"), [["a1", "b1"], 2]);
  assert.deepEqual(await read(3, "return [r + 1, r.value + 1];"), [4, 4]);
  assert.deepEqual(await read("text", "return [r, r.value, r.value.length];"), ["text", "text", 4]);
  assert.deepEqual(await read({ value: "page" }, "return r.value;"), "page");
  assert.deepEqual([await read(undefined, "return r;"), await read(null, "return r;"), await read(false, "return r ? 1 : 2;")], [null, null, 2]);
});

test("searching a long page for a word with its surroundings finishes; an endless loop is still stopped, with a way out", async (t) => {
  let now = 0;
  t.mock.method(Date, "now", () => ++now);
  const text = "The council recorded new permits and warned that delays would hurt smaller families first. ".repeat(100) + "See the LICENSE file.";
  const found = await runBrowserProgram({
    code: "const r = await browser.fetch({ url: 'https://example.test/' }); return r.text.match(/.{0,100}(?:defaultBranch|LICENSE|README).{0,180}/gi).length;",
    call: async () => ({ status: 200, text }),
  });
  assert.equal(found.value, 1);
  await assert.rejects(runBrowserProgram({ code: "while (true) {}", call: async () => ({}) }), /indexOf and slice/);
});

test("event-driven wakeup drains multi-step calls, Promise.all, dense microtasks, and preserves browser facade", async () => {
  const ac = new AbortController();
  let n = 0;
  const res = await runBrowserProgram({
    code: `
      const keys = Object.keys(browser);
      const frozen = Object.isFrozen(browser);
      let seq = 0;
      for (let i = 0; i < 20; i++) {
        const r = await browser.js({ code: "i" });
        seq += r.v;
      }
      const [a, b] = await Promise.all([browser.js({ code: "a" }), browser.js({ code: "b" })]);
      let micro = 0;
      for (let i = 0; i < 2500; i++) micro += await Promise.resolve(1);
      return { hasJs: keys.includes("js"), hasSnapshot: keys.includes("snapshot"), frozen, seq, pair: [a.v, b.v], micro };
    `,
    signal: ac.signal,
    call: async () => ({ value: { v: ++n } }),
  });
  assert.deepEqual(res.value, { hasJs: true, hasSnapshot: true, frozen: true, seq: 210, pair: [21, 22], micro: 2500 });
  assert.equal(res.steps, 22);
  assert.equal(getEventListeners(ac.signal, "abort").length, 0);

  await assert.rejects(
    runBrowserProgram({ code: "await browser.noSuchMethod({});", call: async () => ({}) }),
    /browser\.noSuchMethod is not a browser method/,
  );
});

test("AbortSignal cancels pending host calls, unresolving promises, sleep, and dense microtask loops without leaking listeners", async () => {
  const acHost = new AbortController();
  let calls = 0;
  setTimeout(() => acHost.abort(), 20);
  await assert.rejects(
    runBrowserProgram({
      code: 'await browser.js({ code: "1" }); await browser.js({ code: "2" }); return 1;',
      signal: acHost.signal,
      call: async () => {
        calls++;
        return new Promise((_, reject) => {
          const onAbort = () => reject(new Error("host cancelled"));
          if (acHost.signal.aborted) return onAbort();
          acHost.signal.addEventListener("abort", onAbort, { once: true });
        });
      },
    }),
    /aborted|host cancelled/,
  );
  assert.equal(calls, 1);
  assert.equal(getEventListeners(acHost.signal, "abort").length, 0);

  const acPending = new AbortController();
  setTimeout(() => acPending.abort(), 20);
  await assert.rejects(
    runBrowserProgram({ code: "await new Promise(() => {});", signal: acPending.signal, call: async () => ({}) }),
    /aborted/,
  );
  assert.equal(getEventListeners(acPending.signal, "abort").length, 0);

  const acSleep = new AbortController();
  setTimeout(() => acSleep.abort(), 20);
  await assert.rejects(
    runBrowserProgram({ code: "await browser.sleep({ ms: 5000 }); return 1;", signal: acSleep.signal, call: async () => ({}) }),
    /aborted/,
  );
  assert.equal(getEventListeners(acSleep.signal, "abort").length, 0);

  const acMicro = new AbortController();
  setTimeout(() => acMicro.abort(), 30);
  await assert.rejects(
    runBrowserProgram({ code: "while (true) { await Promise.resolve(); }", signal: acMicro.signal, call: async () => ({}) }),
    /aborted/,
  );
  assert.equal(getEventListeners(acMicro.signal, "abort").length, 0);
});

test("timeoutMs expires pending promises, respects sleep wait credit, and stops infinite microtask loops at 1s CPU budget", async (t) => {
  const ac = new AbortController();
  await assert.rejects(
    runBrowserProgram({ code: "await new Promise(() => {});", timeoutMs: 60, signal: ac.signal, call: async () => ({}) }),
    /timed out/,
  );
  assert.equal(getEventListeners(ac.signal, "abort").length, 0);

  const slept = await runBrowserProgram({
    code: "return await browser.sleep({ ms: 120 });",
    timeoutMs: 80,
    call: async () => ({}),
  });
  assert.deepEqual(slept.value, { waitedMs: 120 });

  let now = 0;
  t.mock.method(Date, "now", () => ++now);
  await assert.rejects(
    runBrowserProgram({
      code: "while (true) { await Promise.resolve(); }",
      timeoutMs: 60_000,
      call: async () => ({}),
    }),
    /computed for over 1 second/,
  );
});

test("未等待的操作在脚本返回时被拒绝，不能先派发给浏览器", async () => {
  const host = fakeHost();
  await assert.rejects(runBrowserProgram({ code: "browser.snapshot(); return 1;", call: host.call }), /Unawaited browser calls/);
  assert.deepEqual(host.calls, []);
});

test("长网页逐段读取后，只有实际读到的各段进入引用来源", async () => {
  const url = "https://github.com/cli/cli", text = "a".repeat(9000) + "b".repeat(3000);
  const reads: Array<{url:string;text:string}> = [];
  await runBrowserProgram({
    code: `for (const offset of [0,9000]) await browser.siteMethod({id:"github.repository",section:"text",offset});`,
    call: async (name, args) => name === "list_tabs" ? {tabs:[{id:7,working:true,url}]} :
      {tabId:7,url,text:text.slice(0,Number(args.max)),totalChars:text.length},
    onStep(step) { if (step.read) reads.push(step.read); },
  });
  assert.deepEqual(reads.map(read => [read.url, read.text.length]), [[url,9000],[url,3000]]);
});

test("不透明读取与提交结果未知分开记录，403 不臆断登录状态",async()=>{
  const failures:Array<string|undefined>=[];
  for(const [method,status] of [["GET",0],["POST",0],["GET",403]]) {
    await runBrowserProgram({
      code:`return browser.fetch({url:"https://example.com/",method:"${method}"})`,
      call:async()=>({ok:false,status,url:"https://example.com/",text:""}),
      onStep:step=>{if(step.phase==="end") failures.push(step.reason);},
    });
  }
  assert.deepEqual(failures,["没拿到内容（0）",undefined,"访问被拒绝（403）"]);
});

test("直接读元素仍须唯一定位，等待专用选项不会被转发",async()=>{
  const calls:Record<string,unknown>[]=[];
  await runBrowserProgram({code:'return browser.readElement({target:".row",any:true})',call:async(_name,params)=>{calls.push(params);return {};}});
  assert.deepEqual(calls,[{target:".row"}]);
});

test("导航后补读标记独立步骤和明确的失败信息",async()=>{
  for(const fails of [true,false]){
    const steps:string[]=[];
    const result=await runBrowserProgram({
      code:'return await browser.navigate({url:"https://a.example/"})',
      call:async(name)=>{
        if(name==="navigate")return {url:"https://a.example/",readiness:"complete",workingTabId:5};
        if(fails)throw new Error("unavailable");
        return {text:"正文",tabId:5,url:"https://a.example/"};
      },
      onStep:step=>{if(step.name==="snapshot")steps.push(step.phase);},
    });
    assert.deepEqual(steps,["start","end"]);
    assert.match(JSON.stringify(result.value),fails?/snapshot.*unavailable/i:/正文/);
  }
});

test("跨页脚本读出的敏感内容不直接传给后续填写，普通内容仍能传递",async()=>{
  const writes:unknown[]=[];
  const call=async(name: ToolName,p:Record<string,unknown>)=>{
    if(name==="js")return {value:{form:{password:"sample",city:"杭州"}}};
    if(name==="fill")writes.push(p.value);
    return {};
  };
  const run=(key:string)=>runBrowserProgram({code:'const data=await browser.js({tabId:1,code:"read"});await browser.fill({tabId:2,target:"#input",value:data.form.'+key+'});',call});
  await assert.rejects(run("password"),/敏感/);
  assert.deepEqual(writes,[]);
  await run("city");
  assert.deepEqual(writes,["杭州"]);
});
