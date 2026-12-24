import assert from "node:assert/strict";
import test from "node:test";

let page = { url: "https://a.example/", readyState: "loading", shown: 0 };

(globalThis as unknown as { chrome: unknown }).chrome = {
  scripting: { executeScript: async () => [{ documentId: "new", result: page }] },
  tabs: { get: async () => ({ url: page.url, status: "loading" }), onUpdated: { addListener() {}, removeListener() {} } },
};

const { waitForInteractive } = await import("./page-readiness.js");

test("a page held up by one silent script is ready once its text is on screen; a blank one is still waited for", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const readyAfter = async (shown: number) => {
    page = { ...page, shown };
    let took: number | undefined;
    void waitForInteractive(1, 10_000, { previousDocumentId: "old" }).then(ready => { took = ready.waitMs; });

    for (let i = 0; i < 120 && took === undefined; i++) {
      for (let n = 0; n < 5; n++) await new Promise(resolve => setImmediate(resolve));
      t.mock.timers.tick(100);
    }

    return took;
  };

  assert.ok((await readyAfter(300))! <= 4_200);
  assert.ok((await readyAfter(0))! >= 10_000);
});
