import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TabCollectorController, type CollectorSession } from "./tab-collector.js";

describe("TabCollectorController", () => {
  it("collects unique visited HTTP(S) tabs and jumps to cell source quotes", async () => {
    const snapshots: CollectorSession[] = [];
    const jumps: Array<{ tabId: number; quote: string }> = [];

    const controller = new TabCollectorController(
      async (tabId, fields) => ({
        tabId,
        url: `https://hotel.example.com/${tabId}`,
        title: `Hotel ${tabId}`,
        cells: Object.fromEntries(fields.map((f) => [f, { value: `${f}-${tabId}`, quote: `原文-${f}-${tabId}` }])),
      }),
      async (tabId, quote) => {
        jumps.push({ tabId, quote });
      },
      (session) => snapshots.push(session),
    );

    controller.start(["价格", "评分"]);
    assert.equal(await controller.onTabVisited(10, "https://hotel.example.com/10"), true);
    assert.equal(await controller.onTabVisited(10, "https://hotel.example.com/10"), false);
    assert.equal(await controller.onTabVisited(11, "chrome://settings"), false);
    assert.equal(await controller.onTabVisited(12, "https://hotel.example.com/12"), true);
    assert.equal(controller.snapshot.rows.length, 2);

    assert.equal(await controller.inspectCell(controller.snapshot.rows[1]!, "价格"), true);
    assert.deepEqual(jumps, [{ tabId: 12, quote: "原文-价格-12" }]);
  });

  it("加载中先收到的一行，等网页加载完会换成完整的，之后不再重复收", async () => {
    let price = "—";
    const controller = new TabCollectorController(
      async (tabId, fields) => ({ tabId, url: "https://shop.test/a", title: "", cells: { [fields[0]!]: { value: price, quote: price } } }),
      async () => {},
      () => {},
    );
    controller.start(["价格"]);
    assert.equal(await controller.onTabVisited(1, "https://shop.test/a", true), true);
    price = "128";
    assert.equal(await controller.onTabVisited(1, "https://shop.test/a"), true);
    assert.equal(await controller.onTabVisited(1, "https://shop.test/a"), false);
    assert.deepEqual(controller.snapshot.rows.map((row) => row.cells["价格"]?.value), ["128"]);
  });

  it("加载完那次没读到：先前收到的价格还在，下次再看到这页会补上缺的", async () => {
    const reads: Array<Record<string, string>> = [{ 价格: "128", 亮点: "—" }, { 价格: "—", 亮点: "—" }, { 价格: "128", 亮点: "包邮" }];
    const controller = new TabCollectorController(
      async (tabId) => ({ tabId, url: "https://shop.test/a", title: "", cells: Object.fromEntries(Object.entries(reads.shift()!).map(([field, value]) => [field, { value, quote: value }])) }),
      async () => {},
      () => {},
    );
    const row = () => Object.values(controller.snapshot.rows[0]!.cells).map((cell) => cell.value);
    controller.start(["价格", "亮点"]);
    await controller.onTabVisited(1, "https://shop.test/a", true);
    await controller.onTabVisited(1, "https://shop.test/a");
    assert.deepEqual(row(), ["128", "—"]);
    await controller.onTabVisited(1, "https://shop.test/a");
    assert.deepEqual(row(), ["128", "包邮"]);
    assert.equal(controller.snapshot.rows.length, 1);
  });

  it("同一页还在加载时先后读两次只收一行，留最后那次；停止或换列以后迟到的不收", async () => {
    const waiting: Array<(value: string) => void> = [];
    const controller = new TabCollectorController(
      async (tabId, fields) => { const value = await new Promise<string>((resolve) => waiting.push(resolve)); return { tabId, url: "https://shop.test/a", title: "", cells: { [fields[0]!]: { value, quote: value } } }; },
      async () => {},
      () => {},
    );
    controller.start(["价格"]);
    const early = controller.onTabVisited(1, "https://shop.test/a"), complete = controller.onTabVisited(1, "https://shop.test/a");
    waiting[1]!("128");
    waiting[0]!("—");
    assert.deepEqual([await early, await complete], [false, true]);
    assert.deepEqual(controller.snapshot.rows.map((row) => row.cells["价格"]?.value), ["128"]);
    controller.start(["价格"]);
    const beforeStop = controller.onTabVisited(1, "https://shop.test/a");
    controller.stop();
    waiting[2]!("128");
    assert.equal(await beforeStop, false);
    controller.start(["价格"]);
    const oldColumns = controller.onTabVisited(1, "https://shop.test/a");
    controller.start(["评分"]);
    waiting[3]!("128");
    assert.equal(await oldColumns, false);
    assert.equal(controller.snapshot.rows.length, 0);
  });
});
