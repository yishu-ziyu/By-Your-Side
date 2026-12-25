import assert from "node:assert/strict";
import test from "node:test";
import { LOCAL_FAST_ACTIONS_KEY } from "../../../shared/fast-actions.js";
import { PLUGINS_KEY, withoutPlugin } from "../../../shared/plugins.js";
import { SAVED_TOOLS_KEY } from "../../../shared/saved-tools.js";
import { listOwnPlugins } from "./own-plugins.js";
import { MINI_APPS_KEY } from "./mini-apps.js";
import { DEFAULT_PROMPT_SKILLS, PROMPT_SKILLS_KEY } from "./prompt-skills.js";

const ID = "11111111-1111-4111-8111-111111111111";
const operations = JSON.stringify({ format: 1, operations: [{
  format: 1, id: ID, effect: "read", site: "https://www.example.com", name: "查库存", purpose: "读出商品库存",
  inputSchema: { type: "object", properties: {}, additionalProperties: false }, outputSchema: { type: "array", items: { type: "string" } },
  code: "return []", sourceRunId: "run-1", createdAt: 1, lastVerifiedAt: 1, stats: { successes: 0, failures: 0 },
}] });

const stored = {
  [PROMPT_SKILLS_KEY]: [{ id: "a", name: "周报", body: "整理成{1}的周报" }],
  [SAVED_TOOLS_KEY]: [{ id: "t", name: "字幕表", site: "https://www.youtube.com", html: "<p>bys.page.captions</p>", canSeek: false }],
  [LOCAL_FAST_ACTIONS_KEY]: [{ id: "f", site: "news.test", name: "去掉侧栏", payload: { kind: "page_transform", actions: [] }, runCount: 1, lastUsedAt: 1 }, "坏了"],
};

test("四处存下的做法列在一起，默认都开着", () => {
  const { items, unreadable } = listOwnPlugins(stored, operations);
  assert.equal(unreadable, false);
  assert.deepEqual(items.map(({ id, name, on, blocked }) => [id, name, on, blocked]), [
    [`operation:${ID}`, "查库存", true, false], ["tool:t", "字幕表", true, false], ["fast:f", "去掉侧栏", true, false], ["skill:a", "周报", true, false],
  ]);
  assert.equal(items[0]!.detail, "example.com · 读出商品库存");
  assert.equal(items[3]!.detail, "整理成…的周报");
});

test("关掉一条只影响这一条；删除后不留下它的开关", () => {
  const plugins = { translation: false, "tool:t": false };
  assert.deepEqual(listOwnPlugins({ ...stored, [PLUGINS_KEY]: plugins }, operations).items.filter(item => !item.on).map(item => item.id), ["tool:t"]);
  assert.deepEqual(withoutPlugin(plugins, "tool:t"), { translation: false });
});

test("网站做法读不懂时照样列出其余的，并说明有内容没读出来", () => {
  const { items, unreadable } = listOwnPlugins(stored, "{坏了");
  assert.equal(unreadable, true);
  assert.equal(items.length, 3);
});

test("只列出点了留下的经验；问过没留的不列", () => {
  const at = (id: string, state: string) => ({ id, origin: "https://a.example.com", problem: "点导出没反应", fix: "先选日期", runId: "r", at: 1, state });
  const text = JSON.stringify({ format: 1, sites: {}, experiences: [at(ID, "kept"), at("22222222-2222-4222-8222-222222222222", "declined"), at("33333333-3333-4333-8333-333333333333", "asked")] });
  const [first, second] = listOwnPlugins({}, undefined, text).items;
  assert.deepEqual([first!.id, first!.name, first!.detail], [`experience:${ID}`, "先选日期", "a.example.com · 走不通的：点导出没反应"]);
  assert.ok(second!.id.startsWith("skill:"));
});

test("还没存过技能时列出自带的几条；小工具功能关着时标明用不了", () => {
  assert.deepEqual(listOwnPlugins({}, undefined).items.map(item => item.name), DEFAULT_PROMPT_SKILLS.map(skill => skill.name));
  assert.equal(listOwnPlugins({ ...stored, [MINI_APPS_KEY]: false }, undefined).items[0]!.blocked, true);
});
