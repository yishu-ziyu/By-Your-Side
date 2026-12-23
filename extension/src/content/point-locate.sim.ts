import assert from "node:assert/strict";
import test from "node:test";
import { intersectRect, isRectAway, isScrollDrifted, locateBehavior, scrollDrift } from "./point-locate.js";

const view = { x: 0, y: 0, width: 1280, height: 800 };

test("isRectAway detects visible, partially clipped, and off-screen targets", () => {
  assert.equal(isRectAway({ x: 100, y: 120, width: 580, height: 480 }, view), false);
  assert.equal(isRectAway({ x: 100, y: -200, width: 580, height: 1100 }, view), false);
  assert.equal(isRectAway({ x: 100, y: -460, width: 580, height: 480 }, view), true);
  assert.equal(isRectAway({ x: 100, y: -600, width: 580, height: 480 }, view), true);
  assert.equal(isRectAway({ x: 100, y: 920, width: 580, height: 480 }, view), true);
  assert.equal(isRectAway({ x: 40, y: 10, width: 24, height: 16 }, view), false);
  assert.equal(isRectAway({ x: 40, y: -14, width: 24, height: 16 }, view), true);
  assert.equal(isRectAway({ x: 0, y: 0, width: 0, height: 0 }, view), false);
});

test("intersectRect clips targets inside nested scroll containers", () => {
  const innerPane = intersectRect(view, { x: 200, y: 400, width: 500, height: 160 });
  assert.equal(isRectAway({ x: 220, y: 430, width: 400, height: 60 }, innerPane), false);
  assert.equal(isRectAway({ x: 220, y: 280, width: 400, height: 60 }, innerPane), true);
});

test("isScrollDrifted and locateBehavior handle virtualized scroll drift and motion preferences", () => {
  assert.equal(isScrollDrifted([{ top: 200, left: 0 }], [{ top: 240, left: 0 }]), false);
  assert.equal(isScrollDrifted([{ top: 200, left: 0 }], [{ top: 900, left: 0 }]), true);
  assert.equal(scrollDrift([{ top: 0, left: 0 }, { top: 50, left: 0 }], [{ top: 10, left: 0 }, { top: 350, left: 0 }]), 300);
  assert.equal(locateBehavior(900, 800, false), "smooth");
  assert.equal(locateBehavior(4000, 800, false), "auto");
  assert.equal(locateBehavior(300, 800, true), "auto");
});
