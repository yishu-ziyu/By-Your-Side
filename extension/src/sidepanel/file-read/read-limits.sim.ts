import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { before, mock, test } from "node:test";
import { pathToFileURL } from "node:url";
import { deflateRawSync } from "node:zlib";
import { FILE_TEXT_MAX, type FileAttachment } from "../../../../shared/protocol.js";

type Reader = typeof import("./index.js");
let readAttachmentFile: Reader["readAttachmentFile"];
let parsedChars = 0;
let deliver: (message: { data?: { pageIndex?: number }; chunk?: { items?: unknown[] } }) => boolean = () => true;

class FakeElement {
  children: FakeElement[] = [];
  attributes: Array<{ localName: string; value: string; namespaceURI: string | null }> = [];
  text: Array<string | FakeElement> = [];
  constructor(readonly localName: string) {}
  get textContent(): string { return this.text.map(part => typeof part === "string" ? part : part.textContent).join(""); }

  getElementsByTagNameNS(_: string, name: string): FakeElement[] {
    const found: FakeElement[] = [];

    for (const child of this.children) {
      if (child.localName === name) found.push(child);
      for (const inner of child.getElementsByTagNameNS("*", name)) found.push(inner);
    }

    return found;
  }

  getElementsByTagName(name: string): FakeElement[] { return this.getElementsByTagNameNS("*", name); }
  get documentElement(): FakeElement { return this.children[0]!; }
}

const local = (name: string) => name.slice(name.indexOf(":") + 1);
const plain = (text: string) => text.replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code))).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

class FakeParser {
  parseFromString(xml: string): FakeElement {
    parsedChars += xml.length;
    const doc = new FakeElement("#document");
    const open = [doc];

    for (const [, close, name, attributes, self, text] of xml.matchAll(/<(\/?)([\w:]+)((?:\s+[\w:]+="[^"]*")*)\s*(\/?)>|([^<]+)/g)) {
      const parent = open.at(-1)!;

      if (text !== undefined) { parent.text.push(plain(text)); continue; }

      if (close) {
        if (open.length < 2 || parent.localName !== local(name!)) return broken();
        open.pop();
        continue;
      }

      const el = new FakeElement(local(name!));
      for (const [, key, value] of attributes!.matchAll(/([\w:]+)="([^"]*)"/g)) el.attributes.push({ localName: local(key!), value: plain(value!), namespaceURI: key!.startsWith("r:") ? "http://schemas.openxmlformats.org/officeDocument/2006/relationships" : null });
      parent.children.push(el);
      parent.text.push(el);
      if (!self) open.push(el);
    }

    return open.length === 1 && doc.children.length === 1 ? doc : broken();
  }
}

function broken(): FakeElement {
  const doc = new FakeElement("#document");
  doc.children.push(new FakeElement("parsererror"));

  return doc;
}

before(async () => {
  const pdfjs = dirname(createRequire(join(process.cwd(), "package.json")).resolve("pdfjs-dist/package.json"));
  Object.assign(globalThis, {
    DOMParser: FakeParser,
    chrome: { runtime: { getURL: (path: string) => path === "pdf.worker.mjs" ? pathToFileURL(join(pdfjs, "build", path)).href : join(pdfjs, path.replace("pdfjs/", "")) } },
  });
  // WHY: outside a browser pdf.js runs its worker in this process; there a cancelled page may leave a rejected promise behind that a browser keeps inside the worker.
  const promises = Promise as unknown as { withResolvers(): { promise: Promise<unknown> } };
  const resolvers = promises.withResolvers;
  promises.withResolvers = function () { const made = resolvers.call(this); made.promise.catch(() => {}); return made; };
  const clone = structuredClone;
  // WHY: outside a browser pdf.js passes every page message through structuredClone, so this sees what each page hands the panel.
  globalThis.structuredClone = ((value: Parameters<typeof deliver>[0], options?: StructuredSerializeOptions) => clone(deliver(value) ? value : {}, options)) as typeof structuredClone;
  // WHY: importing the older-runtime build fills in the newer built-ins the shipped pdf.js expects and Node lacks.
  await import(pathToFileURL(join(pdfjs, "legacy/build/pdf.mjs")).href);
  ({ readAttachmentFile } = await import("./index.js"));
});

function office(name: string, parts: Record<string, string>): File {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let at = 0;

  for (const [path, text] of Object.entries(parts)) {
    const raw = Buffer.from(text);
    const data = deflateRawSync(raw, { level: 1 });
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(path.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(path.length, 28);
    entry.writeUInt32LE(at, 42);
    local.push(head, Buffer.from(path), data);
    central.push(entry, Buffer.from(path));
    at += 30 + path.length + data.length;
  }

  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(parts).length, 10);
  end.writeUInt32LE(at, 16);

  return new File([Buffer.concat([...local, ...central, end])], name);
}

const word = (body: string) => office("a.docx", { "word/document.xml": `<?xml version="1.0"?><w:document><w:body>${body}</w:body></w:document>` });
const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;

const excel = (sheets: string[], strings: string[] = []) => office("a.xlsx", {
  "xl/workbook.xml": `<workbook><sheets>${sheets.map((_, i) => `<sheet name="S${i + 1}" r:id="r${i + 1}"/>`).join("")}</sheets></workbook>`,
  "xl/_rels/workbook.xml.rels": `<Relationships>${sheets.map((_, i) => `<Relationship Id="r${i + 1}" Target="s${i + 1}.xml"/>`).join("")}</Relationships>`,
  "xl/sharedStrings.xml": `<sst>${strings.map(text => `<si><t>${text}</t></si>`).join("")}</sst>`,
  ...Object.fromEntries(sheets.map((rows, i) => [`xl/s${i + 1}.xml`, `<worksheet><cols><col min="1"/></cols><sheetData>${rows}</sheetData><pageMargins left="1"/></worksheet>`])),
});

function pdf(pages: string[]): File {
  const bodies = ["<</Type/Catalog/Pages 2 0 R>>", `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}]>>`, "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"];

  for (const [i, content] of pages.entries()) {
    const data = deflateRawSync(content, { level: 1 }).toString("latin1");
    const stream = `\x78\x01${data}\0\0\0\0`;
    bodies.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Resources<</Font<</F 3 0 R>>>>/Contents ${5 + i * 2} 0 R>>`, `<</Filter/FlateDecode/Length ${stream.length}>>stream\n${stream}\nendstream`);
  }

  let out = "%PDF-1.4\n";
  const offsets = bodies.map((body, i) => { const at = out.length; out += `${i + 1} 0 obj\n${body}\nendobj\n`; return at; });
  out += `xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n${offsets.map(at => `${String(at).padStart(10, "0")} 00000 n \n`).join("")}trailer<</Size ${bodies.length + 1}/Root 1 0 R>>\nstartxref\n${out.length}\n%%EOF`;

  return new File([Buffer.from(out, "latin1")], "a.pdf");
}

const pdfLines = (count: number, text: string) => `BT /F 5 Tf ${Array.from({ length: count }, (_, i) => `1 0 0 1 0 ${780 - i % 120 * 6} Tm (${i} ${text}) Tj`).join(" ")} ET`;

function assertPartial(read: FileAttachment): void {
  assert.equal(read.truncated, true);
  assert.match(read.note ?? "", /只(读|留)了前/);
}

test("Word 正文写满后不再解析后面的内容", async () => {
  parsedChars = 0;
  const read = await readAttachmentFile(word(paragraph("一二三四五六七八九十").repeat(150_000)), "a");
  assertPartial(read);
  assert.equal(read.text.length, FILE_TEXT_MAX);
  assert.ok(parsedChars < 4_000_000, `解析了 ${parsedChars} 个字符`);
});

test("单个部分超过大小上限时留下已读到的开头", async () => {
  const read = await readAttachmentFile(word(paragraph("开头") + `<w:p><w:r><w:instrText>${"x".repeat(210 * 1024 * 1024)}</w:instrText></w:r></w:p>`), "a");
  assertPartial(read);
  assert.match(read.text, /^开头/);
});

test("表格重复引用同一段长文字时只取写得下的部分", async () => {
  const row = `<row>${'<c t="s"><v>0</v></c>'.repeat(60)}</row>`;
  const read = await readAttachmentFile(excel([row.repeat(1_200)], ["长".repeat(10_000)]), "a");
  assertPartial(read);
  assert.equal(read.text.length, FILE_TEXT_MAX);
  assert.match(read.text, /^\[Sheet: S1\] 1200 rows × 60 columns/);
});

test("Word 表格按最宽一行补空格时只补写得下的部分", async () => {
  const cell = "<w:tc><w:p/></w:tc>";
  const read = await readAttachmentFile(word(paragraph("开头") + `<w:tbl><w:tr>${cell.repeat(16_000)}</w:tr>${`<w:tr>${cell}</w:tr>`.repeat(16_000)}</w:tbl>`), "a");
  assertPartial(read);
  assert.match(read.text, /^开头/);
});

test("几万行表格仍给出前 5000 行和准确的总行数", async () => {
  const rows = Array.from({ length: 30_000 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}" t="s"><v>${i % 3}</v></c><c r="C${i + 1}"><v>${i}</v></c></row>`).join("");
  const read = await readAttachmentFile(excel([rows, '<row r="7"><c r="A7"><v>9</v></c></row>'], ["甲", "乙\n丙", "丁"]), "a");
  assert.match(read.text, /^\[Sheet: S1\] 30000 rows × 3 columns/);
  assert.match(read.text, /\n2 \| 乙 丙 \|  \| 1\n/);
  assert.match(read.text, /\n5000 \| 乙 丙 \|  \| 4999\n\n\[Sheet: S2\] 1 rows × 1 columns/);
  assert.deepEqual(read.parts, { kind: "sheet", count: 2 });
  assert.equal(read.truncated, undefined);
  assert.equal(read.note, "「S1」只读了前 5000 行（共 30000 行）。");
});

test("PDF 写满后，后面的页只看有没有文字", async t => {
  let items = 0;
  deliver = message => { items += message.chunk?.items?.length ?? 0; return true; };
  t.after(() => { deliver = () => true; });
  const read = await readAttachmentFile(pdf(Array(20).fill(pdfLines(1_500, "abcdefghij".repeat(4)))), "a");
  assertPartial(read);
  assert.equal(read.text.length, FILE_TEXT_MAX);
  assert.deepEqual(read.parts, { kind: "page", count: 20 });
  assert.ok(items < 20_000, `接收了 ${items} 段文字`);
});

test("PDF 有一页一直读不完时留下前面的页", async t => {
  let held = () => {};
  const stuck = new Promise<void>(done => { held = done; });
  deliver = message => { if (message.data?.pageIndex !== 2) return true; held(); return false; };
  t.after(() => { deliver = () => true; mock.timers.reset(); });
  mock.timers.enable({ apis: ["setTimeout"] });
  const reading = readAttachmentFile(pdf(["one", "two", "three", "four"].map(word => pdfLines(3, `page ${word} has readable text`))), "a");
  await stuck;
  mock.timers.tick(10 * 60_000);
  const read = await Promise.race([reading, new Promise<null>(done => setImmediate(() => setImmediate(() => setImmediate(done, null))))]);
  assert.ok(read, "一直没有结果");
  assertPartial(read);
  assert.match(read.text, /page one[\s\S]*page two/);
  assert.doesNotMatch(read.text, /page three|page four/);
  assert.deepEqual(read.parts, { kind: "page", count: 4 });
});

test("单元格里先有大量空行时，后面的正文照样读得到；真写不下才说只读了一部分", async () => {
  const cell = (inner: string) => word(paragraph("开头") + `<w:tbl><w:tr><w:tc><w:p><w:r><w:t>前</w:t>${inner}</w:r></w:p></w:tc></w:tr></w:tbl>`);
  const spaced = await readAttachmentFile(cell(`${"<w:br/>".repeat(FILE_TEXT_MAX + 1_000)}<w:t>最后一句</w:t>`), "a");
  assert.match(spaced.text, /前 最后一句/);
  assert.equal(spaced.truncated, undefined);
  assertPartial(await readAttachmentFile(cell(`<w:t>${"长".repeat(FILE_TEXT_MAX + 1_000)}</w:t>`), "a"));
});

test("许多层相套的长单元格，工作量到顶就停，不会一直占住界面", async () => {
  const deep = `${"<w:tbl><w:tr><w:tc>".repeat(100)}${paragraph("|".repeat(300_000))}${"</w:tc></w:tr></w:tbl>".repeat(100)}`;
  const started = performance.now();
  assertPartial(await readAttachmentFile(word(paragraph("开头") + `<w:tbl><w:tr>${`<w:tc>${deep}</w:tc>`.repeat(60)}</w:tr></w:tbl>`), "a"));
  assert.ok(performance.now() - started < 15_000, `用了 ${Math.round(performance.now() - started)} 毫秒`);
});

test("名字极长的标签和层层相套的表格也能很快停下", async () => {
  const long = "w".repeat(1_000_000);
  const started = performance.now();
  const named = await readAttachmentFile(word(paragraph("开头") + `<${long}>${"<w:p/>".repeat(20_100)}</${long}>`), "a").catch((error: Error) => error);
  if (!(named instanceof Error)) assert.match(named.text, /^开头/);
  const cells = `<w:tr>${"<w:tc><w:p/></w:tc>".repeat(20_000)}</w:tr>`;
  const nested = await readAttachmentFile(word(paragraph("开头") + "<w:tbl><w:tr><w:tc>".repeat(100) + `<w:tbl>${cells}</w:tbl>` + "</w:tc></w:tr></w:tbl>".repeat(100)), "a");
  assert.match(nested.text, /^开头/);
  assert.ok(performance.now() - started < 15_000, `用了 ${Math.round(performance.now() - started)} 毫秒`);
});
