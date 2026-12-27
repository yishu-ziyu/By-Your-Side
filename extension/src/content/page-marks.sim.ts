import assert from "node:assert/strict";
import { test } from "node:test";
import { createPageMarks } from "./page-marks.js";

class Target {
  isConnected = true;
  constructor(public parentNode: Target | null = null) {}
}

class TextRange {
  collapsed = false;
  constructor(public startContainer: Target, public endContainer: Target) {}
}

function page() {
  const navigation = new EventTarget();
  const win = Object.assign(new EventTarget(), { navigation });
  const location = { href: "https://community.example/chat" };
  const watched = new Set<Target>();
  let notify: () => void;
  class Observer {
    constructor(callback: () => void) { notify = callback; }
    observe(node: Target, options: MutationObserverInit) {
      assert.ok(!options.subtree);
      watched.add(node);
    }
    disconnect() { watched.clear(); }
  }

  Object.assign(globalThis, { window: win, location, Range: TextRange, ShadowRoot: class {}, MutationObserver: Observer });
  const removed: HTMLDivElement[] = [];
  let layouts = 0;
  const marks = createPageMarks(stale => removed.push(...stale), () => { layouts++; });
  const add = (target: Target | TextRange) => {
    const el = {} as HTMLDivElement;
    marks.add(el, target as unknown as Node | Range);
    return el;
  };
  const navigate = (to: string, event = "currententrychange") => {
    location.href = to;
    (event === "currententrychange" ? navigation : win).dispatchEvent(new Event(event));
  };

  return { marks, location, watched, removed, add, navigate, mutate: () => notify(), layouts: () => layouts };
}

test("同文档切页会清掉旧标记，即使原节点仍在；同网址更新历史状态则保留", () => {
  const p = page();
  const target = new Target();
  const first = p.add(target);
  p.navigate(p.location.href);
  assert.equal(p.removed.length, 0);
  p.navigate("https://community.example/home");
  assert.deepEqual(p.removed, [first]);
  assert.equal(p.watched.size, 0);

  const second = p.add(target);
  p.navigate(p.location.href, "popstate");
  assert.deepEqual(p.removed, [first]);
  p.navigate("https://community.example/home#/chat", "hashchange");
  assert.deepEqual(p.removed, [first, second]);
});

test("原地替换消息和折叠文字范围只清理失效的圈，其他标记继续定位", () => {
  const p = page();
  const parent = new Target();
  const first = new Target(parent);
  const second = new Target(parent);
  const range = new TextRange(new Target(parent), new Target(parent));
  const a = p.add(first);
  const b = p.add(range);
  const c = p.add(second);
  assert.ok(p.watched.has(parent) && p.watched.has(range.endContainer));
  first.isConnected = false;
  range.collapsed = true;
  p.mutate();
  assert.deepEqual(p.removed, [a, b]);
  assert.deepEqual(p.watched, new Set([parent, second]));
  assert.equal(p.layouts(), 1);
  p.marks.remove(c);
  assert.equal(p.watched.size, 0);
});

test("导航回调晚于新标记时只清旧的，主动清除后不再响应页面变化", () => {
  const p = page();
  const old = p.add(new Target());
  p.location.href = "https://community.example/home";
  const fresh = p.add(new Target());
  p.navigate(p.location.href, "popstate");
  assert.deepEqual(p.removed, [old]);
  p.navigate("https://community.example/chat", "popstate");
  assert.deepEqual(p.removed, [old, fresh]);
  p.add(new Target());
  p.marks.clear();
  p.navigate("https://community.example/home");
  assert.equal(p.watched.size, 0);
  assert.deepEqual(p.removed, [old, fresh]);
});
