import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { collectParallelAnswers, gradedTurn, hasOtherRunningConversations, panelActivitySignature } from "../eval/harness/job.mjs";
import { loadTraceEvents, runDeterministicChecks } from "../eval/harness/verifiers.mjs";

test("多轮评测不借用上一轮答案，空响应和收到提示分开记", () => {
  const history = [
    { cls: "msg user", text: "第一问" },
    { cls: "msg assistant", text: "上一轮的回答" },
    { cls: "msg user", text: "第二问" },
    { cls: "msg assistant", kind: "ack", text: "收到" },
  ];
  const failed = gradedTurn([...history, { cls: "msg assistant error", text: "模型返回了空响应" }]);
  assert.equal(failed.answers.length, 0);
  assert.equal(failed.empty?.text, "模型返回了空响应");
  const retried = gradedTurn([...failed.afterUser, { cls: "msg assistant", text: "重试成功" }]);
  assert.equal(retried.answers.length, 1);
  assert.equal(retried.answers[0].text, "重试成功");
  assert.equal(retried.empty, undefined);
});

test("评测记录搬家后，跟着记录移动的记忆备份仍不算用户下载", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bys-eval-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const task = { checks: { require_tool_or_page_change: true } };
  const tr = { downloads: [{ name: "download", path: join(dir, "old", "download") }], final_answer_verbatim: "已下载" };
  const check = () => runDeterministicChecks(task, tr, join(dir, "turn.trace.jsonl")).failures;
  writeFileSync(join(dir, "download"), '{"by-your-side-memory-backup":true}');
  assert.match(check().join(" "), /no tool execution/);
  writeFileSync(join(dir, "download"), "报告");
  assert.deepEqual(check(), []);
});

test("记录里有空值、损坏行或非事件时，仍能统计前后的有效事件", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bys-trace-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "turn.trace.jsonl");
  writeFileSync(path, ['{"type":"run_start"}', "null", "{", "[]", "false", "", '{"type":"turn_end"}'].join("\n"));
  assert.deepEqual(loadTraceEvents(path).map((row: { type: string }) => row.type), ["run_start", "turn_end"]);
});

test("并行任务评测在会话菜单默认收起且点选后自动关闭时，仍能判稳并收齐两段回答", async () => {
  type SimConv = {
    id: string;
    title: string;
    status: "" | "running" | "waiting" | "error";
    stateLabel: string;
    messages: Array<{ text: string; deliveryKind?: string; streaming?: boolean; cls?: string }>;
  };
  const convs: SimConv[] = [
    { id: "conv-2", title: "比价页", status: "", stateLabel: "刚才", messages: [{ text: "收到", deliveryKind: "ack" }, { text: "比价结果：B 更便宜" }] },
    { id: "conv-1", title: "订票页", status: "running", stateLabel: "进行中", messages: [{ text: "订票结果：直飞 09:30" }] },
  ];

  let selectedId = "conv-2";
  let openCount = 0;
  const storage = new Map<string, string>([["sideagent-panel-conversation", selectedId]]);
  const sessionStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => { storage.set(k, v); },
  };

  const inputFocus = { isConnected: true, focusCalls: 0, focus() { this.focusCalls += 1; activeElement = inputFocus; } };
  const filterFocus = { isConnected: true, focus() {} };
  let activeElement: { isConnected: boolean; focus: (opts?: unknown) => void } = inputFocus;

  type SimRow = {
    dataset: { conversationId: string };
    title: string;
    lastElementChild: { textContent: string; dataset: { status?: string } };
    getAttribute: (name: string) => string | null;
    querySelector: (sel: string) => { textContent: string; dataset?: { status?: string } } | null;
    closest: (sel: string) => { title: string } | null;
    click: () => void;
  };
  let renderedRows: SimRow[] = [];
  let renderedAssistants = [...convs[0]!.messages];

  const menu = { hidden: true };
  const syncSwitcherOther = () => convs.filter((c) => c.id !== selectedId && (c.status === "running" || c.status === "waiting")).length;
  const buildRows = () => {
    renderedRows = convs.map((c) => {
      const side = { textContent: c.stateLabel, dataset: c.status ? { status: c.status } : {} };
      const titleSpan = { textContent: c.title };
      const item = { title: `${c.title}\n状态行` };
      return {
        dataset: { conversationId: c.id },
        title: "",
        lastElementChild: side,
        getAttribute: (name: string) => (name === "aria-checked" ? String(c.id === selectedId) : null),
        querySelector: (sel: string) => (sel === ".conversation-menu-side" ? side : sel === ".conversation-menu-title" ? titleSpan : null),
        closest: (sel: string) => (sel === ".conversation-menu-item" ? item : null),
        click: () => {
          menu.hidden = true;
          renderedRows = [];
          if (c.id !== selectedId) {
            selectedId = c.id;
            sessionStorage.setItem("sideagent-panel-conversation", c.id);
            renderedAssistants = [];
            setTimeout(() => {
              if (selectedId === c.id) renderedAssistants = [...c.messages];
            }, 15);
          }
        },
      };
    });
  };

  const switcher = {
    get dataset() {
      const other = syncSwitcherOther();
      return other > 0 ? { other: String(other) } : {};
    },
    hasAttribute: (name: string) => name === "data-other" && syncSwitcherOther() > 0,
    click: () => {
      if (menu.hidden) {
        menu.hidden = false;
        openCount += 1;
        buildRows();
        activeElement = filterFocus;
      } else {
        menu.hidden = true;
        renderedRows = [];
      }
    },
  };

  const messageNodes = () => renderedAssistants.map((m) => ({
    className: m.cls ?? "msg assistant",
    innerText: m.text,
    textContent: m.text,
    dataset: { deliveryKind: m.deliveryKind ?? "" },
    classList: { contains: (cls: string) => (cls === "streaming" ? Boolean(m.streaming) : false) },
  }));

  const queryAll = (sel: string): unknown[] => {
    if (sel === "#conversation-switcher") return [switcher];
    if (sel === "#conversation-menu") return [menu];
    if (sel === "#conversation-menu [data-conversation-id]") return renderedRows;
    if (sel === "#conversation-menu:not([hidden]) [data-conversation-id]") return menu.hidden ? [] : renderedRows;
    const byId = /^#conversation-menu \[data-conversation-id="([^"]+)"\]$/.exec(sel);
    if (byId) return renderedRows.filter((r) => r.dataset.conversationId === byId[1]);
    if (sel === "#messages .msg") return [{className: "msg user", textContent: "本轮提问", dataset: {}}, ...messageNodes()];
    if (sel === "#messages .msg.assistant") return messageNodes().filter(n => n.className.includes("assistant"));
    if (sel === "#messages .msg.assistant.streaming, #messages .msg.assistant[data-revealing]") {
      return messageNodes().filter((n) => n.classList.contains("streaming"));
    }
    return [];
  };

  const doc = {
    get activeElement() { return activeElement; },
    querySelector: (sel: string) => queryAll(sel)[0] ?? null,
    querySelectorAll: (sel: string) => queryAll(sel),
  };

  const evalIn = async (_sid: string, expr: string) => new Function("document", "sessionStorage", `return (${expr});`)(doc, sessionStorage);

  assert.equal(await hasOtherRunningConversations(evalIn, "panel"), true);
  assert.equal(menu.hidden, true);
  assert.equal(activeElement, inputFocus);

  convs[1]!.status = "waiting";
  convs[1]!.stateLabel = "没做完";
  assert.equal(await hasOtherRunningConversations(evalIn, "panel"), false);
  assert.equal(menu.hidden, true);

  convs[1]!.status = "";
  convs[1]!.stateLabel = "刚才";
  const opensBeforeIdleCheck = openCount;
  assert.equal(await hasOtherRunningConversations(evalIn, "panel"), false);
  assert.equal(openCount, opensBeforeIdleCheck);

  const answers = await collectParallelAnswers(evalIn, "panel", { waitMs: 200, pollMs: 5 });
  assert.equal(menu.hidden, true);
  assert.deepEqual(answers, [
    "【比价页】（刚才）\n比价结果：B 更便宜",
    "【订票页】（刚才）\n订票结果：直飞 09:30",
  ]);

  const onlyThis = new Map([["conv-1", "本轮提问"]]);
  convs.splice(0, 1);
  const previous = [{ text: "旧答案" }, { text: "本轮提问", cls: "msg user" }];
  const noAnswer = [...previous, { text: "收到", deliveryKind: "ack" }, { text: "准备中", cls: "msg assistant opening-line" }];
  renderedAssistants = noAnswer;
  let polls = 0;
  const delayed = async (sid: string, expr: string) => {
    if (expr.includes("#messages") && ++polls === 3) renderedAssistants = [...noAnswer, { text: "本轮结果" }];
    return evalIn(sid, expr);
  };
  const delayedAnswers = await collectParallelAnswers(delayed, "panel", { turns: onlyThis, waitMs: 200, pollMs: 1 });
  assert.deepEqual(delayedAnswers, ["【订票页】（刚才）\n本轮结果"]);
  assert.equal(polls, 3);

  for (const incomplete of [
    [], noAnswer, [{ text: "收到", deliveryKind: "ack" }],
    [...previous, { text: "部分结果", streaming: true }],
    [...previous, { text: "服务中断", cls: "msg assistant error" }],
    [{ text: "旧提问", cls: "msg user" }, { text: "旧答案" }],
  ]) {
    renderedAssistants = incomplete;
    assert.deepEqual(await collectParallelAnswers(evalIn, "panel", { turns: onlyThis, waitMs: 0 }), []);
  }
});

test("并行评测把后台完成视为状态变化，不把判稳等待计入总耗时", () => {
  const panel = { msgs: [{ text: "前台回答" }], runs: [], abortVisible: false, running: false, streaming: false };
  let previous = "", finish = 0;
  for (const [now, running] of [[5, true], [10, true], [20, false], [25, false]] as const) {
    const signature = panelActivitySignature(panel, running);
    if (signature !== previous) { previous = signature; finish = now; }
  }
  assert.equal(finish, 20);
});
