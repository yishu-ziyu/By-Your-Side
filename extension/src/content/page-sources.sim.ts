import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeElement, FakeText, h, installFakePage } from "../testing/fake-page.js";

function installPageSourcesEnv(body: FakeElement) {
  installFakePage(body, { title: "Report" });
  const listeners = new Set<() => void>();
  let pendingRecords: Array<{ type: string }> = [];

  class FakeMutationObserver {
    private readonly cb: () => void;
    private active = false;
    constructor(cb: () => void) { this.cb = cb; }
    observe() { this.active = true; listeners.add(this.cb); }
    disconnect() { this.active = false; listeners.delete(this.cb); }
    takeRecords() {
      if (!this.active) return [];
      const out = pendingRecords;
      pendingRecords = [];
      return out;
    }
  }

  const textNodesIn = (root: FakeElement): FakeText[] => {
    const out: FakeText[] = [];
    const walk = (el: FakeElement) => {
      for (const child of el.childNodes) {
        if (child instanceof FakeText) out.push(child);
        else walk(child);
      }
    };
    walk(root);
    return out;
  };

  Object.defineProperty(FakeText.prototype, "data", {
    get() { return (this as FakeText).textContent; },
    configurable: true,
  });
  Object.defineProperty(FakeElement.prototype, "firstChild", {
    get() { return (this as FakeElement).childNodes[0] ?? null; },
    configurable: true,
  });
  Object.defineProperty(FakeText.prototype, "nodeValue", {
    get() { return (this as FakeText).textContent; },
    configurable: true,
  });
  (FakeElement.prototype as unknown as Record<string, unknown>).hasAttribute = function (this: FakeElement, name: string) {
    return this.attributes.has(name);
  };
  const origQsa = FakeElement.prototype.querySelectorAll;
  FakeElement.prototype.querySelectorAll = function (this: FakeElement, selector: string) {
    if (selector === "caption,thead th") {
      return [...origQsa.call(this, "caption"), ...origQsa.call(this, "thead").flatMap(head => origQsa.call(head, "th"))];
    }
    return origQsa.call(this, selector);
  };

  const doc = globalThis.document as unknown as Record<string, unknown>;
  doc.createTreeWalker = (root: FakeElement) => {
    const nodes = textNodesIn(root);
    let idx = 0;
    return { nextNode: () => (idx < nodes.length ? nodes[idx++]! : null) };
  };
  doc.createRange = () => {
    let startNode: FakeText | null = null;
    let startOffset = 0;
    let endNode: FakeText | null = null;
    let endOffset = 0;
    const api = {
      get startContainer() { return startNode; },
      setStart(n: FakeText, off: number) { startNode = n; startOffset = off; },
      setEnd(n: FakeText, off: number) { endNode = n; endOffset = off; },
      toString() {
        if (!startNode || !endNode) return "";
        if (startNode === endNode) return startNode.textContent.slice(startOffset, endOffset);
        return `${startNode.textContent.slice(startOffset)}${endNode.textContent.slice(0, endOffset)}`;
      },
      cloneRange() { return { ...api, startContainer: startNode, toString: api.toString }; },
    };
    return api;
  };

  Object.assign(globalThis, {
    location: { href: "https://report.example/q4" },
    MutationObserver: FakeMutationObserver,
    NodeFilter: { SHOW_TEXT: 4 },
  });

  return {
    queueSyncMutation: () => { pendingRecords.push({ type: "childList" }); },
    flushAsyncMutations: () => { pendingRecords = []; for (const cb of [...listeners]) cb(); },
  };
}

test("findUniqueSource and findPhraseSource match formatted numbers/phrases and invalidate synchronously on DOM mutations", async () => {
  const row1 = h("tr", {},
    h("td", {}, "产品线 Alpha"),
    h("td", {}, "¥10,037.5"),
  );
  const table = h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "项目"), h("th", {}, "营收"))), h("tbody", {}, row1));
  const multiSpan = h("p", {}, h("span", {}, "阶段"), h("span", {}, "4,120M"), " 达成目标");
  const phrasePara = h("p", {}, "团队确认了关键架构决策方案并完成上线验收。");
  const body = h("body", {}, table, multiSpan, phrasePara);
  const env = installPageSourcesEnv(body);

  const ps = await import("./page-sources.js");

  const hit1 = ps.findUniqueSource("10,037.5", ["Alpha", "营收"]);
  assert.ok(hit1);
  assert.equal(hit1.text, "¥10,037.5");

  const hitMulti = ps.findUniqueSource("4,120M", ["达成目标"]);
  assert.ok(hitMulti);
  assert.match(hitMulti.text, /4,120M/);

  const phraseHit = ps.findPhraseSource("关键架构决策方案", "团队确认了", "团队确认了关键架构决策方案并完成");
  assert.ok(phraseHit);
  assert.equal(phraseHit.text, "关键架构决策方案");

  assert.equal(ps.findUniqueSource("98,765.4元", ["异步指标"]), null);

  const asyncPara = h("p", {}, "异步指标 98,765.4元 已同步入账");
  body.appendChild(asyncPara);
  env.queueSyncMutation();

  const syncHit = ps.findUniqueSource("98,765.4元", ["异步指标"]);
  assert.ok(syncHit, "takeRecords must invalidate cached index immediately on same-tick DOM insertion");
  assert.match(syncHit.text, /98,765\.4元/);

  const asyncPhrase = ps.findPhraseSource("已同步入账", "98,765.4元", "98,765.4元已同步入账");
  assert.ok(asyncPhrase, "phrase index must also invalidate synchronously on same-tick DOM insertion");

  asyncPara.computed.display = "none";
  env.flushAsyncMutations();
  assert.equal(ps.findUniqueSource("98,765.4元", ["异步指标"]), null, "hidden element must not resolve after mutation invalidation");
});

test("纯 CSS 切换可见性后不引用隐藏段落，同时能找到新显示的文字和数字", async () => {
  const old = h("p", {}, "旧版数据来源示例 12,345.6元");
  const next = h("p", {}, "新版数据来源示例 23,456.7元");
  next.computed.display = "none";
  installPageSourcesEnv(h("body", {}, old, next));
  Object.assign(globalThis, { location: { href: "https://report.example/visibility" } });
  const ps = await import("./page-sources.js");
  const phrase = (text: string) => ps.findPhraseSource(text, "", text);
  assert.ok(phrase("旧版数据来源示例"));
  assert.equal(phrase("新版数据来源示例"), null);
  assert.ok(ps.findUniqueSource("12,345.6元", ["旧版数据"]));
  assert.equal(ps.findUniqueSource("23,456.7元", ["新版数据"]), null);
  old.computed.display = "none";
  next.computed.display = "block";
  assert.equal(phrase("旧版数据来源示例"), null);
  assert.ok(phrase("新版数据来源示例"));
  assert.equal(ps.findUniqueSource("12,345.6元", ["旧版数据"]), null);
  assert.ok(ps.findUniqueSource("23,456.7元", ["新版数据"]));
});

test("同一网址更换前台区域后，旧引用不可复用，短语和数字都只匹配当前原文", async () => {
  const old = h("p", {}, "旧版报告 12,345.6元");
  const front = h("p", {}, "新版报告 23,456.7元");
  const modal = h("section", { role: "dialog", "aria-modal": "true" }, front);
  modal.computed.display = "none";
  installPageSourcesEnv(h("body", {}, old, modal));
  const ps = await import("./page-sources.js");
  const id = ps.documentIdentity();
  const saved = ps.findPhraseSource("旧版报告", "", "旧版报告");
  assert.ok(saved);
  assert.ok(ps.findUniqueSource("12,345.6元", ["旧版报告"]));
  modal.computed.display = "block";
  assert.notEqual(ps.documentIdentity().document, id.document);
  assert.equal(ps.resolveSource(saved), null);
  assert.equal(ps.findPhraseSource("旧版报告", "", "旧版报告"), null);
  assert.equal(ps.findUniqueSource("12,345.6元", ["旧版报告"]), null);
  assert.ok(ps.findPhraseSource("新版报告", "", "新版报告"));
  assert.ok(ps.findUniqueSource("23,456.7元", ["新版报告"]));
});

test("findPhraseSource O(M) 码点步进在 NFKC 连字、全角、NFD 组合音标、半角浊点与 emoji 边界上精确定位原文", async () => {
  const complexPre = h(
    "pre",
    {},
    `前缀🚀  cafe\u0301 — ﬁnal ﬀlow ｶﾞｲﾄﾞ “ＡＢＣ１２３”\u200b\u00ad   目标锚点：ﬁnished cafe\u0301 ｶﾞｲﾄﾞ “ＸＹＺ”   尾部文字`,
  );
  installPageSourcesEnv(h("body", {}, complexPre));
  Object.assign(globalThis, { location: { href: "https://report.example/nfkc-boundaries" } });
  const ps = await import("./page-sources.js");

  const hit = ps.findPhraseSource('目标锚点：finished café ガイド "XYZ"', "ABC123", "目标锚点：finished");
  assert.ok(hit);
  assert.equal(hit.text, "目标锚点：ﬁnished cafe\u0301 ｶﾞｲﾄﾞ “ＸＹＺ”");
});
