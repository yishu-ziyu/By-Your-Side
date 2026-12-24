import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

let result: unknown = null;

(globalThis as unknown as { chrome: unknown }).chrome = {
  scripting: { executeScript: async () => [{ documentId: "new", result: typeof result === "function" ? result() : result }] },
  tabs: { get: async () => ({ url: "https://a.example/", status: "loading" }), onUpdated: { addListener() {}, removeListener() {} } },
};

const { waitForInteractive, waitForQuietDom } = await import("./page-readiness.js");

async function clocked<T>(t: TestContext, work: () => Promise<T>): Promise<T | undefined> {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let done: { value: T } | undefined;
  void work().then(value => { done = { value }; });

  for (let i = 0; i < 120 && !done; i++) {
    for (let n = 0; n < 5; n++) await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(100);
  }
  t.mock.timers.reset();

  return done?.value;
}

test("a page held up by one silent script is ready once its text is on screen; a blank one is still waited for", async t => {
  const readyAfter = (shown: number) => {
    result = { url: "https://a.example/", readyState: "loading", shown };

    return clocked(t, async () => (await waitForInteractive(1, 10_000, { previousDocumentId: "old" })).waitMs);
  };

  assert.ok((await readyAfter(300))! <= 4_200);
  assert.ok((await readyAfter(0))! >= 10_000);
});

test("a page is settled when its content stops growing, whatever else keeps moving", async t => {
  const page = (text: () => number, complete = true) => { result = () => ({ text: text(), controls: 40, complete, loadedMs: 5_000, openedAt: 0, url: "https://a.example/" }); };
  let ticks = 0;
  page(() => 5_000 + (ticks++ % 2));
  assert.ok((await clocked(t, () => waitForQuietDom(1)))! <= 600, "a clock that keeps ticking");

  ticks = 0;
  page(() => Math.min(ticks++, 15) * 300);
  assert.ok((await clocked(t, () => waitForQuietDom(1)))! >= 1_800, "text that keeps arriving");

  page(() => 0);
  result = (() => { const read = result as () => { controls: number }; return () => ({ ...read(), controls: 0 }); })();
  assert.ok((await clocked(t, () => waitForQuietDom(1)))! >= 3_000, "a blank page");

  page(() => 60, false);
  assert.ok((await clocked(t, () => waitForQuietDom(1)))! >= 3_000, "a shell with hardly any text while the page still loads");
});
