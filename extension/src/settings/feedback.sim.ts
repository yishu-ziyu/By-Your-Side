import assert from "node:assert/strict";
import { test } from "node:test";
import { notifySettings } from "./feedback.js";

test("设置页的提示：鼠标停在上面就不消失，移开再等一会儿才收起；新提示顶掉旧的", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const shown: Array<ReturnType<typeof element>> = [];
  const element = () => {
    const classes = new Set<string>(), on = new Map<string, () => void>();
    const el = {
      dataset: {}, textContent: "", classList: { add: (name: string) => classes.add(name), contains: (name: string) => classes.has(name) },
      setAttribute() {}, append() {}, addEventListener: (type: string, run: () => void) => on.set(type, run),
      fire: (type: string) => on.get(type)!(), remove: () => { shown.splice(shown.indexOf(el), 1); },
    };
    return el;
  };
  Object.assign(globalThis, { document: { createElement: element, body: { append: (el: ReturnType<typeof element>) => shown.push(el) } }, matchMedia: () => ({ matches: false }) });

  notifySettings("已保存。");
  const [first] = shown;
  first!.fire("pointerenter");
  t.mock.timers.tick(60_000);
  assert.deepEqual(shown, [first]);
  first!.fire("pointerleave");
  t.mock.timers.tick(2_000);
  assert.deepEqual(shown, [first]);
  for (let i = 0; i < 2; i++) t.mock.timers.tick(500);
  assert.deepEqual(shown, []);

  notifySettings("已保存。");
  notifySettings("没有保存。", "err");
  assert.equal(shown.length, 1);
  t.mock.timers.tick(4_000);
  assert.equal(shown.length, 1);
  for (let i = 0; i < 2; i++) t.mock.timers.tick(1_300);
  assert.equal(shown.length, 0);
});
