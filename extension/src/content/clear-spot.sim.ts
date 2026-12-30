import assert from "node:assert/strict";
import { test } from "node:test";
import { clearOffset, nextLookIn, type Box } from "./clear-spot.js";

const at = (dy: number): Box[] => [{ left: 900, right: 1000, top: 64 + dy, bottom: 104 + dy }];
const page = (...content: Array<[top: number, bottom: number]>) => (box: Box) => content.some(([top, bottom]) => box.top < bottom && box.bottom > top);

test("原位没有内容就留在原位，盖住了才去最近的空处，先往下找", () => {
  assert.equal(clearOffset(at, 0, -56, 500, page([300, 340])), 0);
  assert.equal(clearOffset(at, 0, -56, 500, page([70, 100])), 40);
  assert.equal(clearOffset(at, 0, -56, 500, page([70, 600])), -40);
});

test("用户拖到哪里就从哪里开始找，不跑回顶部", () => {
  assert.equal(clearOffset(at, 300, -56, 500, page([360, 380])), 316);
  assert.equal(clearOffset(at, 9_999, -56, 500, page()), 500);
});

test("整列都是内容时说明没有空处；还要容得下下面的小标", () => {
  assert.equal(clearOffset(at, 0, -56, 500, page([0, 700])), null);
  const pair = (dy: number): Box[] => [...at(dy), { left: 950, right: 1000, top: 114 + dy, bottom: 144 + dy }];
  assert.equal(clearOffset(at, 0, -56, 500, page([110, 160])), 0);
  assert.equal(clearOffset(pair, 0, -56, 500, page([110, 160])), -40);
});

test("网页一直在滚动时，最晚每秒也要看一次；页面慢时看完要歇够才看下一次", () => {
  assert.equal(nextLookIn(120, 300, -1), 120);
  assert.equal(nextLookIn(120, 950, -1), 50);
  assert.equal(nextLookIn(120, 5_000, -1), 0);
  assert.equal(nextLookIn(0, 0, 800), 800);
  assert.equal(nextLookIn(1000, 0, 200), 1000);
});
