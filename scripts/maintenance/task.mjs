import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, symlinkSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

const branch = process.argv[2];
const base = process.argv.find(arg => arg.startsWith("--base="))?.slice(7);
if (!branch || branch.startsWith("-")) {
  console.error("用法：npm run task -- <分支名>，例如 npm run task -- fix/slow-reply");
  process.exit(1);
}

const git = (args, cwd) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
const main = dirname(resolve(here, git(["rev-parse", "--git-common-dir"], here)));
const dir = join(dirname(main), `bys-${basename(branch)}`);

if (existsSync(dir)) {
  console.error(`${dir} 已存在。先用 npm run lines 看它是谁的、能不能删。`);
  process.exit(1);
}

const from = join(main, "node_modules");
if (!existsSync(from)) throw new Error("主目录缺少 node_modules，请先在主目录运行 npm ci。");
const dependencies = readdirSync(from);
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
if (!base) git(["fetch", "-q", "origin", "main"], main);
if (base && !/^[a-f0-9]{40}$/.test(base)) throw new Error("--base 必须是完整提交指纹");
git(["worktree", "add", "-q", "-b", branch, dir, base ?? "origin/main"], main);

const to = join(dir, "node_modules");
mkdirSync(to);
for (const name of dependencies) {
  if (name === "@sideagent" || name === "node_modules") continue;
  symlinkSync(join(from, name), join(to, name));
}
mkdirSync(join(to, "@sideagent"));
for (const pkg of ["agent", "extension"]) symlinkSync(`../../${pkg}`, join(to, "@sideagent", pkg));

console.log(`工作树：${dir}\n分支：${branch}（从 ${base ?? "origin/main"} 新建）\n依赖已接好。合并后在主目录运行：git worktree remove ${quote(dir)}\n确认分支已合并后清理本地分支：git branch -d -- ${quote(branch)}`);
