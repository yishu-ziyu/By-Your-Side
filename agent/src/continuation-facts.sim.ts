import assert from "node:assert/strict";
import test from "node:test";
import { makeLoop, makeModels, type SessionModule } from "../../scripts/acceptance/fixtures/agent-session.js";
import { loadBundled } from "../../scripts/checks/bundled.js";
import type { PageContext } from "../../shared/protocol.js";
import { TaskProgress } from "./task-progress.js";
import type { ToolRpc } from "./rpc.js";

const page: PageContext = { tabId: 7, title: "Pizza order", url: "https://example.test/order" };
const FIRST = "大号，加培根和洋葱，先不要提交";
const LAST = "现在帮我把订单提交了";
const FACTS = [
  { tabId: 7, name: "Customer name", state: "kept" },
  { tabId: 7, name: "Telephone", state: "changed" },
  { tabId: 7, name: "Pizza Size", state: "before", undone: true },
];

type Snapshot = ReturnType<TaskProgress["snapshot"]>;
type Internal = {
  activeGoal: string;
  conversationSnapshot: () => Snapshot | null;
  subscribeEvents(): void;
  sendUserMessage(text: string, context?: PageContext): void;
  holdForUser(): unknown;
  queueSteerForResume(text: string, context?: PageContext): void;
  continueAfterHandback(context: PageContext, snapshot: string): Promise<boolean>;
  resumeInterruptedTask(snapshot: Snapshot, context: PageContext, attachments?: undefined, pages?: undefined, amended?: boolean): Promise<void>;
};

async function example(facts: unknown[]) {
  const { BrowserAgentSession } = await loadBundled<SessionModule<Internal>>("agent/src/session.ts");
  const progress = new TaskProgress("synthetic");
  progress.request(FIRST, page);
  progress.observe({ type: "agent_event", event: { kind: "agent_start" } });
  progress.recordRequirement(LAST, page);
  const sent: string[] = [], asked: unknown[] = [];
  let notify: ((event: { type: "agent_start" }) => void) | undefined;
  const loop = makeLoop({
    subscribe: (handler: typeof notify) => { notify = handler; return () => { notify = undefined; }; },
    prompt: async (text: string) => { sent.push(text); notify?.({ type: "agent_start" }); },
  });
  const rpc = {
    getPageTarget: () => page.tabId, drainTabActivity: () => null,
    call: async (name: string, params: Record<string, unknown>) => {
      if (name === "field_history") { asked.push(params); return { fields: facts }; }
      if (name === "list_tabs") return { tabs: [{ ...page, id: page.tabId, windowId: 1, active: true }] };
      return { ...page, text: "SNAPSHOT", totalChars: 8 };
    },
  } as unknown as ToolRpc;
  const session = new BrowserAgentSession(loop, null, { emit() {}, setStatus() {} }, makeModels(), 100, null, rpc);
  session.activeGoal = LAST;
  session.conversationSnapshot = () => progress.snapshot();
  session.subscribeEvents();
  return { session, progress, sent, asked };
}

function bothRequirements(prompt: string) {
  assert.ok(prompt.includes(FIRST), "较早的要求要在提示里");
  assert.ok(prompt.indexOf(LAST) > prompt.indexOf(FIRST), "后说的排在后面");
  assert.match(prompt, /later one wins/);
  assert.doesNotMatch(prompt, /Original user goal/, "最后一句短话不能被标成原目标");
  assert.doesNotMatch(prompt, /user's current decisions|treat every completed step as complete/);
}

async function handback(facts: unknown[], said?: string) {
  const x = await example(facts);
  x.session.holdForUser();
  if (said) x.session.queueSteerForResume(said, page);
  assert.equal(await x.session.continueAfterHandback(page, "SNAPSHOT"), true);
  return x;
}

test("交还：按助手写过的值分三类陈述事实，带上全部要求", async () => {
  const x = await handback(FACTS);
  const prompt = x.sent[0]!;
  bothRequirements(prompt);
  assert.match(prompt, /still hold[^\n]*Customer name/i);
  assert.match(prompt, /Differ from what your fill tool last wrote[^\n]*Telephone/i);
  assert.match(prompt, /before you wrote[^\n]*Pizza Size[^\n]*restore button/i);
  assert.deepEqual(x.asked, [{ keep: true }]);
});

test("交还：没有事实就不对页面上的值下任何断言", async () => {
  const x = await handback([]);
  bothRequirements(x.sent[0]!);
  assert.doesNotMatch(x.sent[0]!, /visible values|Fields you wrote/);
});

test("暂停时只说了继续，被别人改过的栏仍要保留；带了新要求就按新要求", async () => {
  assert.deepEqual((await handback(FACTS, "继续")).asked, [{ keep: true }]);
  assert.deepEqual((await handback(FACTS, "电话换成 139 那个")).asked, [{ keep: false }]);
});

async function ordinaryTurn(text: string, running: boolean) {
  const x = await example(FACTS);
  const steered: string[] = [];
  const loop = (x.session as unknown as { session: { isStreaming: boolean; steer(text: string): Promise<void> } }).session;
  Object.defineProperty(loop, "isStreaming", { value: running, configurable: true });
  loop.steer = async (input: string) => { steered.push(input); };
  x.session.sendUserMessage(text, page);
  for (let i = 0; i < 50 && !(running ? steered : x.sent).length; i++) await new Promise(resolve => setTimeout(resolve, 10));
  return { asked: x.asked, prompt: (running ? steered : x.sent)[0]! };
}

for (const running of [false, true]) {
  const way = running ? "插话" : "新一轮";

  test(`普通${way}里只说继续：取一次字段事实并保住别人改过的栏`, async () => {
    const x = await ordinaryTurn("继续", running);
    assert.deepEqual(x.asked, [{ keep: true }]);
    assert.match(x.prompt, /Telephone/);
  });

  test(`普通${way}里提了新要求：解除保护，事实照样告诉模型`, async () => {
    const x = await ordinaryTurn("电话换成 139 那个", running);
    assert.deepEqual(x.asked, [{ keep: false }]);
    assert.match(x.prompt, /Differ from what your fill tool last wrote[^\n]*Telephone/i);
  });
}

test("中断续接：同样列要求和字段事实，带新要求时不锁住旧值", async () => {
  for (const amended of [false, true]) {
    const x = await example(FACTS);
    x.progress.interrupt("manual_continuation");
    const snapshot = x.progress.snapshot();
    await x.session.resumeInterruptedTask({ ...snapshot, goal: LAST }, page, undefined, undefined, amended);
    const prompt = x.sent[0]!;
    bothRequirements(prompt);
    assert.match(prompt, /Differ from what your fill tool last wrote[^\n]*Telephone/i);
    assert.deepEqual(x.asked, [{ keep: !amended }]);
  }
});
