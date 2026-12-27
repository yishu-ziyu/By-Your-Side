import assert from "node:assert/strict";
import { test } from "node:test";
import { suggestList } from "./suggest-list.js";

const box = () => {
  const attrs = new Map<string, string>();
  return { hidden: false, id: "", attrs, setAttribute: (name: string, value: string) => attrs.set(name, value), removeAttribute: (name: string) => attrs.delete(name), addEventListener() {}, replaceChildren() {}, scrollIntoView() {} };
};
const node = (value: ReturnType<typeof box>) => value as unknown as HTMLElement;
const press = (key: string) => {
  const event = { key, isComposing: false, shiftKey: false, taken: false, preventDefault() { event.taken = true; }, stopPropagation() {} };
  return event as unknown as KeyboardEvent & { taken: boolean };
};

test("Enter picks the highlighted row, and is left to the text box when nothing matches", () => {
  const field = box(), picked: number[] = [];
  const choices = suggestList({ menu: node(box()), field: node(field), id: "opt", pick: index => picked.push(index), leave: () => {} });
  choices.show([box(), box()].map(node));
  choices.handleKeydown(press("ArrowDown"));
  assert.equal(field.attrs.get("aria-activedescendant"), "opt-1");
  const enter = press("Enter");
  assert.deepEqual([choices.handleKeydown(enter), enter.taken, picked], [true, true, [1]]);

  choices.show([], node(box()));
  const unmatched = press("Enter");
  assert.deepEqual([choices.handleKeydown(unmatched), unmatched.taken, picked], [false, false, [1]]);
});

test("closing a list that is not open leaves the text box describing the one that is", () => {
  const field = box();
  const [slash, at] = ["slash", "at"].map(id => suggestList({ menu: node(box()), field: node(field), id, pick: () => {}, leave: () => {} }));
  slash!.show([node(box())]);
  at!.hide();
  assert.deepEqual([field.attrs.get("aria-expanded"), field.attrs.get("aria-activedescendant")], ["true", "slash-0"]);
  slash!.hide();
  assert.deepEqual([field.attrs.get("aria-expanded"), field.attrs.get("aria-activedescendant")], ["false", undefined]);
});

test("正在淡出的菜单重新打开，旧计时器不得把新菜单隐藏", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const prior = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { value: globalThis, configurable: true });
  t.after(() => { if (prior) Object.defineProperty(globalThis, "window", prior); else Reflect.deleteProperty(globalThis, "window"); });
  const names = new Set<string>();
  const menu = Object.assign(box(), { classList: { add: (name: string) => names.add(name), remove: (name: string) => names.delete(name) } });
  const list = suggestList({ menu: node(menu), field: node(box()), id: "choice", pick() {}, leave() {} });
  list.show([node(box())]);
  list.fadeOut("exit", 90);
  assert.equal(list.isOpen(), false);
  list.show([node(box())]);
  t.mock.timers.tick(100);
  assert.equal(menu.hidden, false);
  assert.equal(names.size, 0);
  list.fadeOut("exit", 90);
  t.mock.timers.tick(100);
  assert.equal(menu.hidden, true);
});
