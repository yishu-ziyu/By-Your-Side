import { execFileSync } from "node:child_process";
import { readFile, writeFile, readdir } from "node:fs/promises";
import { join } from "node:path";

export function comparison(args: string[]) {
  const option = (name: string) => args.find(a => a.startsWith("--" + name + "="))?.slice(name.length + 3);
  const mode = option("mode") ?? "default";
  if (mode !== "default" && mode !== "same-model") throw new Error("--mode 应为 default 或 same-model");
  const same = mode === "same-model";
  const model = option("model") ?? (same ? "openai-codex/gpt-6.1-sol" : "kimi-coding/k3.2-flash");
  const think = option("think") ?? (same ? "高" : undefined);
  if (same && (!/^openai-codex\/[a-zA-Z0-9.-]+$/.test(model) || think !== "高")) {
    throw new Error("同模型对比请选 --model=openai-codex/型号，双方推理档位均使用高。");
  }
  return {
    mode, model, think, egoModel: same ? model.slice("openai-codex/".length) : "gpt-6.1-sol",
    note: same ? "同模型对比，双方都使用高推理档位。" : "默认配置体验对比。模型和配置可能不同，结果差异不能归因于工具本身。",
  };
}

type Config = ReturnType<typeof comparison>;
type ExtensionModel = { id: string; efforts: string[]; discoveryOnly?: boolean };
type CliModel = { slug: string; visibility: string; supported_reasoning_levels: { effort: string }[] };

export function verifyCatalogs(plan: Config, extension: ExtensionModel[], cli: CliModel[]) {
  if (plan.model !== "openai-codex/" + plan.egoModel ||
      !extension.some(m => m.id === plan.egoModel && !m.discoveryOnly && m.efforts.includes("high")) ||
      !cli.some(m => m.slug === plan.egoModel && m.visibility === "list" && m.supported_reasoning_levels.some(level => level.effort === "high"))) {
    throw new Error("扩展与 Codex CLI 未同时提供指定型号及高推理档位，本轮没有执行。");
  }
}

export async function checkModels(root: string, plan: Config) {
  if (plan.mode !== "same-model") return;
  const { loadModelPlan, modelStorageItems } = await import(join(root, "scripts/acceptance/real-path/inproc-config.mts"));
  const { fetchCodexCatalog } = await import(join(root, "extension/src/inproc/codex-catalog.ts"));
  const model = await loadModelPlan(plan.model);
  if (model.credential?.type !== "oauth") throw new Error("同模型对比需要扩展通过 ChatGPT 登录。");
  const cliOptions = { encoding: "utf8" as const, timeout: 30_000, stdio: "pipe" as const, maxBuffer: 16 * 1024 * 1024 };
  let cli;
  try {
    execFileSync("codex", ["login","status"], cliOptions);
    cli = JSON.parse(execFileSync("codex", ["debug","models","-c",'model_provider="openai"'], cliOptions));
  } catch { throw new Error("无法核对 Codex CLI 登录状态或可用模型目录，未启动评测。"); }
  const catalog = await fetchCodexCatalog(model.credential, AbortSignal.timeout(30_000));
  verifyCatalogs(plan, catalog.models, cli.models);
  const items = modelStorageItems(model);
  return { ...items, inproc_fast_model_config: items.inproc_model_config, inproc_codex_catalog: catalog };
}

export async function recordPlan(out: string, plan: Config, tasks: string[], repeat: number) {
  const file = join(out, "comparison.json");
  const data = JSON.stringify({ ...plan, tasks, repeat, revision: 2 }, null, 2);
  const existing = await readdir(out);
  if (!existing.includes("comparison.json") && existing.some(f => /^(status|result)-(ego|ext)\.json$/.test(f))) {
    throw new Error("此目录已有旧版结果，无法确认评测条件，请使用新目录。");
  }
  try { await writeFile(file, data, { flag: "wx" }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (await readFile(file, "utf8") !== data) throw new Error("两端的评测模式、模型或任务范围不同，请使用新目录。");
  }
}
