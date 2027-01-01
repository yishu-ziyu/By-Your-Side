import assert from "node:assert/strict";
import { test } from "node:test";
import { LruMap } from "./conversation-lru.js";
import { AnswerSourceTurns } from "../../../shared/answer-source.js";

test("LruMap：按最近访问淘汰旧会话缓存并尊重保护谓词", () => {
  const evicted: string[] = [];
  let active = "c-10";
  const cache = new LruMap<string, { data: string }>(
    8,
    key => evicted.push(key),
    key => key !== active,
  );

  for (let i = 1; i <= 10; i += 1) {
    active = `c-${i}`;
    cache.set(active, { data: `img-${i}` });
  }

  assert.equal(cache.size, 8);
  assert.deepEqual(evicted, ["c-1", "c-2"]);

  assert.deepEqual(cache.get("c-3"), { data: "img-3" });
  active = "c-11";
  cache.set("c-11", { data: "img-11" });
  assert.equal(cache.has("c-3"), true, "刚访问过的 c-3 刷新为最新，不被淘汰");
  assert.equal(cache.has("c-4"), false, "最久未用的 c-4 被淘汰");
  assert.deepEqual(evicted, ["c-1", "c-2", "c-4"]);

  active = "c-5";
  cache.set("c-12", { data: "img-12" });
  assert.equal(cache.has("c-5"), true, "受保护的活跃会话不被淘汰");
  assert.equal(cache.has("c-6"), false, "跳过受保护项淘汰下一旧项 c-6");
});

test("AnswerSourceTurns：长会话按最近 16 轮上限收拢来源表，切会话清空", () => {
  const turns = new AnswerSourceTurns();
  for (let i = 1; i <= 25; i += 1) {
    turns.select(`run-${i}`);
    turns.receive([{ id: `s${String(i).padStart(8, "0")}`, from: `https://example.org/${i}`, text: `第 ${i} 轮原文内容` }]);
  }

  turns.select("run-25");
  assert.equal(turns.current.has("s00000025"), true);
  turns.select("run-1");
  assert.equal(turns.current.size, 0, "超过 16 轮上限的旧轮次来源表已被淘汰");

  turns.clear();
  assert.equal(turns.current.size, 0);
});
