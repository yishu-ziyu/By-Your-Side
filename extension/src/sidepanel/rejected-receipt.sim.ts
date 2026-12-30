import assert from "node:assert/strict";
import test from "node:test";
import type { TaskActionRequest, TaskReceipt } from "../../../shared/task-actions.js";
import { receiptCopy } from "./receipt-copy.js";

class NodeStub {
  dataset: Record<string, string> = {};
  style = { setProperty() {} };
  children: NodeStub[] = [];
  own = "";
  className = "";
  id = "";
  hidden = false;
  classList = { add() {}, remove() {}, toggle() {} };
  private handlers: Record<string, () => void> = {};
  get textContent(): string { return this.own + this.children.map(child => child.textContent).join(""); }
  set textContent(value: string) { this.own = value; this.children = []; }
  setAttribute() {}
  append(...items: NodeStub[]) { this.children.push(...items); }
  appendChild(item: NodeStub) { this.children.push(item); return item; }
  replaceChildren(...items: NodeStub[]) { this.own = ""; this.children = items; }
  addEventListener(type: string, handler: () => void) { this.handlers[type] = handler; }
  click() { this.handlers.click?.(); }
  buttons(): NodeStub[] { return [...(this.className === "mt-head-button" && !this.hidden ? [this] : []), ...this.children.flatMap(child => child.buttons())]; }
}

async function mount(t: { after(fn: () => void): void }) {
  const before = new Map(["document", "location", "ResizeObserver"].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => new NodeStub(), createElementNS: () => new NodeStub(), addEventListener() {} } });
  Object.defineProperty(globalThis, "location", { configurable: true, value: { search: "" } });
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: class { observe() {} } });
  t.after(() => { for (const [name, prior] of before) if (prior) Object.defineProperty(globalThis, name, prior); else Reflect.deleteProperty(globalThis, name); });
  const { MaterialsTray } = await import("./materials-tray.js");
  const root = new NodeStub(), retried: TaskActionRequest[] = [];
  const tray = new MaterialsTray({
    root: root as never, app: new NodeStub() as never, inputHasText: () => false, conversationId: () => "c",
    onRetry: (request: TaskActionRequest) => { retried.push(request); return true; },
    page: () => null, selection: () => null, mentions: () => [], attachments: () => [], onMention() {}, onRemove() {},
  } as never);
  return { root, tray, retried };
}

const request: TaskActionRequest = { requestId: "a", conversationId: "c", source: "text", action: "start", expectedRunId: null, text: "整理订单" };
const rejected = (recovery: string, message: string): TaskReceipt => ({
  ...request, runId: null, targetTitle: "订单", status: "rejected", message, updatedAt: 1, recovery,
} as unknown as TaskReceipt);

test("状态类拒绝：输入框旁不再重复那句话，也不给必败的重试", async t => {
  const { root, tray } = await mount(t);
  tray.noteRequestSent(request);
  tray.noteReceipt(rejected("none", "原任务已停止或发生变化，操作未执行。"));
  assert.equal(root.textContent, "");
  assert.equal(root.buttons().length, 0);
});

test("瞬时原因的拒绝：输入框旁只留重试按钮", async t => {
  const { root, tray, retried } = await mount(t);
  tray.noteRequestSent(request);
  tray.noteReceipt(rejected("retry", "当前执行名额已满，请等待运行中的任务完成。"));
  assert.doesNotMatch(root.textContent, /名额/);
  assert.deepEqual(root.buttons().map(button => button.textContent), ["重试发送"]);
  root.buttons()[0]!.click();
  assert.deepEqual(retried, [request]);
});

test("对话里的回执是唯一的文字记录，并写明这句没送达", () => {
  const copy = receiptCopy(rejected("none", "原任务已停止或发生变化，操作未执行。"), "c");
  assert.equal(copy.collapsed, false);
  assert.equal(copy.summary, "未送达：原任务已停止或发生变化，操作未执行。");
});

test("只送到一部分的回执，不写成整句未送达", () => {
  const copy = receiptCopy({ ...rejected("none", "部分未送达：修改已送达当前任务：加日期列；补充未送达"), partial: true } as TaskReceipt, "c");
  assert.equal(copy.summary, "部分未送达：修改已送达当前任务：加日期列；补充未送达");
});
