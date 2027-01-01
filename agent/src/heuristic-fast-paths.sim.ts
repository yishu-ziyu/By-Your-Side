import assert from "node:assert/strict";
import { test } from "node:test";
import type { BrowseDay } from "../../shared/browse-habits.js";
import type { TaskRecord } from "../../shared/task-record.js";
import { loadBundled } from "../../scripts/checks/bundled.js";
import { MemoryRuntime } from "./memory-runtime.js";
import { MemoryStore } from "./memory-store.js";

function memoryDoc() {
  let content: string | null = null;
  return {
    read: async () => content,
    write: async (next: string) => { content = next; },
    exclusive: async <T>(fn: () => Promise<T>) => fn(),
  };
}

test("MemoryRuntime.noticeBrowsing skips the model on one-off browsing and caches unchanged habit digests", async () => {
  const store = new MemoryStore(memoryDoc());
  let calls = 0;
  let lastPayload = "";
  const runtime = new MemoryRuntime(store, "conv-1", () => {}, async (_system, input) => {
    calls += 1;
    lastPayload = input;
    return JSON.stringify({
      habits: [{
        key: "github:open-docs",
        habit: "看开源仓库时顺手打开文档",
        hosts: ["github.com"],
        days: ["2026-12-28", "2026-12-29"],
        times: 2,
      }],
    });
  });

  const noiseOnly: BrowseDay[] = [
    { day: "2026-12-28", hosts: ["news.example"], lines: ["08:00 打开 news.example/ 「首页」"] },
    { day: "2026-12-29", hosts: ["blog.example"], lines: ["09:00 打开 blog.example/post/1 「随手看一篇」"] },
  ];
  assert.deepEqual(await runtime.noticeBrowsing(noiseOnly, []), []);
  assert.equal(calls, 0);

  const withRoutine: BrowseDay[] = [
    {
      day: "2026-12-28",
      hosts: ["github.com", "noise.example"],
      lines: [
        "10:00 打开 github.com/a/b 「a/b」",
        "10:01 在 github.com 点「Docs」",
        "10:05 打开 noise.example/x 「噪音页」",
      ],
    },
    {
      day: "2026-12-29",
      hosts: ["github.com", "noise2.example"],
      lines: [
        "11:00 打开 github.com/c/d 「c/d」",
        "11:01 在 github.com 点「Docs」",
        "11:05 打开 noise2.example/y 「另一条噪音」",
      ],
    },
  ];
  const first = await runtime.noticeBrowsing(withRoutine, []);
  assert.equal(calls, 1);
  assert.equal(first.length, 1);
  assert.equal(first[0]!.ready, true);
  assert.ok(!lastPayload.includes("noise.example"));
  assert.ok(!lastPayload.includes("noise2.example"));

  const againWithExtraNoise: BrowseDay[] = [
    ...withRoutine,
    { day: "2026-12-30", hosts: ["noise3.example"], lines: ["12:00 打开 noise3.example/z 「新噪音」"] },
  ];
  const second = await runtime.noticeBrowsing(againWithExtraNoise, []);
  assert.equal(calls, 1);
  assert.equal(second.length, 1);
  assert.equal(second[0]!.ready, true);

  const dismissed = await runtime.noticeBrowsing(againWithExtraNoise, ["github:open-docs"]);
  assert.equal(calls, 1);
  assert.equal(dismissed[0]!.ready, undefined);
});

test("BrowserAgentSession.routeTaskInput and judgeNudge short-circuit locally without model access", async () => {
  const { BrowserAgentSession } = await loadBundled<typeof import("./session.js")>("agent/src/session.ts");
  const recorded: Array<{ type: string; data: unknown }> = [];
  const session = Object.assign(Object.create(BrowserAgentSession.prototype), {
    runTrace: { record: (type: string, data: unknown) => recorded.push({ type, data }) },
    memoryRuntime: { nudgeMemories: async () => [], hasSiteNudgeMethod: async () => false },
    plugins: () => ({}),
    modelRuntime: undefined,
    session: undefined,
  });

  const active = [{ id: "t1", state: "running", goal: "查天气", revision: 0 }] as unknown as TaskRecord[];
  const routed = await session.routeTaskInput("停", active);
  assert.deepEqual(routed, [{ action: "abort", taskId: "t1", text: "停" }]);
  assert.ok(recorded.some(item => item.type === "task_routing_fast"));

  const gated = await session.judgeNudge({
    page: { title: "Search", url: "https://www.google.com/search?q=test", text: "search result ".repeat(40) },
    recent: [],
  });
  assert.equal(gated, null);
  assert.ok(recorded.some(item => item.type === "nudge_verdict" && (item.data as { verdict?: string }).verdict === "gated"));
});
