import test from "node:test";
import assert from "node:assert/strict";
import { sceneRuntime, readScene, nextWake } from "./scene.js";

const initial = { type: "init", width: 330 };
test("局部定时器可以重新计时、改时、取消，到点不无限重复", async () => {
  const v = await sceneRuntime(
    'function render(s,e){if(e.type==="init")wake(800);if(e.type==="timer")keep("留下这句话");return "…"}',
  );
  try {
    const first = v.update(initial);
    assert.equal(first.after, 800);
    const pending = nextWake(first.after, v.update({ type: "input", width: 250 }).after, "input");
    assert.equal(pending, 800);
    assert.equal(nextWake(pending, 120, "input"), 120);
    assert.equal(nextWake(pending, 0, "click"), undefined);
    const fired = v.update({ type: "timer", width: 250 });
    assert.equal(fired.note, "留下这句话");
    assert.equal(nextWake(pending, fired.after, "timer"), undefined);
  } finally {
    v.dispose();
  }
});
test("只给内容也能渲染，不用选项或结论", async () => {
  const v = await sceneRuntime('function render(){return "<figure><em>风</em></figure>"}');
  try {
    const out = v.update(initial);
    assert.equal(out.html, "<figure><em>风</em></figure>");
    assert.equal(out.note, "");
  } finally {
    v.dispose();
  }
});
test("不同事件和时间可推动同一份局部状态，不依赖外部接口", async () => {
  const v = await sceneRuntime(
    'function render(s,e){if(e.id==="a")s.x=e.x;if(e.type==="timer")s.y=1; return {html:"<svg><circle cx="+s.x+"></circle></svg>",note:s.y?"已停下":"",after:e.type==="down"?1000:null}}',
    { x: 0.75 },
  );
  try {
    assert.match(v.update(initial).html, /0.75/);
    const next = v.update({ type: "down", id: "a", x: 0.23, width: 320 });
    assert.equal(next.after, 1000);
    assert.equal(next.values.x, 0.23);
    const last = v.update({ type: "timer", width: 320 });
    assert.match(last.html, /0.23/);
    assert.equal(last.note, "已停下");
    assert.equal(last.after, undefined);
  } finally {
    v.dispose();
  }
});
test("文字作为纯数据传给解释器，浏览器和网络能力不可见", async () => {
  const v = await sceneRuntime(
    'function render(s,e){return [typeof window,typeof fetch,typeof chrome,typeof document,typeof process,esc(e.value)].join("|")}',
  );
  try {
    assert.equal(
      v.update({ type: "input", width: 400, value: '<b>"输入"</b>' }).html,
      "undefined|undefined|undefined|undefined|undefined|&lt;b&gt;&quot;输入&quot;&lt;/b&gt;",
    );
  } finally {
    v.dispose();
  }
});
test("限制单次运行时间，失败的内容不影响下一份", async () => {
  const v = await sceneRuntime("function render(){while(true){}}");
  try {
    assert.throws(() => v.update(initial));
  } finally {
    v.dispose();
  }
  await assert.rejects(sceneRuntime("function render(s, {"));
  const next = await sceneRuntime('function render(){return "好"}');
  try {
    assert.equal(next.update(initial).html, "好");
  } finally {
    next.dispose();
  }
});
test("交回侧栏的状态有大小和类型限制，嵌套对象不会转发", () => {
  const result = readScene(
    JSON.stringify({
      html: "<i>文</i>",
      note: "a".repeat(400),
      after: -1,
      values: { a: "小", b: false, c: {}, d: "x".repeat(700), constructor: 3 },
    }),
  );
  assert.deepEqual(Object.keys(result.values), ["a", "b"]);
  assert.equal(result.note, "");
  assert.equal(result.after, undefined);
  assert.throws(() => readScene(JSON.stringify({ html: "x".repeat(71000) })));
});
