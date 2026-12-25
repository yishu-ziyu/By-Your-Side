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
