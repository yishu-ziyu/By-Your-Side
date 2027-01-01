import assert from "node:assert/strict";
import { test } from "node:test";
import { h, installFakePage, type FakeElement } from "../../testing/fake-page.js";

function setupReadElementsMock(body: FakeElement) {
  installFakePage(body);

  let qsaCalls = 0;
  const rawDoc = globalThis.document as unknown as {
    querySelectorAll: (sel: string) => FakeElement[];
    body: FakeElement;
    documentElement: FakeElement;
    getElementById?: (id: string) => FakeElement | null;
    baseURI?: string;
  };
  const origQsa = rawDoc.querySelectorAll.bind(rawDoc);
  rawDoc.querySelectorAll = (sel: string) => {
    qsaCalls += 1;
    if (sel.includes(">")) {
      const parts = sel.split(">").map(s => s.trim());
      let cur: FakeElement[] = parts[0] === "body" ? [rawDoc.body] : origQsa(parts[0]!);
      for (let i = 1; i < parts.length; i += 1) {
        const part = parts[i]!;
        const nthMatch = /^([a-z0-9-]+):nth-child\((\d+)\)$/i.exec(part);
        const next: FakeElement[] = [];
        for (const parent of cur) {
          if (nthMatch) {
            const child = parent.children[Number(nthMatch[2]) - 1];
            if (child && child.tagName.toLowerCase() === nthMatch[1]!.toLowerCase()) next.push(child);
          } else {
            for (const child of parent.children) if (child.matches(part)) next.push(child);
          }
        }
        cur = next;
      }
      return cur;
    }
    return origQsa(sel);
  };
  rawDoc.getElementById = () => null;
  rawDoc.baseURI = "https://shop.example/list";

  (globalThis as unknown as { __sideagent: unknown }).__sideagent = {
    dom: { readField: () => ({ sensitive: false }) },
  };
  (globalThis as unknown as { location: unknown }).location = { origin: "https://shop.example" };
  (globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: { id: "ext-test" },
    tabs: {
      get: async (id: number) => ({ id, url: "https://shop.example/list", title: "List" }),
      query: async () => [{ id: 1, url: "https://shop.example/list", title: "List" }],
      onRemoved: { addListener: () => {} },
      onUpdated: { addListener: () => {} },
    },
    windows: { onRemoved: { addListener: () => {} }, onFocusChanged: { addListener: () => {} } },
    storage: {
      local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      onChanged: { addListener: () => {} },
    },
    debugger: { onEvent: { addListener: () => {} }, onDetach: { addListener: () => {} } },
    webNavigation: { onCommitted: { addListener: () => {} } },
    scripting: {
      executeScript: async (spec: { func?: (...args: unknown[]) => unknown; args?: unknown[]; files?: string[] }) => {
        if (spec.files) return [{ result: true, documentId: "doc-1" }];
        const result = spec.func ? spec.func(...(spec.args ?? [])) : undefined;
        return [{ result, documentId: "doc-1" }];
      },
    },
  };

  return { getQsaCalls: () => qsaCalls, resetQsaCalls: () => { qsaCalls = 0; } };
}

test("readElements constructs unique paths without per-ancestor querySelectorAll storms and handles duplicate IDs", async () => {
  const rows = Array.from({ length: 40 }, (_, i) =>
    h("div", { id: i < 2 ? "dup-wrap" : "" },
      h("div", {},
        h("div", {},
          h("a", { role: "link", rect: [10, i * 20, 120, 18] }, `Item ${i}`),
        ),
      ),
    ),
  );
  const section = h("section", { "aria-label": "Products" },
    h("div", { id: "unique-root" }, h("a", { role: "link", rect: [10, 0, 120, 18] }, "Pinned")),
    ...rows,
  );
  const body = h("body", {}, section);
  const mock = setupReadElementsMock(body);

  const { readElements } = await import("./read-elements.js");
  mock.resetQsaCalls();

  const res = await readElements({ tabId: 1, selector: "a", limit: 41 });
  assert.equal(res.total, 41);
  assert.equal(res.elements.length, 41);
  assert.equal(res.elements[0]!.target, "loc=css:#unique-root > a:nth-child(1)");
  assert.match(res.elements[1]!.target ?? "", /^loc=css:body > section:nth-child\(1\) > div:nth-child\(2\)/, "duplicate #id must not be used as anchor");
  assert.equal(res.elements[1]!.scopeLabels?.[0], "section: Products");
  assert.ok(mock.getQsaCalls() <= 6, `expected O(1) QSA calls (got ${mock.getQsaCalls()}), not O(limit * depth)`);

  for (let i = 0; i < res.elements.length; i += 1) {
    const css = res.elements[i]!.target!.slice("loc=css:".length);
    const hits = document.querySelectorAll(css);
    assert.equal(hits.length, 1, `selector must resolve uniquely: ${css}`);
    assert.equal(hits[0]!.textContent, res.elements[i]!.text);
  }
});

test("单元素读取仅接受布尔类型的 any 标志", async () => {
  const { readElement } = await import("./read-element.js");
  await assert.rejects(readElement({ target: "css=div", any: "false" } as never), /any.*布尔/);
});

test("透明元素的文字不作为默认可见文字返回", async () => {
  const el = h("span",{style:{opacity:"0"}}, "hidden");
  setupReadElementsMock(h("body",{},el));
  Object.assign(globalThis, {Node:{TEXT_NODE:3,ELEMENT_NODE:1}});
  Object.assign(el,{checkVisibility:(opts:{opacityProperty?:boolean})=>!opts.opacityProperty});
  const {readInPage} = await import("./read-element.js");
  const value=readInPage("css",null,null,[],el as unknown as Element,null,"",true,(()=>null) as never);
  assert.ok(value.ok, JSON.stringify(value));
  assert.equal(value.data.unrendered,true);
});

test("同名表单字段不影响祖先可见性判断", async () => {
  const el = h("form",{}, "form");
  setupReadElementsMock(h("body",{},el));
  Object.assign(globalThis, {Node:{TEXT_NODE:3,ELEMENT_NODE:1}});
  Object.assign(el,{checkVisibility:h("input",{name:"checkVisibility"})});
  const {readInPage}=await import("./read-element.js");
  const reply = readInPage("css",null,null,["visible"],el as unknown as Element,null,"",false,(()=>null) as never);
  assert.ok(reply.ok && reply.data.properties?.visible);
});

test("嵌套的无布局容器内直接文字仍可读", async () => {
  const el = h("span",{style:{display:"contents"}},"显示给用户的文字");
  setupReadElementsMock(h("body",{},h("div",{style:{display:"contents"}},el)));
  Object.assign(globalThis,{Node:{TEXT_NODE:3,ELEMENT_NODE:1}});
  Object.assign(el,{ownerDocument:{location:{href:"https://shop.example/list"}, createRange:()=>({selectNode(){},getClientRects:()=>[{}]})}});
  const {readInPage}=await import("./read-element.js");
  const reply=readInPage("css",null,null,[],el as unknown as Element,null,"",true,(()=>null) as never);
  assert.ok(reply.ok && reply.data.layoutText==="显示给用户的文字",JSON.stringify(reply));
});

test("readInPage 仅在读满完整文档（body/html 或与 body 文本完全一致）时标记 coversDocument，忽略兄弟内容时不误标", async () => {
  const heading = h("h1", {}, "CRITICAL FAILURE");
  const mainLog = h("main", {}, "step 1 ok\n".repeat(40));
  const body = h("body", {}, heading, mainLog);
  setupReadElementsMock(body);
  Object.assign(globalThis, { Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 } });
  const ownerDoc = { location: { href: "https://ci.example/runs/99" }, body, documentElement: document.documentElement };
  Object.assign(heading, { ownerDocument: ownerDoc });
  Object.assign(mainLog, { ownerDocument: ownerDoc });
  Object.assign(body, { ownerDocument: ownerDoc });
  const { readInPage } = await import("./read-element.js");

  const headingReply = readInPage("css", null, null, [], heading as unknown as Element, null, "", true, (() => null) as never);
  assert.ok(headingReply.ok && headingReply.data.coversDocument === undefined, "只读 h1 标题不得标记 coversDocument");

  const partialMainReply = readInPage("css", null, null, [], mainLog as unknown as Element, null, "", true, (() => null) as never);
  assert.ok(partialMainReply.ok && partialMainReply.data.coversDocument === undefined, "漏掉兄弟 CRITICAL FAILURE 文本时不得按比例启发式标记 coversDocument");

  const bodyReply = readInPage("css", null, null, [], body as unknown as Element, null, "", true, (() => null) as never);
  assert.ok(bodyReply.ok && bodyReply.data.coversDocument === true, "读 body 完整覆盖整页应标记 coversDocument");

  const soleMain = h("main", {}, "only content on page");
  const soleBody = h("body", {}, soleMain);
  setupReadElementsMock(soleBody);
  const soleDoc = { location: { href: "https://ci.example/runs/100" }, body: soleBody, documentElement: document.documentElement };
  Object.assign(soleMain, { ownerDocument: soleDoc });
  const soleMainReply = readInPage("css", null, null, [], soleMain as unknown as Element, null, "", true, (() => null) as never);
  assert.ok(soleMainReply.ok && soleMainReply.data.coversDocument === true, "元素可见文字与 body 完全一致无遗漏时标记 coversDocument");
});
