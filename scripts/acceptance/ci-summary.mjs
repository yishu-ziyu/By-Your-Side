import { appendFileSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ciCases } from "./ci-cases.mjs";

const part = process.argv[2];
const expected = ciCases(part);
const dir = "out/acceptance/real-path";
const summaries = existsSync(dir) ? readdirSync(dir).filter(file => /^summary-.*\.json$/.test(file)) : [];
const write = (file, text) => { if (file) appendFileSync(file, `${text}\n`); };

const summary = summaries.length === 1 ? JSON.parse(readFileSync(join(dir, summaries[0]), "utf8")) : null;
const results = summary?.results ?? [];
const failed = expected.filter(name => !results.some(row => row.name === name && row.status === "pass"));
const invalid = summary?.part !== part || summary?.runKind !== "ci-part" || !expected.length || results.length !== expected.length;
if (invalid) failed.unshift(`第 ${part} 组结果不完整`);

write(process.env.GITHUB_STEP_SUMMARY, `浏览器第 ${part} 组共 ${expected.length} 条，用时 ${summary?.wallSeconds ?? 0} 秒。${failed.length ? `\n\n没过：\n${failed.map(name => `- \`${name}\``).join("\n")}` : "全部通过。"}`);
write(process.env.GITHUB_OUTPUT, `failed=${failed.join("、")}`);
if (failed.length) process.exitCode = 1;
