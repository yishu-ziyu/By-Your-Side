import assert from "node:assert/strict";
import test from "node:test";
import { diagramCitationEnd } from "./answer-cards.js";
import { bareSketchesEnd } from "./answer-sketch.js";
import { IncrementalBlockFreezer, type BlockSplitResult, type StreamBlock, type StreamBlockKind } from "./block-freezer.js";

function refClassify(raw: string): StreamBlockKind {
  const afterBlankLines = raw.replace(/^(?:[ \t\r]*\n)+/, "");
  const trimmed = afterBlankLines.trimStart();

  if (/^<(?:card|app|ui|sketch)[\s>]|^<diagram>/.test(trimmed)) return "card";
  if (/^ {0,3}(?:```|~~~)/.test(afterBlankLines)) return "code";
  if (/^\|.+\|\s*\n\s*\|[\s:|-]+\|/.test(trimmed)) return "table";

  return "markdown";
}

type RefFence = { char: string; len: number };

function refFenceOpen(line: string): RefFence | null {
  const match = /^ {0,3}(`{3,}|~{3,})/.exec(line);

  if (!match) return null;
  const token = match[1]!;

  if (token[0] === "`" && line.slice(match[0].length).includes("`")) return null;

  return { char: token[0]!, len: token.length };
}

function refFenceClose(line: string, fence: RefFence): boolean {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*\r?$/.exec(line);

  return Boolean(match && match[1]![0] === fence.char && match[1]!.length >= fence.len);
}

function refCustomEnd(source: string, at: number, tag: string): number {
  if (tag === "sketch") {
    const span = bareSketchesEnd(source, at);

    return span.writing ? -1 : span.end;
  }
  const closeTag = `</${tag}>`;
  const closeAt = source.indexOf(closeTag, at);

  if (closeAt < 0) return -1;
  const end = closeAt + closeTag.length;

  if (tag !== "diagram") return end;
  const span = diagramCitationEnd(source, end);

  return span.writing ? -1 : span.end;
}

class ReferenceBlockFreezer {
  private frozenBlocks: StreamBlock[] = [];
  private frozenEnd = 0;
  private lastSource = "";

  update(source: string, final: boolean): BlockSplitResult {
    if (!source.startsWith(this.lastSource.slice(0, this.frozenEnd))) {
      let keep = 0;

      while (keep < this.frozenBlocks.length && source.startsWith(this.frozenBlocks[keep]!.raw, this.frozenBlocks[keep]!.start)) {
        keep += 1;
      }
      this.frozenBlocks.length = keep;
      this.frozenEnd = keep > 0 ? this.frozenBlocks[keep - 1]!.end : 0;
    }
    this.lastSource = source;

    for (const seg of this.scanNewBoundaries(source, this.frozenEnd)) {
      const raw = source.slice(seg.start, seg.end);

      if (!raw.trim()) {
        this.frozenEnd = seg.end;
        continue;
      }
      this.frozenBlocks.push({
        index: this.frozenBlocks.length,
        kind: refClassify(raw),
        raw,
        start: seg.start,
        end: seg.end,
        frozen: true,
        hasRef: raw.includes("{="),
      });
      this.frozenEnd = seg.end;
    }

    const blocks = [...this.frozenBlocks];
    const tailRaw = source.slice(this.frozenEnd);

    if (tailRaw.trim().length > 0) {
      blocks.push({
        index: blocks.length,
        kind: refClassify(tailRaw),
        raw: tailRaw,
        start: this.frozenEnd,
        end: source.length,
        frozen: final,
        hasRef: tailRaw.includes("{="),
      });
    }

    if (final && tailRaw.trim().length > 0) {
      this.frozenBlocks = blocks;
      this.frozenEnd = source.length;
    }

    return { blocks, frozenCount: this.frozenBlocks.length, frozenEnd: this.frozenEnd };
  }

  private scanNewBoundaries(source: string, from: number): Array<{ start: number; end: number }> {
    const segs: Array<{ start: number; end: number }> = [];
    let blockStart = from;
    let i = from;
    let mode: "markdown" | "math" | RefFence = "markdown";

    while (i < source.length) {
      if (mode === "markdown") {
        const tagMatch = /^<(card|app|ui|sketch)(?=[\s>])|^<diagram>/.exec(source.slice(i));

        if (tagMatch) {
          if (i > blockStart && source.slice(blockStart, i).trim()) {
            segs.push({ start: blockStart, end: i });
            blockStart = i;
          }
          const endPos = refCustomEnd(source, tagMatch[1] === "sketch" ? i : i + tagMatch[0].length, tagMatch[1] ?? "diagram");

          if (endPos < 0) break;
          segs.push({ start: blockStart, end: endPos });
          blockStart = endPos;
          i = endPos;
          continue;
        }
      }

      const nl = source.indexOf("\n", i);

      if (nl < 0) break;
      const line = source.slice(i, nl);
      const nextPos = nl + 1;

      if (typeof mode === "object") {
        if (refFenceClose(line, mode)) {
          mode = "markdown";
          segs.push({ start: blockStart, end: nextPos });
          blockStart = nextPos;
        }
        i = nextPos;
        continue;
      }
      if (mode === "math") {
        if ((line.match(/\$\$/g) ?? []).length % 2 === 1) {
          mode = "markdown";
          segs.push({ start: blockStart, end: nextPos });
          blockStart = nextPos;
        }
        i = nextPos;
        continue;
      }

      const opened = refFenceOpen(line);

      if (opened) {
        if (i > blockStart && source.slice(blockStart, i).trim()) {
          segs.push({ start: blockStart, end: i });
          blockStart = i;
        }
        mode = opened;
        i = nextPos;
        continue;
      }
      if ((line.match(/\$\$/g) ?? []).length % 2 === 1) {
        if (i > blockStart && source.slice(blockStart, i).trim()) {
          segs.push({ start: blockStart, end: i });
          blockStart = i;
        }
        mode = "math";
        i = nextPos;
        continue;
      }
      if (line.trim() === "" && i > blockStart && source.slice(blockStart, i).trim()) {
        const afterBlank = source.slice(nextPos);

        if (afterBlank.length > 0 && !/^[ \t]+(?:\S|$)/.test(afterBlank)) {
          segs.push({ start: blockStart, end: nextPos });
          blockStart = nextPos;
        }
      }
      i = nextPos;
    }

    return segs;
  }
}

const COMPOSITE_FIXTURE = [
  "\n\n开篇结论：总开销稳定在 {=budget_ms} 以内，详见下表。",
  "- 列表第一项\n\n  缩进续行不应切碎当前列表块\n   \n下一段正由空行加空白行隔开。",
  "```foo`bar\n反引号信息串不是围栏代码块，仍归普通段落。\n```",
  "<card title=\"性能核算\">\n<stat id=\"budget_ms\" label=\"帧预算\" value=\"0.35\" unit=\"ms\" />\n</card>",
  "$$\nE = mc^2 + \\sum_{i=1}^{n} x_i\n$$",
  "单行公式 $$a + b = c$$ 不进入多行数学模式，而奇数 $$$ 触发数学块：\n$$$\nx = 1\n$$",
  "```ts\nconst a = 1;\n  ```\r\n",
  "~~~python\ndef calc():\n    return 42\n~~~~",
  "<diagram>graph LR\nA[\"输入\"] --> B[\"输出\"]</diagram>\n<cite node=\"B\" source=\"s1234abcd\" anchor=\"核心指标\">原文</cite>",
  "<sketch id=\"tip\" kind=\"tooltip\" name=\"提示\" opens=\"悬停\" trigger=\"按钮\" body=\"详情\" />",
  "<ui title=\"面板\">page = Col([Text(\"ok\")])</ui>",
  "<app title=\"计算器\"><div>app</div></app>",
  "| 阶段 | 耗时 | 结论 |\n| --- | :---: | ---: |\n| 扫描 | 0.01ms | 通过 |\n| 挂载 | 0.09ms | 通过 |",
  "收尾引用 {=budget_ms}。",
].join("\n\n");

test("逐字符流式推进与原版实现 100% 等价（含卡片、围栏、公式、图表引用、空行前瞻与 {= 跨帧切分）", () => {
  const freezer = new IncrementalBlockFreezer();
  const oracle = new ReferenceBlockFreezer();

  for (let i = 1; i <= COMPOSITE_FIXTURE.length; i += 1) {
    const prefix = COMPOSITE_FIXTURE.slice(0, i);
    const isFinal = i === COMPOSITE_FIXTURE.length;

    assert.deepEqual(freezer.update(prefix, isFinal), oracle.update(prefix, isFinal), `cut=${i}`);
  }
});

test("随机分块步长、中途回退改写前缀与尾部编辑均与原版严格一致", () => {
  let seed = 0x9e3779b9;
  const nextRand = (max: number) => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;

    return (seed >>> 0) % max;
  };

  for (let round = 0; round < 20; round += 1) {
    const freezer = new IncrementalBlockFreezer();
    const oracle = new ReferenceBlockFreezer();
    let pos = 0;

    while (pos < COMPOSITE_FIXTURE.length) {
      const step = 1 + nextRand(37);
      const nextPos = Math.min(COMPOSITE_FIXTURE.length, pos + step);
      const slice = COMPOSITE_FIXTURE.slice(0, nextPos);

      assert.deepEqual(freezer.update(slice, false), oracle.update(slice, false));
      pos = nextPos;

      if (nextRand(7) === 0 && pos > 20) {
        const rewindTo = nextRand(pos);
        const branch = COMPOSITE_FIXTURE.slice(0, rewindTo) + "\n改写分支 {=budget_ms}\n```js\nlet k = 1;\n";

        assert.deepEqual(freezer.update(branch, false), oracle.update(branch, false));

        const resumed = COMPOSITE_FIXTURE.slice(0, pos);

        assert.deepEqual(freezer.update(resumed, false), oracle.update(resumed, false));
      }
    }

    assert.deepEqual(freezer.update(COMPOSITE_FIXTURE, true), oracle.update(COMPOSITE_FIXTURE, true));
    const afterFinalExtend = COMPOSITE_FIXTURE + "\n\n追加尾段 {=extra}";

    assert.deepEqual(freezer.update(afterFinalExtend, false), oracle.update(afterFinalExtend, false));

    const sameLenNonPrefix = "X".repeat(afterFinalExtend.length);

    assert.deepEqual(freezer.update(sameLenNonPrefix, false), oracle.update(sameLenNonPrefix, false));
  }
});

test("400 行开放代码块 + 80 行开放长表格 + 大型卡片流式 800 帧与原版等价且保持线性耗时", () => {
  const code400 = "```ts\n" + Array.from({ length: 400 }, (_, i) =>
    `export const line${i} = (v: number) => (v + ${i}) ^ 0x5a;`,
  ).join("\n") + "\n```";
  const table80 = "| 序号 | 模块 | 吞吐 | 状态 |\n| --- | --- | --- | --- |\n" + Array.from({ length: 80 }, (_, i) =>
    `| ${i + 1} | stage-${i % 6} | ${(i + 1) * 40} MB/s | ok |`,
  ).join("\n");
  const bigCard = "<card title=\"压测\">\n" + Array.from({ length: 20 }, (_, i) =>
    `<stat label=\"指标${i}\" value=\"${i * 10}\" />`,
  ).join("\n") + "\n</card>";
  const doc = ["前言段落 {=s1}。", bigCard, code400, table80, "尾声段落。"].join("\n\n");

  const freezer = new IncrementalBlockFreezer();
  const oracle = new ReferenceBlockFreezer();
  const frames = 800;
  const cuts = Array.from({ length: frames }, (_, idx) => Math.max(1, Math.round(((idx + 1) / frames) * doc.length)));

  const started = performance.now();
  const actualResults: BlockSplitResult[] = [];

  for (let f = 0; f < frames; f += 1) {
    const isFinal = f === frames - 1;

    actualResults.push(freezer.update(doc.slice(0, cuts[f]!), isFinal));
  }
  const elapsedMs = performance.now() - started;

  for (let f = 0; f < frames; f += 1) {
    const isFinal = f === frames - 1;
    const expected = oracle.update(doc.slice(0, cuts[f]!), isFinal);

    if (f % 40 === 0 || isFinal) assert.deepEqual(actualResults[f], expected, `frame=${f + 1}`);
  }

  assert.ok(elapsedMs < 200, `800 frames took ${elapsedMs.toFixed(2)}ms`);
});

test("4 空格或 Tab 缩进代码块内的字面反引号保持为 markdown，前导空行后的 0-3 空格围栏仍识别为 code", () => {
  const indentedSpaces = "    ```markdown\n    sample text\n    ```";
  const indentedTab = "\t~~~yaml\n\ta: 1\n\t~~~";
  const validIndentedFence = "\n\n   ```ts\n   const x = 1;\n   ```";

  assert.equal(new IncrementalBlockFreezer().update(indentedSpaces, true).blocks[0]?.kind, "markdown");
  assert.equal(new IncrementalBlockFreezer().update(indentedTab, true).blocks[0]?.kind, "markdown");
  assert.equal(new IncrementalBlockFreezer().update(validIndentedFence, true).blocks[0]?.kind, "code");
});
