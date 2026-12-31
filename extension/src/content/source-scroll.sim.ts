import assert from "node:assert/strict";
import { test } from "node:test";
import { h, installFakePage } from "../testing/fake-page.js";
import { scrollToSource, sourceInView } from "./source-scroll.js";

function fixture(movable = true) {
  const text = h("div", { rect: [50, 100, 640, 4000] });
  const reader = h("section", { rect: [40, 100, 660, 400], style: { overflowY: "auto" } }, text);
  const body = h("body", { rect: [0, 0, 800, 600] }, reader);
  installFakePage(body, { width: 800, height: 600 });
  let top = 0;
  Object.assign(reader, { clientTop: 0, clientLeft: 0, clientHeight: 400, scrollHeight: 4000,
    scrollBy({ top: delta }: { top: number }) { if (movable) top = Math.max(0, Math.min(3600, top + delta)); },
  });
  Object.assign(globalThis, { scrollBy() {} });
  const at = (y: number) => ({ getBoundingClientRect: () => ({left: 64, top: 100 + y - top, width: 100, height: 20} as DOMRect) });
  return { text: text as unknown as HTMLElement, at, offset: () => top };
}

test("同一长段的不同原句分别移动内层视口，而不是只把大段落滚到中间", () => {
  const { text, at, offset } = fixture();
  for (const y of [3800, 2, 2400, 800]) {
    const phrase = at(y);
    assert.equal(sourceInView(text, phrase), false);
    scrollToSource(text, phrase, false);
    assert.equal(offset(), Math.max(0, Math.min(3600, y - 190)));
    assert.ok(sourceInView(text, phrase));
  }
});

test("原句落在浏览器窗口内但被阅读区截掉时，不能报告定位成功", () => {
  const { text, at } = fixture(false);
  const clipped = at(440);
  scrollToSource(text, clipped, true);
  assert.equal(sourceInView(text, clipped), false);
});

test("新定位已接手时即使旧动画的下一帧被调用，也不能再改变位置", () => {
  const text = h("p", { rect: [0, 2400, 300, 40] });
  installFakePage(h("body", {}, text));
  Object.assign(document.documentElement, { scrollHeight: 5000 });
  let frame: FrameRequestCallback = () => assert.fail("未开始定位");
  let position = 0;
  let cancelled = false;
  Object.assign(globalThis, {
    requestAnimationFrame: (cb: FrameRequestCallback) => { frame = cb; return 1; },
    cancelAnimationFrame: () => { cancelled = true; },
    scrollTo: (options: ScrollToOptions) => { position = options.top!; },
  });
  const control = new AbortController();
  const element = text as unknown as HTMLElement;
  scrollToSource(element, element, false, control.signal);
  frame(0);
  frame(100);
  assert.ok(position > 0 && position < 2000);
  control.abort();
  assert.ok(cancelled);
  position = 4600;
  frame(300);
  assert.equal(position, 4600);
});
