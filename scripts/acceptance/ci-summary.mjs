import { appendFileSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const dir = "out/acceptance/real-path";
const latest = existsSync(dir) ? readdirSync(dir).filter((file) => /^summary-.*\.json$/.test(file)).sort().at(-1) : undefined;
const write = (file, text) => { if (file) appendFileSync(file, `${text}\n`); };

if (!latest) {
  write(process.env.GITHUB_STEP_SUMMARY, "浏览器测试没有跑起来，没有结果。");
  write(process.env.GITHUB_OUTPUT, "failed=没有跑起来");
  process.exit(0);
}

const { results, wallSeconds } = JSON.parse(readFileSync(join(dir, latest), "utf8"));
const ran = results.filter((row) => row.status !== "not-run");
const failed = ran.filter((row) => row.status !== "pass").map((row) => row.name);

write(process.env.GITHUB_STEP_SUMMARY, `浏览器测试：${ran.length} 条里通过 ${ran.length - failed.length} 条，用时 ${Math.round(wallSeconds / 60)} 分钟。${failed.length ? `\n\n没过：\n${failed.map((name) => `- \`${name}\``).join("\n")}` : ""}`);
write(process.env.GITHUB_OUTPUT, `failed=${failed.join("、")}`);
