import { execFileSync } from "node:child_process";
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { homedir } from "node:os";
import { readFile, writeFile, readdir, realpath, stat } from "node:fs/promises";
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
  const data = JSON.stringify({ ...plan, tasks, repeat, revision: plan.mode === "same-model" ? 3 : 2 }, null, 2);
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

type TraceRow = { type?: string; runId?: string; sessionId?: string; turn?: number; droppedEvents?: number; data?: { model?: string; effort?: string; job?: string; outcome?: string } };
export class UnverifiedComparison extends Error {}

// WHY: 思考强度来自请求发出时的记录，实际型号来自模型调用结束时的记录。自动升档或换用备用模型都不能算作同档对比。
export function extensionEvidence(plan: Config, lines: TraceRow[]) {
  const observed = [...new Set(lines.flatMap(l => l.type === "run_start" && l.data?.model ? [l.data.model] : []))];
  const requests = lines.filter(l => l.type === "model_request");
  const calls = lines.filter(l => l.type === "model_call" && (l.data?.job === "main" || l.data?.job === "main_hedge"));
  const evidence = {observed, requests: requests.length, efforts: [...new Set(requests.map(l=>l.data?.effort))], models: [...new Set(calls.map(l=>l.data?.model))]};
  if (plan.mode !== "same-model") return evidence;
  const fail = () => { throw new UnverifiedComparison("扩展主请求型号或推理档位不匹配，或缺少本轮完整调用证据，未计分"); };
  if (!requests.length || observed.length !== 1 || observed[0] !== plan.model ||
      lines.some(l=>!l.type || l.droppedEvents || l.type === "trace_limit" || l.type === "model_fallback")) fail();
  const key = (l: TraceRow) => JSON.stringify([l.sessionId,l.runId,l.turn]);
  const counts = new Map<string,number>();
  for (const request of requests) {
    if (!request.runId || !Number.isInteger(request.turn) || request.data?.effort !== "high" ||
      (request.data?.model !== undefined && request.data.model !== plan.model)) fail();
    counts.set(key(request),(counts.get(key(request)) ?? 0)+1);
  }
  for (const call of calls) {
    if (call.data?.model !== plan.model || !counts.has(key(call))) fail();
    if (call.data?.job === "main") counts.set(key(call),counts.get(key(call))!-1);
  }
  if ([...counts.values()].some(count=>count!==0) || !calls.some(l=>l.data?.outcome === "ok")) fail();
  return evidence;
}

// WHY: exec 的 JSON 流只给线程号。限定本轮创建的文件与执行目录，只从运行元数据核对型号和推理档位，不保存对话。
export async function cliEvidence(plan: Config, events: string, dir: string, started: number, home = process.env.CODEX_HOME ?? join(homedir(),".codex")) {
  if (plan.mode !== "same-model") return;
  try {
    const output = events.split("\n").filter(s=>s.trim()).map(line=>JSON.parse(line));
    const threads = output.filter(e=>e.type === "thread.started");
    const id = threads[0]?.thread_id;
    const turns = output.filter(e=>e.type === "turn.completed").length;
    if (threads.length !== 1 || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id) || !turns ||
        output.filter(e=>e.type === "turn.started").length !== turns) throw new Error();
    const dates = new Set<string>();
    for (const at of [new Date(started),new Date()]) {
      dates.add(at.toISOString().slice(0,10));
      dates.add(new Date(at.getTime()-at.getTimezoneOffset()*60_000).toISOString().slice(0,10));
    }
    const files:string[]=[];
    for (const date of dates) {
      const folder = join(home,"sessions",...date.split("-"));
      for (const file of await readdir(folder,{withFileTypes:true}).catch(()=>[])) {
        if (file.isFile() && file.name.startsWith("rollout-") && file.name.endsWith("-"+id+".jsonl")) files.push(join(folder,file.name));
      }
    }
    const file=files[0];
    if (!file || files.length !== 1 || (await stat(file)).mtimeMs < started) throw new Error();
    const cwd=await realpath(dir);
    let own=false, verified=0;
    const input=createReadStream(file);
    try {
      for await (const line of createInterface({input,crlfDelay:Infinity})) {
        if (!line.trim()) continue;
        const { type, payload }=JSON.parse(line);
        if (type === "session_meta") {
          if (payload.id !== id || payload.model_provider !== "openai" || await realpath(payload.cwd) !== cwd) throw new Error();
          own=true;
        }
        if (type === "event_msg" && payload.type === "model_reroute") throw new Error();
        if (type !== "turn_context") continue;
        if (!own || payload.model !== plan.egoModel || payload.effort !== "high" || await realpath(payload.cwd) !== cwd) throw new Error();
        verified++;
      }
    } finally { input.destroy(); }
    if (verified !== turns) throw new Error();
    return {model:plan.egoModel, effort:"high", turns};
  } catch {
    throw new UnverifiedComparison("无法确认本次 Codex 命令实际运行的型号及高推理档位，未计分");
  }
}
