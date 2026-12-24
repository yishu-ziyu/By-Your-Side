import assert from "node:assert/strict";
import test from "node:test";
import { WRITE_VALUE_JS } from "./write-value.js";

const KEEPS: Record<string, RegExp> = { date: /^\d{4}-\d{2}-\d{2}$/, time: /^\d{2}:\d{2}$/, number: /^-?\d+(\.\d+)?$/ };

class Input {
  tagName = "INPUT";
  events: string[] = [];
  min = "";
  max = "";
  step = "";
  validity = {};
  readOnly = false;
  private current = "";
  constructor(readonly type: string, start = "", private readonly traits: { disabled?: true; unlocks?: true; readOnly?: true } = {}) { this.current = start; this.readOnly = !!traits.readOnly; }
  get value() { return this.current; }
  set value(next: string) { this.current = this.type === "range" ? String(Math.min(10, Math.max(0, Number(next) || 0))) : this.type in KEEPS && !KEEPS[this.type]!.test(next) ? "" : next; }
  cloneNode() { return new Input(this.type, this.current); }
  matches() { return !!this.traits.disabled; }
  getAttribute() { return null; }
  focus() { if (this.traits.unlocks) this.readOnly = false; }
  dispatchEvent(event: Event) { this.events.push(event.type); }
}

Object.assign(globalThis, { HTMLInputElement: Input });
// WHY: built from source text, the way it reaches the page, so a use of anything outside the function throws here; __name is only added by the test runner.
const inPage = new Function("__name", `return (${WRITE_VALUE_JS})`)((fn: unknown) => fn) as (this: Input, value: string) => { refused?: string; filled?: true };

test("a field takes a value it can hold", () => {
  for (const [field, value] of [[new Input("text", "旧"), "新"], [new Input("date"), "2027-02-14"], [new Input("number", "3"), "12"], [new Input("range", "2"), "7"], [new Input("date", "2027-01-01"), ""], [new Input("text", "", { readOnly: true, unlocks: true }), "lilei"]] as const) {
    assert.equal(inPage.call(field, value).filled, true);
    assert.deepEqual([field.value, field.events], [value, ["input", "change"]]);
  }
});

test("a value the field cannot take leaves it as it was, with the reason", () => {
  for (const [field, value, why] of [
    [new Input("date", "2027-01-01"), "2027年2月14日", /YYYY-MM-DD/], [new Input("time", "08:00"), "下午三点", /HH:mm/], [new Input("number", "3"), "三个", /数字/], [new Input("range", "2"), "99", /0 到 100/],
    [new Input("checkbox", "on"), "true", /要点它来勾选/], [new Input("submit", "提交"), "改名", /是按钮就点它/], [new Input("file"), "a.pdf", /upload_file/],
    [new Input("text", "", { readOnly: true }), "2027-02-14", /只读/], [new Input("text", "甲", { disabled: true }), "乙", /不可用/],
  ] as const) {
    const before = field.value;
    assert.match(inPage.call(field, value).refused ?? "", why);
    assert.deepEqual([field.value, field.events], [before, []]);
  }
});
