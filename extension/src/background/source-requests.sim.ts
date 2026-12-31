import assert from "node:assert/strict";
import test from "node:test";
import { sourceRequests } from "./source-requests.js";
import { SOURCE_VISIT_TTL, type SourceRequest } from "../shared/source-visit.js";

function permutations(xs: number[]): number[][] {
  return xs.length ? xs.flatMap(x => permutations(xs.filter(n => n !== x)).map(rest => [x, ...rest])) : [[]];
}

test("四次点击的登记按任意次序到达，只有最后一次可执行", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const now = performance.timeOrigin + performance.now();
  const clicks = [1, 2, 3, 4].map((n): SourceRequest => ({ type: "SOURCE_REQUEST", windowId: 1, id: String(n), order: now + n, action: "claim" }));
  for (const seq of permutations([0, 1, 2, 3])) {
    const revoked: string[] = [];
    const { request, owns } = sourceRequests((_, id) => revoked.push(id));
    for (const i of seq) {
      const c = clicks[i]!;
      if (request(c)) assert.ok(owns(c.id, 15, c.order));
    }
    for (const c of clicks) assert.equal(owns(c.id, 15), c.id === "4");
    assert.ok(!revoked.includes("4"));
    assert.equal(owns("4", 16, clicks[3]!.order), false);
    assert.equal(request({ ...clicks[0]!, action: "cancel" }), false);
    assert.ok(owns("4", 15));
  }
});

test("取消先于登记也有效，另一窗口独立，超时释放登记", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { request, owns } = sourceRequests(() => assert.fail("未登记的请求没有页面监听"));
  const a: SourceRequest = { type: "SOURCE_REQUEST", action: "claim", id: "a", windowId: 1, order: performance.timeOrigin + performance.now() };
  assert.ok(request(a));
  assert.ok(request({ ...a, windowId: 2, id: "b" }));
  assert.ok(request({ ...a, action: "cancel" }));
  assert.ok(!request(a));
  assert.ok(!owns("a", 3, a.order));
  assert.ok(owns("b", 4, a.order));
  t.mock.timers.tick(SOURCE_VISIT_TTL);
  assert.ok(!owns("b", 4));
});
