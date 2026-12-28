import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

type Usage = { input?: number; output?: number; cacheRead?: number; cacheWrite?: number };

type Line = { time: string; runId: string | null; turn: number; type: string; data?: { text?: string; elapsedMs?: number; toolName?: string; usage?: Usage; status?: string; attempt?: number; toolCallId?: string; isError?: boolean; args?: { kind?: string; outcome?: string } } };

type Row = { id: string; prompt: string; totalMs: number; modelMs: number; firstTokenMs: number[]; firstTextMs: number | null; calls: Array<{ context: number; cached: number }>; continues: number; afterMs: number; toolMs: number; turns: number; tools: Record<string, { n: number; ms: number }>; askedAfterFinding: number };

const AFTER = new Set(["goal_check", "memory_decision", "memory_ask_decision"]);

const ms = (l: Line) => Date.parse(l.time);

const parse = (text: string) => text.split("\n").filter(Boolean).map((l) => JSON.parse(l) as Line);

function breakdown(lines: Line[]): Array<Row & { runId: string; text: string }> {
  const byRun = new Map<string, Line[]>();

  for (const l of lines) if (l.runId) byRun.set(l.runId, [...(byRun.get(l.runId) ?? []), l]);

  const rows: Array<Row & { runId: string; text: string }> = [];

  for (const [runId, run] of byRun) {
    const start = run.find((l) => l.type === "run_start");
    const end = run.findLast((l) => l.type === "agent_end");
    const answered = run.find((l) => l.type === "agent_end");

    if (!start || !end || !answered) continue;
    const firstText = run.find((l) => l.type === "first_text");
    const lastAfter = run.findLast((l) => AFTER.has(l.type) && ms(l) >= ms(answered));
    const text = String(start.data?.text ?? "");
    const row = { runId, text, id: "?", prompt: text.slice(0, 40), totalMs: ms(end) - ms(start), modelMs: 0, firstTokenMs: [] as number[],
      firstTextMs: firstText ? ms(firstText) - ms(start) : null,
      calls: [] as Row["calls"], continues: 0, afterMs: lastAfter ? ms(lastAfter) - ms(answered) : 0, toolMs: 0, turns: 0, tools: {} as Row["tools"], askedAfterFinding: 0 };
    let asked: number | null = null;
    const findings = new Set<string>();
    let running = 0, busySince = 0, delivered = false;

    for (const l of run) {
      if (l.type === "model_request") { asked ??= ms(l); if (delivered) row.askedAfterFinding++; }

      if (l.data?.toolName === "send_user_message" && l.data.toolCallId) {
        if (l.type === "tool_execution_start" && l.data.args?.kind === "finding" && l.data.args.outcome === "complete") findings.add(l.data.toolCallId);
        if (l.type === "tool_execution_end" && findings.delete(l.data.toolCallId) && !l.data.isError) delivered = true;
      }

      if (l.type === "first_response") row.firstTokenMs.push(Number(l.data?.elapsedMs ?? 0));

      if (asked !== null && (l.type === "tool_execution_start" || l.type === "turn_end")) { row.modelMs += ms(l) - asked; asked = null; }

      if (l.type === "turn_start") row.turns++;

      if (l.type === "turn_end" && l.data?.usage) { const u = l.data.usage; row.calls.push({ context: (u.input ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0), cached: u.cacheRead ?? 0 }); }

      if (l.type === "goal_check" && l.data?.status === "continue" && typeof l.data.attempt === "number") row.continues++;

      if (l.type === "tool_execution_start" && running++ === 0) busySince = ms(l);

      if (l.type === "tool_execution_end") {
        const name = String(l.data?.toolName ?? "?");
        const took = Number(l.data?.elapsedMs ?? 0);

        if (running > 0 && --running === 0) row.toolMs += ms(l) - busySince;

        row.tools[name] = { n: (row.tools[name]?.n ?? 0) + 1, ms: (row.tools[name]?.ms ?? 0) + took };
      }
    }

    rows.push(row);
  }

  return rows;
}

if (process.argv.includes("--json")) {
  const paths = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const all: Record<string, ReturnType<typeof breakdown>> = {};

  for (const p of paths) all[p] = breakdown(parse(await readFile(p, "utf8")));

  await new Promise((done) => process.stdout.write(JSON.stringify(all) + "\n", done));
  process.exit(0);
}

const dir = process.argv[2];

if (!dir) throw new Error("用法：time-breakdown.mts <everyday-baseline 产物目录>");

const out = process.argv.find((a) => a.startsWith("--out="))?.slice(6);

function resultRows(text: string) {
  const rows: unknown = JSON.parse(text);
  if (!Array.isArray(rows)) throw new Error("result-ext.json 应为数组");
  return rows.map(row => {
    if (!row || typeof row.id !== "string" || !/^[a-z0-9_-]+$/i.test(row.id) || !["pass", "fail", "error"].includes(row.outcome)
        || (row.replied !== undefined && typeof row.replied !== "boolean")) throw new Error("result-ext.json 含无效结果");
    return { id: row.id, outcome: row.outcome, replied: row.replied === true };
  });
}

async function guardrail(root: string): Promise<{ rows: Array<Row & { pass: boolean }>; missing: string[] }> {
  const subdirs = (await readdir(root, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory() || d.isSymbolicLink()).map((d) => join(root, d.name));
  const rows: Array<Row & { pass: boolean }> = [];
  const missing: string[] = [];

  for (const d of [root, ...subdirs]) {
    const results = await readFile(join(d, "result-ext.json"), "utf8").then(resultRows, error => { if (error.code === "ENOENT") return []; throw error; });

    for (const r of results) {
      const traces = await Promise.all((r.replied ? ["trace.jsonl", "trace-reply.jsonl"] : ["trace.jsonl"]).map(async file =>
        breakdown(parse(await readFile(join(d, "ext", r.id, file), "utf8").catch(() => "")))));
      const runs = traces.flat();
      if (traces.some(trace => !trace.length)) { missing.push(r.id); continue; }
      const add = (f: (x: Row) => number) => runs.reduce((a, x) => a + f(x), 0);
      rows.push({ ...runs[0]!, id: r.id, pass: r.outcome === "pass", totalMs: add((x) => x.totalMs), modelMs: add((x) => x.modelMs), toolMs: add((x) => x.toolMs), turns: add((x) => x.turns),
        afterMs: runs.at(-1)!.afterMs, askedAfterFinding: add((x) => x.askedAfterFinding), firstTokenMs: runs.flatMap((x) => x.firstTokenMs), calls: runs.flatMap((x) => x.calls) });
    }
  }

  return { rows, missing };
}

const vs = process.argv.find((a) => a.startsWith("--vs="))?.slice(5);
const guard = dir.endsWith(".jsonl") ? { rows: [], missing: [] } : await guardrail(dir);

if (guard.rows.length || guard.missing.length || vs) {
  const other = vs ? await guardrail(vs) : { rows: [], missing: [] };

  for (const [name, g] of [[dir, guard], ...(vs ? [[vs, other] as const] : [])] as const) if (!g.rows.length && !g.missing.length) throw new Error(`${name} 里没有 compare-real 的 result-ext.json`);
  const mid = (xs: number[]) => { const v = [...xs].sort((a, b) => a - b); const h = Math.floor(v.length / 2); return !v.length ? 0 : v.length % 2 ? v[h]! : (v[h - 1]! + v[h]!) / 2; };
  const sec = (n: number) => `${(n / 1000).toFixed(1)} s`;
  const share = (rs: Row[], f: (r: Row) => number) => `${Math.round((100 * rs.reduce((a, r) => a + f(r), 0)) / Math.max(1, rs.reduce((a, r) => a + r.totalMs, 0)))}%`;
  const line = (label: string, g: typeof guard) => { const rs = g.rows.filter((r) => r.pass);
    return `| ${label} | ${g.rows.length + g.missing.length} | ${rs.length} | ${g.missing.length} | ${sec(mid(rs.map((r) => r.totalMs)))} | ${mid(rs.map((r) => r.turns))} | ${share(rs, (r) => r.modelMs)} | ${share(rs, (r) => r.toolMs)} | ${sec(mid(rs.flatMap((r) => r.firstTokenMs.slice(0, 1))))} | ${sec(mid(rs.flatMap((r) => r.firstTokenMs.slice(1))))} | ${sec(mid(rs.flatMap((r) => r.firstTextMs === null ? [] : [r.firstTextMs])))} | ${sec(mid(rs.map((r) => r.afterMs)))} | ${g.rows.reduce((a, r) => a + r.askedAfterFinding, 0)} |`; };
  const task = (id: string) => id.replace(/-\d+$/, "");
  const tasks = [...new Set([...guard.rows, ...other.rows].map((r) => task(r.id)).concat([...guard.missing, ...other.missing].map(task)))].sort();
  const cell = (g: typeof guard, t: string) => { const mine = g.rows.filter((r) => task(r.id) === t); const done = mine.filter((r) => r.pass); const lost = g.missing.filter((id) => task(id) === t).length;
    if (!mine.length && !lost) return "—";
    return `${done.length}/${mine.length + lost}${lost ? `（缺记录 ${lost}）` : ""}${done.length ? ` · ${sec(mid(done.map((r) => r.totalMs)))} · ${mid(done.map((r) => r.turns))} 轮` : ""}`; };
  const table = [
    `# 真实网站护栏：时间花在哪${vs ? "（两次对比）" : ""}`,
    "",
    "耗时、轮数、首字都只算做成的那几条（失败多半是网站连不上），取中位数；等模型、动手是占做成那几条总耗时的比例。首字 = 发出请求到模型第一个流事件。缺记录 = 结果里有、诊断记录读不到的条数。",
    "",
    "| 运行 | 条数 | 做成 | 缺记录 | 总耗时中位 | 轮数中位 | 等模型 | 动手 | 第一次请求首字 | 之后每次首字 | 首个正文字 | 回答后 | 交付后又问 |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    line(dir, guard),
    ...(vs ? [line(vs, other)] : []),
    "",
    "每格：做成/条数 · 做成那几条的耗时中位 · 轮数中位。",
    "",
    `| 任务 | ${vs ? `${dir} | ${vs}` : dir} |`,
    `|---|---|${vs ? "---|" : ""}`,
    ...tasks.map((t) => `| ${t} | ${cell(guard, t)} |${vs ? ` ${cell(other, t)} |` : ""}`),
  ].join("\n");

  console.log(table);

  if (out) await writeFile(out, table + "\n");
  process.exit(0);
}

const single = dir.endsWith(".jsonl");

const traceFile = single ? dir : (await readdir(join(dir, "downloads"))).find((n) => n.startsWith("by-your-side-traces-"));

if (!traceFile) throw new Error("产物里没有导出的诊断记录");

const lines = parse(await readFile(single ? dir : join(dir, "downloads", traceFile), "utf8"));

const summary = single
  ? { model: "日常导出", startedAt: lines[0]?.time ?? "", results: [] as Array<{ id: string; prompt: string }> }
  : JSON.parse(await readFile(join(dir, "summary.json"), "utf8")) as { model: string; startedAt: string; results: Array<{ id: string; prompt: string }> };

const rows: Row[] = breakdown(lines).map((r) => {
  const known = summary.results.filter((k) => r.text.includes(k.prompt)).sort((x, y) => y.prompt.length - x.prompt.length)[0];

  return { ...r, id: known?.id ?? (single ? r.runId.slice(0, 8) : "?") };
});

if (rows.length === summary.results.length) rows.forEach((r, i) => { r.id = summary.results[i]!.id; });

const s = (n: number) => (n / 1000).toFixed(1);

const k = (n: number) => `${(n / 1000).toFixed(1)}k`;

const peak = (r: Row) => Math.max(0, ...r.calls.map((c) => c.context));

const pct = (part: number, all: number) => `${Math.round((100 * part) / Math.max(all, 1))}%`;

const median = (xs: number[]) => { const v = [...xs].sort((a, b) => a - b);

  return v.length ? v[Math.floor((v.length - 1) / 2)]! : 0; };

const MODEL_INSIDE = new Set(["page_translation"]);

const plain = rows.filter((r) => !Object.keys(r.tools).some((k) => MODEL_INSIDE.has(k)));

const total = (label: string, rs: Row[]) => { const t = (f: (r: Row) => number) => rs.reduce((a, r) => a + f(r), 0);

  return `| **${label}** | ${s(t((r) => r.totalMs))} s | ${t((r) => r.turns)} | ${s(t((r) => r.modelMs))} s（${pct(t((r) => r.modelMs), t((r) => r.totalMs))}） | ${s(t((r) => r.toolMs))} s（${pct(t((r) => r.toolMs), t((r) => r.totalMs))}） | ${s(t((r) => r.totalMs - r.modelMs - r.toolMs))} s | 中位 ${s(median(rs.flatMap((r) => r.firstTokenMs)))} | 中位 ${s(median(rs.flatMap((r) => r.firstTextMs === null ? [] : [r.firstTextMs])))} s | | ${rs.some((r) => r.calls.length) ? `最大 ${k(Math.max(...rs.map(peak)))}` : "—"} | ${t((r) => r.continues)} | 中位 ${s(median(rs.map((r) => r.afterMs)))} s | |`; };

const table = [
  `# 时间花在哪（${summary.model}，${summary.startedAt.slice(0, 16)}）`,
  "",
  `来源：\`${dir}\`。等模型 = 每轮从发出请求到模型回完；动手 = 有工具在跑的墙钟时间（并行不重复算）；其他 = 总耗时减去前两项。「用到的工具」是各工具耗时相加，并行时会大于「动手」。`,
  "",
  "| 任务 | 总耗时 | 轮数 | 等模型 | 动手 | 其他 | 首字（每轮） | 首个正文字 | 每次调用（上下文/命中） | 最大上下文 | 继续 | 回答后 | 用到的工具 |",
  "|---|---:|---:|---:|---:|---:|---|---:|---|---:|---:|---:|---|",
  ...rows.map((r) => `| ${r.id} | ${s(r.totalMs)} s | ${r.turns} | ${s(r.modelMs)} s（${pct(r.modelMs, r.totalMs)}） | ${s(r.toolMs)} s（${pct(r.toolMs, r.totalMs)}） | ${s(r.totalMs - r.modelMs - r.toolMs)} s | ${r.firstTokenMs.map(s).join(" / ")} | ${r.firstTextMs === null ? "—" : `${s(r.firstTextMs)} s`} | ${r.calls.length ? r.calls.map((c) => `${k(c.context)}/${k(c.cached)}`).join(" · ") : "—"} | ${r.calls.length ? k(peak(r)) : "—"} | ${r.continues} | ${s(r.afterMs)} s | ${Object.entries(r.tools).map(([k, v]) => `${k}×${v.n} ${s(v.ms)} s`).join("，")} |`),
  total("合计", rows),
  total("不含整页翻译", plain),
  "",
  "整页翻译的工具在里面分批调模型，它的「动手」其实也是等模型。",
].join("\n");

console.log(table);

if (out) await writeFile(out, table + "\n");
