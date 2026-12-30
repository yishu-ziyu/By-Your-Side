import assert from "node:assert/strict";
import { test } from "node:test";
import { isTaskHistoryEntry, type TaskHistoryEntry } from "../../shared/task-history.js";
import type { DocumentPersistence } from "./document-persistence.js";
import { formatTaskHistory, redactTaskSecrets, TaskHistoryStore } from "./task-history.js";

const entry = (over: Partial<TaskHistoryEntry> = {}): TaskHistoryEntry => ({
  id: "t1", conversationId: "c1", goal: "配置服务", revisions: [], hosts: ["example.com"], outcome: "complete",
  summary: "已完成", unfinished: [], startedAt: 1, endedAt: 2, ...over,
});

function memoryDoc(tasks: TaskHistoryEntry[]) {
  let raw: string | null = JSON.stringify({ format: 1, tasks });
  const doc = {
    read: async () => raw,
    write: async (next: string) => { raw = next; },
    exclusive: <T>(run: () => Promise<T>) => run(),
  } as unknown as DocumentPersistence;

  return { doc, raw: () => raw ?? "" };
}

test("任务历史：每个会再给模型看的字段都隐去密钥", () => {
  const clean = redactTaskSecrets(entry({
    goal: "用 Authorization: Bearer val_a1 调接口", summary: "密钥：val_b2 已写入", done: "api_key=val_c3 可用",
    page: "控制台 https://x.example/?token=val_d4", unfinished: ["确认 secret: val_e5"], title: "密码: val_f6", next: "token=val_g7",
  }));
  assert.doesNotMatch(JSON.stringify(clean), /val_/);
  assert.match(clean.summary, /已写入/);
});

test("任务历史：普通叙述不被当成密钥", () => {
  const plain = entry({ summary: "password reset 页面打不开，code review 已完成", done: "找到 3 个令牌说明" });
  assert.equal(redactTaskSecrets(plain), plain);
});

test("任务历史：短数字和普通说明不会连带改掉别处", async () => {
  const old = entry({ goal: "查 2026-12-26 的 16 个活动", summary: "验证码为 6 位，共 16 个活动" });
  const [read] = await new TaskHistoryStore(memoryDoc([old]).doc).list();
  assert.deepEqual([read!.goal, read!.summary], [old.goal, old.summary]);
  assert.equal(redactTaskSecrets(old), old);
});

test("任务历史：隐去后文字变长也仍是有效记录，再处理一次不再变化", () => {
  const long = entry({ goal: `${"长".repeat(588)} token=a1b2`, title: "整理后台密码: a1 的文档说明呀呀呀" });
  const clean = redactTaskSecrets(long);
  assert.equal(isTaskHistoryEntry(clean), true);
  assert.equal(redactTaskSecrets(clean), clean);
});

test("任务历史：旧版存下的内容读出来就已隐去，补标题时也一样", async () => {
  const { doc, raw } = memoryDoc([entry({ summary: "密钥：val_old1 已写入" })]);
  const store = new TaskHistoryStore(doc);
  assert.doesNotMatch(formatTaskHistory(await store.list(), true), /val_/);
  assert.doesNotMatch(formatTaskHistory([...await store.peekByIds(["t1"])], true), /val_/);
  assert.match(raw(), /val_old1/, "只是读一读不改写存档");
  await store.patchLabel("t1", 2, { title: "token=val_new2", next: "下一步" });
  await store.setNotHere("t1", "example.com", true);
  assert.match(raw(), /val_old1/, "别的改动也不改写用户的原话");
  assert.doesNotMatch(raw(), /val_new2/);
  assert.match(raw(), /下一步/);
  assert.doesNotMatch(formatTaskHistory(await store.list(), true), /val_/);
});

test("任务历史：只换掉密钥本身，前后的话都留着", () => {
  const after = "，然后打开订单页导出十二条，发给小王";
  const typed = redactTaskSecrets(entry({ goal: `密码：val_h8${after}`, summary: `密码：请到设置里自行修改${after}`, done: "token：128000 的上下文够用", page: "https://x.example/doc?key=abc12345def" }));
  assert.equal(typed.goal.endsWith(after), true);
  assert.doesNotMatch(typed.goal, /val_/);
  assert.equal(typed.summary, `密码：请到设置里自行修改${after}`);
  assert.equal(typed.done, "token：128000 的上下文够用");
  assert.match(typed.page!, /abc12345def/);
});

test("任务历史：补上的标题隐去后放不下时只是不写标题，整条记录照样读得到", async () => {
  const { doc } = memoryDoc([entry({ outcome: "partial" })]);
  const store = new TaskHistoryStore(doc);
  await store.patchLabel("t1", 2, { title: "整理 token abc123 的变更说明文档哦", next: "发给小王" });
  store.invalidateCache();
  const [read] = await store.list();
  assert.equal(read?.goal, "配置服务");
  assert.equal(isTaskHistoryEntry(read), true);
  assert.equal(read?.next, "发给小王");
});
