import assert from "node:assert/strict";
import test from "node:test";
import { loadBundled } from "../../../scripts/checks/bundled.js";
import { answerMarkdown } from "../../../shared/answer-cards.js";

const WRITTEN = "模型编的一句话从没出现在网页上";
const ANSWER = `<diagram>graph LR\nA["开始"] --> B["副作用"]</diagram>\n<cite node="B" from="健康影响">${WRITTEN}</cite>`;

test("流程图引用只写了文字、没有原文定位：复制导出说来源未能核对，不带模型写的话和出处名", () => {
  const copied = answerMarkdown(ANSWER);

  assert.match(copied, /- 副作用：来源未能核对/);
  assert.doesNotMatch(copied, new RegExp(`${WRITTEN}|健康影响`));
});

test("流程图引用只写了文字、没有原文定位：侧栏说有来源未能核对，节点点不出引语", async () => {
  // WHY: 侧栏模块加载时就读这些浏览器全局量；每个 sim 文件独占一个进程，不用还原。
  Object.assign(globalThis, {
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    addEventListener: () => {},
    location: { search: "", href: "chrome-extension://test/sidepanel.html", pathname: "/sidepanel.html" },
    chrome: { storage: { onChanged: { addListener() {} }, local: { get: async () => ({}) } }, runtime: { id: "test-ext" }, tabs: { query: async () => [] } },
  });
  const { renderAnswerHtml } = await loadBundled<typeof import("./answer-cards.js")>("extension/src/sidepanel/answer-cards.ts");
  const html = renderAnswerHtml(ANSWER, (markdown) => markdown);

  assert.match(html, /有 1 处来源未能核对/);
  assert.doesNotMatch(html, new RegExp(`gc-cites|gc-quote|${WRITTEN}|健康影响`));
});
