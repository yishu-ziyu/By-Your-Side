import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { evidenceLine, mergeEvidence, readbackKey } from "./claim-hold.js";
import type { FieldReadback } from "../../../shared/protocol.js";

describe("claim-hold sidebar readback slot deduplication", () => {
  it("deduplicates same logical field across changing AX refs using slot and pageTarget", () => {
    const pageTarget = { tabId: 42, url: "https://x.com/i/chat/100?utm_source=test" };
    const firstRb: FieldReadback = { name: "Message", match: "same", observed: "Thanks! I'll give it a try.", slot: "editable:Message#0" };
    const secondRb: FieldReadback = { name: "Message", match: "same", observed: "Thanks! I'll give it a try.", slot: "editable:Message#0" };

    const k1 = readbackKey("@85466", "tab-start", firstRb, pageTarget);
    const k2 = readbackKey("@93711", "tab-start", secondRb, { tabId: 42, url: "https://x.com/i/chat/100" });
    assert.equal(k1, k2);

    const l1 = evidenceLine(firstRb, k1);
    const l2 = evidenceLine(secondRb, k2);
    assert.ok(l1 && l2);
    const merged = mergeEvidence(mergeEvidence([], l1), l2);
    assert.equal(merged.length, 1);
    assert.equal(merged[0]?.field, "Message");
  });

  it("keeps distinct rows for two different same-name inputs with distinct slot ordinals", () => {
    const pageTarget = { tabId: 7, url: "https://form.test/apply" };
    const rb0: FieldReadback = { name: "姓名", match: "same", observed: "张三", slot: "input:姓名#0" };
    const rb1: FieldReadback = { name: "姓名", match: "same", observed: "李四", slot: "input:姓名#1" };

    const k0 = readbackKey("@10", "tab-7", rb0, pageTarget);
    const k1 = readbackKey("@11", "tab-7", rb1, pageTarget);
    assert.notEqual(k0, k1);

    const lines = mergeEvidence(mergeEvidence([], evidenceLine(rb0, k0)!), evidenceLine(rb1, k1)!);
    assert.equal(lines.length, 2);
  });

  it("deduplicates type_text without target when slot and pageTarget match fill", () => {
    const pageTarget = { tabId: 42, url: "https://x.com/i/chat/100" };
    const fillRb: FieldReadback = { name: "Message", match: "same", observed: "Hello", slot: "editable:Message#0" };
    const typeRb: FieldReadback = { name: "Message", match: "same", observed: "Hello world", slot: "editable:Message#0" };

    const kFill = readbackKey("@12", "tab-start", fillRb, pageTarget);
    const kType = readbackKey(undefined, "tab-start", typeRb, pageTarget);
    assert.equal(kFill, kType);

    const lines = mergeEvidence(mergeEvidence([], evidenceLine(fillRb, kFill)!), evidenceLine(typeRb, kType)!);
    assert.equal(lines.length, 1);
    assert.equal(lines[0]?.value, "Hello world");
  });

  it("separates same slot across different SPA routes and hides sensitive readbacks", () => {
    const rb: FieldReadback = { name: "Message", match: "same", observed: "Hi", slot: "editable:Message#0" };
    const kChat1 = readbackKey("@1", "tab-start", rb, { tabId: 42, url: "https://x.com/i/chat/1" });
    const kChat2 = readbackKey("@2", "tab-start", rb, { tabId: 42, url: "https://x.com/i/chat/2" });
    assert.notEqual(kChat1, kChat2);

    const sensitive: FieldReadback = { name: "密码", match: "unreadable", sensitive: true, slot: "input:#0" };
    assert.equal(evidenceLine(sensitive, "k"), null);
  });
});

it("未提供字段编号时，跨标签页的同名字段不覆盖", () => {
  const value: FieldReadback = {name: "姓名", match: "same", observed: "甲"};
  assert.notEqual(readbackKey(undefined, "tab-1", value), readbackKey(undefined, "tab-2", value));
});
