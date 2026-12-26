import assert from "node:assert/strict";
import test from "node:test";
import { isPointAsk, parsePointReply, pickedUrl, pointReplyEnded, pointReplyStrays, pointReplyWhole, type PointBlock } from "./page-point.js";

const random = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };

const plain = (blocks: PointBlock[]) => blocks.map(({ op, slot, text }) => ({ op, slot, text }));

test("a finished reply becomes one block per directive", () => {
  assert.deepEqual(plain(parsePointReply("@@edit p2f_1\n周六 19:00\n@@edit p2f_2\n6\n@@say\n已填 2 项\n", true)), [
    { op: "edit", slot: "p2f_1", text: "周六 19:00" },
    { op: "edit", slot: "p2f_2", text: "6" },
    { op: "say", slot: "", text: "已填 2 项" },
  ]);
});

test("nothing after the end line reaches the page", () => {
  for (const junk of ["", "\n>xpath", "\n@@edit p2f_1\n大发时时彩", "\n\n乱码\n@@say\n假的"]) {
    for (const done of [true, false]) assert.deepEqual(plain(parsePointReply(`@@edit p2f_1\n6 人\n@@say\n已填好\n@@end${junk}`, done)), [{ op: "edit", slot: "p2f_1", text: "6 人" }, { op: "say", slot: "", text: "已填好" }]);
    assert.equal(pointReplyEnded(`@@say\n好\n@@end${junk}`), true);
  }

  assert.equal(pointReplyEnded("@@say\n好\n@@en"), false);
  assert.deepEqual(["@", "@@", "\n@@edit", "", "delines and", "[END]"].map(pointReplyStrays), [false, false, false, false, true, true]);
});

test("a finished reply that only lacks the end line is kept, a hollow one is not", () => {
  for (const text of ["@@answer\n中小家庭先受影响。", "@@agent", "@@chart 1\n@@answer\n上海最高。"]) assert.equal(pointReplyWhole(text), true, text);
  for (const text of ["", "@@", "@@answer\n", "@@edit p1f_1\n李雷\n@@say\n已填好", "@@edit p1f_1\n", "@@edit p1f_1\n李雷\n@@say", "delines and"]) assert.equal(pointReplyWhole(text), false, text);
});

test("a reply without directives is still an answer", () => {
  assert.deepEqual(plain(parsePointReply("看不出原因。", true)), [{ op: "answer", slot: "", text: "看不出原因。" }]);
});

test("triple-at directives parse cleanly without leaking markers", () => {
  assert.deepEqual(plain(parsePointReply("@@@answer\n大体是这样。\n@@@end", true)), [
    { op: "answer", slot: "", text: "大体是这样。" },
  ]);
  assert.equal(pointReplyEnded("@@@answer\n好\n@@@end"), true);
});

test("open directive parses cleanly", () => {
  assert.deepEqual(plain(parsePointReply("@@open\nhttps://github.com/vitejs/vite\n@@end", true)), [
    { op: "open", slot: "", text: "https://github.com/vitejs/vite" },
  ]);
});

test("guide directive parses cleanly and empty picks are accepted for whole-page guidance", () => {
  assert.deepEqual(plain(parsePointReply("@@guide\n@@end", true)), [{ op: "guide", slot: "", text: "" }]);
  assert.equal(pointReplyWhole("@@guide"), true);
  assert.equal(pointReplyWhole("@@guide\n@@end"), true);
  assert.equal(isPointAsk({
    question: "上个月的发票从哪导？",
    title: "报销后台",
    url: "https://portal.test/invoices",
    picks: [],
    slots: [],
    images: [],
    history: [],
  }), true);
  assert.equal(isPointAsk({
    question: "   ",
    title: "报销后台",
    url: "https://portal.test/invoices",
    picks: [],
    slots: [],
    images: [],
    history: [],
  }), false);
});

test("pickedUrl accepts exact picked links and text urls while rejecting fabricated, prefix-spoofed, or unsafe urls", () => {
  const makePick = (text: string, links?: Array<{ text: string; href: string }>) => ({
    picks: [{ id: "p1", tabId: 1, title: "t", url: "https://host.test", pageTitle: "p", text, ...(links ? { links } : {}) }],
  });

  assert.equal(pickedUrl(makePick("源码地址：https://github.com/vitejs/vite"), "https://github.com/vitejs/vite"), "https://github.com/vitejs/vite");
  assert.equal(pickedUrl(makePick("Vite 仓库", [{ text: "Vite", href: "https://github.com/vitejs/vite" }]), "https://github.com/vitejs/vite"), "https://github.com/vitejs/vite");
  assert.equal(pickedUrl(makePick("见（https://github.com/vitejs/vite）。"), "https://github.com/vitejs/vite"), "https://github.com/vitejs/vite");
  assert.equal(pickedUrl(makePick("See https://example.test/docs, and https://en.wikipedia.org/wiki/React_(software)."), "https://example.test/docs"), "https://example.test/docs");
  assert.equal(pickedUrl(makePick("See https://en.wikipedia.org/wiki/React_(software)."), "https://en.wikipedia.org/wiki/React_(software)"), "https://en.wikipedia.org/wiki/React_(software)");
  assert.equal(pickedUrl(makePick("纯文字说明没有地址"), "https://github.com/vitejs/vite"), null);
  assert.equal(pickedUrl(makePick("https://a.com.evil.test"), "https://a.com"), null);
  assert.equal(pickedUrl(makePick("https://a.com"), "https://a.com.evil.test"), null);
  assert.equal(pickedUrl(makePick("javascript:alert(1)", [{ text: "x", href: "javascript:alert(1)" }]), "javascript:alert(1)"), null);
});

test("text that arrives in pieces never shows a directive and never takes back what it wrote", () => {
  const next = random(20261222);
  const words = ["周六", " 19:00", "@", "a@b.com", "\n", "第二行", "@@", "6 人", " ", "@@edit"];

  for (let round = 0; round < 400; round++) {
    const count = 1 + Math.floor(next() * 4);
    const expected = Array.from({ length: count }, (_, i) => ({ slot: `s_${i}`, text: Array.from({ length: Math.floor(next() * 6) }, () => words[Math.floor(next() * 6)]).join("") }));
    const reply = expected.map(e => `@@edit ${e.slot}\n${e.text}\n`).join("");
    const final = plain(parsePointReply(reply, true));
    assert.deepEqual(final.map(b => b.slot), expected.map(e => e.slot), `round ${round}`);
    const seen = new Map<number, string>();

    for (let end = 1; end <= reply.length; end += 1 + Math.floor(next() * 5)) {
      for (const [index, block] of parsePointReply(reply.slice(0, end), false).entries()) {
        assert.equal(block.slot, final[index]!.slot, `round ${round}: slot changed while arriving`);
        assert.ok(!/^@{2,3}(edit|insert|answer|chart|say|agent)\b/m.test(block.text), `round ${round}: a directive leaked into the page: ${JSON.stringify(block.text)}`);
        const before = seen.get(index) ?? "";
        assert.ok(block.text.trimEnd().startsWith(before.trimEnd()), `round ${round}: written text was taken back`);
        assert.ok(final[index]!.text.startsWith(block.text.trimEnd()), `round ${round}: showed text that is not in the final reply`);
        seen.set(index, block.text);
      }
    }
  }
});
