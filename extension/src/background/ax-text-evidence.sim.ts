import assert from "node:assert/strict";
import { test } from "node:test";
import { axTextEvidence } from "./ax-text-evidence.js";

test("正文截断后不能跳过中间段落继续拼接后文", () => {
  const blocks = ["a".repeat(63999), "后续", "尾"].map((value, i) => ({ nodeId: String(i), name: { value }, role: { value: "StaticText" } }));
  const result = axTextEvidence(blocks);
  assert.ok(result.truncated);
  assert.deepEqual(result.fragments.map(x => x.id), ["ax-0"]);
});
