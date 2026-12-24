import assert from "node:assert/strict";
import { test } from "node:test";
import { PLUGINS_KEY, withPlugin } from "../../../shared/plugins.js";

type Changes = Record<string, { oldValue?: unknown; newValue?: unknown }>;

test("翻译关掉以后，翻译改不了网页，还原仍然可以；关掉那一下通知一次", async () => {
  const listeners: Array<(changes: Changes, area: string) => void> = [];
  const ran: string[] = [];
  let stored: unknown = withPlugin(undefined, "translation", false);
  const tab = { id: 7, url: "https://example.com/", windowId: 1, active: true };

  (globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: { id: "ext", getURL: (path: string) => `chrome-extension://ext/${path}`, onMessage: { addListener: () => {} } },
    storage: {
      local: { get: async () => ({ [PLUGINS_KEY]: stored }) },
      session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      onChanged: { addListener: (fn: (changes: Changes, area: string) => void) => { listeners.push(fn); } },
    },
    tabs: { get: async () => tab, query: async () => [tab], onRemoved: { addListener: () => {} } },
    scripting: { executeScript: async ({ args }: { args: [{ action: string }] }) => { ran.push(args[0].action); return [{ result: { translated: 0 } }]; } },
  };

  const { pageTranslation, restoreTranslation } = await import("./exec/page-translation.js");
  const { watchPlugins } = await import("./plugins.js");
  let turnedOff = 0;
  watchPlugins({ translation: () => { turnedOff++; } });

  const set = (next: unknown) => { const oldValue = stored; stored = next; for (const fn of listeners) fn({ [PLUGINS_KEY]: { oldValue, newValue: next } }, "local"); };

  const begin = { action: "begin", tabId: 7 } as const;

  const refused = (error: { message: string; executionFact?: string }) => error.message.includes("翻译插件已关闭") && error.executionFact === "not_executed";
  await assert.rejects(pageTranslation(begin, "lead"), refused);
  assert.deepEqual(ran, []);

  await restoreTranslation(7);
  assert.deepEqual(ran, ["restore"]);

  set(withPlugin(stored, "translation", true));
  assert.equal(turnedOff, 0);

  await assert.rejects(
    pageTranslation(begin, "lead", async () => { set(withPlugin(stored, "translation", false)); }),
    refused,
    "准备期间被关掉，也不动网页",
  );
  assert.deepEqual(ran, ["restore"]);
  assert.equal(turnedOff, 1);
  set(withPlugin(stored, "translation", false));
  assert.equal(turnedOff, 1, "本来就关着，不重复还原");
});
