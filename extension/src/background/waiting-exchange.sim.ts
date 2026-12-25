import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanStoredHistory, exchangeRows, PanelHistory, storedExchanges } from "./panel-history.js";

test("任务没停时在网页上问完就退出浏览器：重开后问答补在聊天记录末尾，坏数据不补", () => {
  const saved = cleanStoredHistory({ updatedAt: 1, entries: [{ seq: 4, item: { kind: "user", text: "先前的任务" } }], waiting: [{ text: "这是什么", answer: "订单编号", attachments: [] }, { text: 1 }, null] });
  const history = new PanelHistory();
  history.restore(saved);
  const waiting = storedExchanges(saved);
  assert.equal(waiting.length, 1);
  for (const row of exchangeRows(waiting[0]!, "c1")) history.record(row);
  const rows = history.since();
  assert.deepEqual(rows.map((row) => row.seq), [4, 5, 6, 7, 8, 9]);
  assert.match(JSON.stringify(rows), /先前的任务.*这是什么.*订单编号/);
  assert.deepEqual(storedExchanges(undefined), []);
});
