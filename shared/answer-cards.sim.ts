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

test("数字旁的比率沿用卡片计算器，保留正常注释，不求值未知标识符", () => {
  function note(value: string) {
    const parsed = splitAnswer(`<card title="本轮"><stat id="total_cases" label="总数" value="40"/><stat id="max_caught" label="可拦" value="32" note="${value}"/></card>`);
    const card = parsed.flatMap(p=>"card" in p && p.card ? [p.card] : [])[0]!;
    const group=card.blocks[0]!;
    return group.kind==="stats" ? group.items[1]?.note : undefined;
  }
  assert.equal(note("对应拦截率 =max_caught/total_cases*100%"),"对应拦截率 80%");
  assert.equal(note("说明 a=b"),"说明 a=b");
  assert.equal(note("折算 =unrelated/unknown"),"折算 =unrelated/unknown");
  assert.equal(note("取值 {=max_caught}"),"取值 {=max_caught}");
});

test("表格列名和正文中的数值引用按本卡展开，复制时不带变量名", async () => {
  const {answerMarkdown}=await import("./answer-cards.js");
  const text='<card title="目标"><input id="minNew" label="新增" value="6" min="1" max="18" unit="个"/><stat id="pass" label="需要拦下" value="=14+minNew" unit="个"/><table cols="新增 {=minNew}|完成线"><tr cells="至少 {=minNew} 个|拦下 {=pass} 个"/></table></card>';
  const output=answerMarkdown(text);
  assert.match(output,/新增 6 个/);
  assert.match(output,/至少 6 个.*拦下 20 个/);
  assert.doesNotMatch(output,/\{=/);
});
