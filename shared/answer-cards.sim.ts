import assert from "node:assert/strict";
import test from "node:test";
import { showValue, splitAnswer } from "./answer-cards.js";

const stat = (value: string) => {
  const card = splitAnswer(`<card title="t"><stat label="a" value="${value}" unit="$" /></card>`).flatMap((part) => "card" in part && part.card ? [part.card] : [])[0]!;
  const block = card.blocks[0]!;

  return block.kind === "stats" ? block.items[0]!.value : undefined;
};

test("很小的结果不显示成 0，也不出现负零", () => {
  assert.equal(stat("=0.0012*3"), "$0.0036");
  assert.equal(stat("=0*-1"), "$0");
  assert.equal(stat("=0.1+0.2-0.3"), "$0");
  assert.equal(stat("=3*-1.5"), "-$4.50");
  assert.equal(stat("=1/3"), "$0.33");
  assert.equal(showValue(1234.5, "元"), "1,234.50 元");
});

test("公式里只认自己提供的函数", () => {
  assert.equal(stat("=constructor(5)+1"), "—");
  assert.equal(stat("=max(1,2)"), "$2");
});
