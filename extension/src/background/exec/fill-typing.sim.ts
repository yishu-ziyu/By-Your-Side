import assert from "node:assert/strict";
import { test } from "node:test";

type Script = { func: (...args: unknown[]) => unknown; args: unknown[] };
let answer: (name: string, args: unknown[]) => unknown = () => null;
const typed: string[] = [];

(globalThis as unknown as { chrome: unknown }).chrome = {
  runtime: { id: "ext-test-id", getURL: (path: string) => path, onConnect: { addListener() {} }, onMessage: { addListener() {} } },
  debugger: { attach: async () => {}, detach: async () => {}, getTargets: async () => [], sendCommand: async (_: unknown, method: string, params: { text?: string; key?: string }) => { if (method.startsWith("Input.")) typed.push(params.text ?? params.key ?? ""); return {}; }, onEvent: { addListener() {} }, onDetach: { addListener() {} } },
  tabs: { get: async () => ({ id: 1 }), onRemoved: { addListener() {} }, onUpdated: { addListener() {} } },
  scripting: {
    executeScript: async ({ func, args }: Script) => {
      // WHY: Chrome 真实行为：args 里有 undefined 就整次拒绝，脚本不会执行。
      if (args.includes(undefined)) throw new TypeError("Error at property 'args': Value is unserializable.");
      return [{ result: answer(func.name, args) }];
    },
  },
};

const { readDom } = await import("./page-call.js");
const { replaceInField, typeIntoField, TypingInterrupted } = await import("./fill-typing.js");
const run = ((fn: (...args: unknown[]) => unknown, args: unknown[]) => readDom(1, fn, ["#editor", ...args])) as unknown as Parameters<typeof typeIntoField>[1];
const TEXT = "第一段\n\n第二段\n第二行";

function editorAnswers(afterRepair: string | null) {
  let repaired = false;
  answer = name => {
    if (name === "prepareInPage") return { beforeLen: 0, beforeHash: 1, sameRequest: false, editor: true };
    if (name === "editorStillSelected") return true;
    if (name === "repairParagraphsInPage") { repaired = true; return "inserted"; }
    return name === "gradeInPage" ? repaired ? afterRepair : "equivalent" : null;
  };
}

test("段落修正后正文完整：正常返回，不误报中断", async () => {
  editorAnswers("exact");
  assert.deepEqual(await typeIntoField(1, run, TEXT), { grade: "exact" });
});

test("段落修正后内容重复或被清回原样：仍然拦下", async () => {
  for (const broken of ["appended", "unchanged"]) {
    editorAnswers(broken);
    await assert.rejects(typeIntoField(1, run, TEXT), (error: unknown) => error instanceof TypingInterrupted && /未保持完整/.test(error.message));
  }
});

test("段落修正后读不到输入框：拦下，并说是读不到，不说成正文丢了", async () => {
  editorAnswers(null);
  await assert.rejects(typeIntoField(1, run, TEXT), (error: unknown) => error instanceof TypingInterrupted && /读不到/.test(error.message));
});

class Field {
  chosen = "";
  range = { from: "", to: "" };
  readOnly = false;
  parentElement = null;
  tagName = "INPUT";
  label = "";
  activeElement: unknown = this;
  between = "";
  constructor(readonly value: string, readonly isContentEditable = false, private readonly pieces: string[] = [], readonly type = "") {}
  focus() {}
  matches() { return false; }
  getAttribute(name: string) { return name === "aria-label" ? this.label : null; }
  hasAttribute() { return false; }
  setAttribute() {}
  getRootNode() { return this; }
  setSelectionRange(from: number, to: number) { if (this.type === "email") throw new Error("InvalidStateError"); this.chosen = this.value.slice(from, to); }
  get ownerDocument() {
    const nodes = this.pieces.map(data => ({ data, length: data.length })), at = this.range;
    let next = -1;

    return {
      createTreeWalker: () => ({ nextNode: () => ++next < nodes.length, get currentNode() { return nodes[next]; } }),
      createRange: () => ({ setStart: (node: { data: string }, offset: number) => { at.from = node.data.slice(offset); }, setEnd: (node: { data: string }, offset: number) => { at.to = node.data.slice(0, offset); }, cloneContents: () => ({ querySelector: () => this.between === "picture" ? {} : null }) }),
      getSelection: () => ({ removeAllRanges() {}, addRange: () => { this.chosen = `${at.from}…${at.to}`; }, toString: () => this.between === "line" ? "一\n楼" : "一楼" }),
    };
  }
}

async function change(field: Field, part: string, value: string) {
  Object.assign(globalThis, { Element: Field, HTMLInputElement: Field, HTMLTextAreaElement: Field, NodeFilter: { SHOW_TEXT: 4 } });

  if (field.isContentEditable) Object.assign(globalThis, { HTMLInputElement: class {}, HTMLTextAreaElement: class {} });
  typed.length = 0;
  // WHY: built from source text, the way it reaches the page, so a use of anything outside the function throws here.
  const inPage = ((fn: unknown, args: unknown[]) => Promise.resolve(new Function("__name", `return (${fn})`)((f: unknown) => f).call(field, null, ...JSON.parse(JSON.stringify(args)) as unknown[]))) as Parameters<typeof replaceInField>[1];

  return { refused: await replaceInField(1, inPage, part, value), chosen: field.chosen, typed: [...typed] };
}

test("only the named words are selected and typed over, also across formatting", async () => {
  assert.deepEqual(await change(new Field("第一行\n有错字\n第三行"), "有错字", "已改好"), { refused: null, chosen: "有错字", typed: ["已改好"] });
  assert.deepEqual(await change(new Field("", true, ["地点在", "一楼大", "厅，请准时"]), "一楼大厅", "三楼"), { refused: null, chosen: "一楼大…厅", typed: ["三楼"] });
  assert.deepEqual(await change(new Field("甲\xa0乙"), "甲 乙", ""), { refused: null, chosen: "甲\xa0乙", typed: ["Delete", "Delete"] });
});

test("words that are missing, repeated or cannot be selected change nothing, and it says why", async () => {
  for (const [field, part, value, why] of [
    [new Field("一楼"), "二楼", "三楼", /没有这段字/], [new Field("一楼和一楼"), "一楼", "三楼", /不止一处/], [new Field("a@b.com", false, [], "email"), "b.com", "c.com", /完整内容重填/], [new Field("", true, ["一楼"]), "一楼", "三楼\n四楼", /不能换行/],
    [Object.assign(new Field("", true, ["一", "楼"]), { between: "picture" }), "一楼", "三楼", /隔着图片/], [Object.assign(new Field("", true, ["一", "楼"]), { between: "line" }), "一楼", "三楼", /隔着图片、换行/],
    [Object.assign(new Field("一楼"), { activeElement: null }), "一楼", "三楼", /光标没能停/], [Object.assign(new Field("", true, ["一楼"]), { activeElement: null }), "一楼", "三楼", /光标没能停/],
  ] as const) {
    const { refused, typed: keys } = await change(field, part, value);
    assert.match(refused ?? "", why);
    assert.deepEqual(keys, []);
  }
});

test("a password or code field never tells whether some words are in it", async () => {
  for (const field of [new Field("482913", false, [], "password"), Object.assign(new Field("482913"), { label: "短信验证码" })]) {
    const right = await change(field, "48", "48");
    assert.match(right.refused ?? "", /密码或验证码/);
    assert.deepEqual(right, await change(field, "77", "77"));
  }
});
