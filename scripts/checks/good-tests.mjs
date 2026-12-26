import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CASES } from "../acceptance/promises.mjs";

// WHY: 按实际运行的文件和用例名核对，含动态生成的用例。replayed 有修复前后对照，documented 有历史记录，值是修复提交。
const { replayed, documented, browser } = JSON.parse(readFileSync(new URL("./good-tests.json", import.meta.url), "utf8"));

export default async function* goodTests(events) {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const names = [...Object.entries(replayed), ...Object.entries(documented)].flatMap(([file, tests]) =>
    Object.keys(tests).map(name => `${file} — ${name}`));
  const missing = new Set(names);
  for await (const { type, data } of events) {
    if (type !== "test:pass" || data.skip || data.todo || data.details.type !== "test" || !data.file) continue;
    const file = path.relative(root, data.file).split(path.sep).join("/");
    missing.delete(`${file} — ${data.name}`);
  }
  for (const name of Object.keys(browser)) if (!CASES.includes(name)) missing.add(name);
  if (missing.size) throw new Error(`以下回归测试缺失、跳过或没通过，请核对 good-tests.json：\n${[...missing].join("\n")}`);
  yield `# good tests: ${names.length} 条逻辑回归通过，${Object.keys(browser).length} 条浏览器回归在验收清单中。\n`;
}
