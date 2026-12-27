import assert from "node:assert/strict";
import test from "node:test";
import { showFormula, showValue, splitAnswer } from "./answer-cards.js";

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

test("the shown working leaves out rounding, which is bookkeeping and not arithmetic", () => {
  const vars = new Map([["rate", 10]]);
  assert.equal(showFormula("round(90 * (1 + rate / 100), 2)", vars), "90 × (1 + 10 ÷ 100)");
  assert.equal(showFormula("round(rate) + round(3)", vars), "round(10) + round(3)");
  assert.equal(showFormula("rate * 2", vars), "10 × 2");
  assert.equal(showFormula("a + 1", new Map([["a", 90 * 1.1]])), "99 + 1");
});

test("无效按钮不占用后续合法按钮的主操作位置", () => {
  const part = splitAnswer('<card title="卡片"><button action="invalid" primary>忽略</button><button action="say" primary>继续</button></card>').find(p => "card" in p);
  assert.ok(part && "card" in part && part.card);
  assert.deepEqual(part.card.buttons.map(b => [b.label, b.primary]), [["继续", true]]);
});
