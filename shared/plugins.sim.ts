import assert from "node:assert/strict";
import test from "node:test";
import { isPluginOn, OFFICIAL_PLUGINS, pluginsNote, toolsTurnedOff, withPlugin } from "./plugins.js";
import { TOOL_NAMES } from "./protocol.js";

test("没动过开关、或存的内容坏了，官方插件都是开着的", () => {
  for (const stored of [undefined, null, {}, "坏了", [], { translation: "yes" }, { 别的: false }]) {
    assert.equal(isPluginOn(stored, "translation"), true);
    assert.equal(toolsTurnedOff(stored).size, 0);
    assert.equal(pluginsNote(stored, new Set()).text, "");
  }
});

test("关掉以后，助手拿不到它的工具，也知道该告诉用户去哪打开", () => {
  const stored = withPlugin(undefined, "translation", false);
  assert.equal(isPluginOn(stored, "translation"), false);
  assert.deepEqual([...toolsTurnedOff(stored)], ["page_translation"]);
  assert.match(pluginsNote(stored, new Set()).text, /设置 → 插件/);
  assert.equal(isPluginOn(withPlugin(stored, "translation", true), "translation"), true);
});

test("重新打开后只说一次已经打开，免得助手照着旧说明自己去改网页", () => {
  const stored = withPlugin(undefined, "translation", false);
  const told = pluginsNote(stored, new Set());
  const back = pluginsNote(withPlugin(stored, "translation", true), told.off);
  assert.match(back.text, /turned back on/);
  assert.doesNotMatch(back.text, /设置 → 插件/);
  assert.equal(pluginsNote(undefined, back.off).text, "");
});

test("改一个插件的开关，不影响其他插件的开关", () => {
  assert.deepEqual(withPlugin({ 以后的插件: false }, "translation", false), { 以后的插件: false, translation: false });
});

test("插件登记的工具都真实存在，编号不重复", () => {
  assert.equal(new Set(OFFICIAL_PLUGINS.map(plugin => plugin.id)).size, OFFICIAL_PLUGINS.length);
  for (const tool of OFFICIAL_PLUGINS.flatMap(plugin => plugin.tools)) assert.ok(TOOL_NAMES.some(name => name === tool), tool);
});
