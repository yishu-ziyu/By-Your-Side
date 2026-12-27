import assert from "node:assert/strict";
import { test } from "node:test";
import { ANSWER_UI_SCHEMA } from "../shared/answer-ui-schema.js";
import { createStreamingParser } from "../shared/vendor/openui-lang-core/index.mjs";

test("替换流式富回答后不再沿用上一段无效字符提示", () => {
  const parser = createStreamingParser(ANSWER_UI_SCHEMA, "root");
  const errors = (text: string) => parser.set(text, false).meta.errors.map((e: { code: string }) => e.code);
  assert.ok(errors('root = Text("a") §\nnext = Text("b")').includes("unknown-character"));
  assert.ok(!errors('root = Text("abc")').includes("unknown-character"));
});
