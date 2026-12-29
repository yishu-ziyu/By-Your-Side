import { appendFileSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { join, basename } from "node:path";
import { mkdir, writeFile, copyFile, realpath } from "node:fs/promises";
import { caseEvidence, evidencePaths, readCaseLog } from "../maintenance/pr-evidence.mjs";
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

if (failed.length && process.env.GITHUB_ACTIONS === "true") {
  const repo = await realpath(".");
  const output = join(repo, "out/browser-evidence");
  const parent = join(repo,"out");
  await mkdir(parent,{recursive:true});
  if (await realpath(parent) !== parent) throw Error("验收目录已变化");
  await mkdir(output);
  const rows = expected.map(name => {
    const row = results.find(item => item.name === name);
    return { name, pass:row?.status === "pass", seconds:Number.isFinite(row?.seconds) ? row.seconds : null };
  });
  await writeFile(join(output,"summary.json"), JSON.stringify({part,invalid,results:rows}));
  const since = Date.parse(summary?.startedAt);
  const logs = join(repo,dir, "logs-"+summaries[0]?.slice(8,-5));
  if (!invalid && Number.isFinite(since) && summary.logDir === logs) {
    for (const name of failed) {
      const text = await readCaseLog(join(logs,name+".log"),since);
      const {files,diagnostics} = await caseEvidence(repo,name,evidencePaths(text),since);
      const sub = join(output,name);
      await mkdir(sub);
      for (const [file,data] of diagnostics) await writeFile(join(sub,file),JSON.stringify(data));
      for (const file of files) if (file.endsWith(".png")) await copyFile(file,join(sub,basename(file)));
    }
  }
}
