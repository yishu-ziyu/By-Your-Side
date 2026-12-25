import assert from "node:assert/strict";
import { test } from "node:test";
import { aim, AIM_JS, assertAim, STILL_AIMED_JS } from "./aim.js";

type Shape = { disabled?: boolean; ariaDisabled?: boolean; hidden?: boolean; coveredBy?: object };

function button({ disabled, ariaDisabled, hidden, coveredBy }: Shape): Element {
  const el = {
    nodeType: 1, isConnected: true, parentNode: null, localName: "button",
    getRootNode: () => ({}),
    getBoundingClientRect: () => ({ x: 10, y: 10, width: 20, height: 10 }),
    scrollIntoView: () => {},
    scrollIntoViewIfNeeded: () => {},
    checkVisibility: () => !hidden,
    closest: (selector: string) => selector.startsWith("button") ? { matches: () => !!disabled } : ariaDisabled ? {} : null,
  };

  // SAFETY: The stub supplies only the element and document methods used by the aim checks below.
  return Object.assign(el, { ownerDocument: { defaultView: null, elementFromPoint: () => coveredBy ?? el } }) as unknown as Element;
}

// WHY: a button found by its number is checked by the source text, one found by a selector by the functions; a rule that reaches only one of them is how greyed-out buttons used to be pressed.
const ways: Record<string, (el: Element) => unknown> = {
  "选择器，瞄准时": el => aim(el, false),
  "选择器，按下前": el => assertAim(el, 20, 15),
  "编号，瞄准时": el => (new Function("__name", `return (${AIM_JS})`)((fn: unknown) => fn) as (this: Element, fragment: boolean) => unknown).call(el, false),
  "编号，按下前": el => (new Function("__name", `return (${STILL_AIMED_JS})`)((fn: unknown) => fn) as (this: Element, x: number, y: number, href: null) => unknown).call(el, 20, 15, null),
};

for (const [way, check] of Object.entries(ways)) test(`点之前的核对（${way}）：灰掉、看不见、被挡住的都不点`, () => {
  assert.doesNotThrow(() => check(button({})));
  assert.throws(() => check(button({ disabled: true })), /不可用/);
  assert.throws(() => check(button({ ariaDisabled: true })), /不可用/);
  assert.throws(() => check(button({ hidden: true })), /不可见/);
  assert.throws(() => check(button({ coveredBy: { parentNode: null } })), /覆盖/);
});

for (const way of ["选择器，瞄准时", "编号，瞄准时"]) {
  test(`平滑滚动的长页在瞄准时已能命中远处的按钮（${way}）`, () => {
    const el = button({});
    let y = 13_390;
    Object.assign(el.ownerDocument, {
      defaultView: { innerWidth: 894, innerHeight: 692 },
      elementFromPoint: (_x: number, py: number) => py >= 0 && py < 692 ? el : null,
    });
    Object.assign(el, {
      getBoundingClientRect: () => ({ x: 10, y, width: 20, height: 10 }),
      scrollIntoView: ({ behavior }: ScrollIntoViewOptions) => { if (behavior === "instant") y = 341; },
    });
    assert.deepEqual(ways[way]!(el), { x: 10, y: 341, width: 20, height: 10 });
  });

  test(`按钮在视口内却被平滑滚动框裁掉，取坐标时已在框内且外页不居中（${way}）`, () => {
    const el = button({});
    const frameBottom = 200;
    let y = 350;
    Object.assign(el.ownerDocument, {
      defaultView: { innerWidth: 894, innerHeight: 692 },
      elementFromPoint: (_x: number, py: number) => py < frameBottom ? el : { parentNode: null },
    });
    Object.assign(el, {
      getBoundingClientRect: () => ({ x: 10, y, width: 20, height: 10 }),
      scrollIntoView: ({ behavior, block, inline }: ScrollIntoViewOptions) => {
        assert.equal(block, "nearest");
        assert.equal(inline, "nearest");
        if (behavior === "instant") y = frameBottom - 10;
      },
    });
    assert.deepEqual(ways[way]!(el), { x: 10, y: 190, width: 20, height: 10 });
  });
}
