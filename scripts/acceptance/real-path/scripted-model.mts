import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { siteAddress, type JsonRecord } from "./harness.mts";

type ToolCall = { name: string; args: JsonRecord };

export type TextStep = { text: string; delayMs?: number; chunkDelayMs?: number; thenTool?: ToolCall };

export type Step = TextStep | { tool: ToolCall; delayMs?: number } | { tools: ToolCall[]; delayMs?: number } | { status: number; body: string };

export type Rule = { match: string; steps: Step[] };

type ContentPart = { type?: string; text?: string };

type ChatMessage = { role: string; content?: string | ContentPart[] | null };

export type ModelRequest = { atMs: number; rule: string | null; step: number; status: number; firstTextAt?: number; lastTextAt?: number; tools?: boolean; closedAt?: number; finished?: boolean };

export const textOf = (content: ChatMessage["content"]): string => Array.isArray(content) ? content.map((part) => part.text ?? "").join("") : content ?? "";

export const PRODUCT_DATA = ["本次运行的上下文，不是用户消息", "应用状态快照，不是新用户消息"];

function pick(rules: Rule[], messages: ChatMessage[]): { rule: Rule; step: number } | null {
  return pickFrom(rules, messages, (text) => !PRODUCT_DATA.some((head) => text.startsWith(head))) ?? pickFrom(rules, messages, () => true);
}

function pickFrom(rules: Rule[], messages: ChatMessage[], eligible: (text: string) => boolean): { rule: Rule; step: number } | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]!;

    if (message.role !== "user") continue;
    const text = textOf(message.content);

    if (!eligible(text)) continue;
    const rule = rules.find((r) => text.includes(r.match));

    if (!rule) continue;
    const toolResults = messages.slice(i + 1).filter((m) => m.role === "tool").length;

    return { rule, step: Math.min(toolResults, rule.steps.length - 1) };
  }

  return null;
}

const chunk = (delta: JsonRecord, finish: string | null = null) => `data: ${JSON.stringify({
  id: "chatcmpl-scripted", object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: "demo-model",
  choices: [{ index: 0, delta, finish_reason: finish }],
})}\n\n`;

const toolCalls = (step: { tool: ToolCall } | { tools: ToolCall[] }, callId: string) => ("tools" in step ? step.tools : [step.tool])
  .map((tool, index) => ({ index, id: index ? `${callId}_${index}` : callId, type: "function", function: { name: tool.name, arguments: JSON.stringify(tool.args) } }));

// WHY: 关闭模型或浏览器后，未发送的模拟回答不能把已完成的用例再拖住几十秒。
function waitForReply(res: ServerResponse, ms: number): Promise<boolean> {
  if (res.destroyed) return Promise.resolve(false);
  return new Promise(done => {
    const cancelled = () => { clearTimeout(timer); done(false); };
    const timer = setTimeout(() => { res.off("close", cancelled); done(true); }, ms).unref();
    res.once("close", cancelled);
  });
}

async function stream(res: ServerResponse, step: TextStep | { tool: ToolCall } | { tools: ToolCall[] }, callId: string, record?: ModelRequest): Promise<void> {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  res.write(chunk({ role: "assistant", content: "" }));

  if ("text" in step) {
    for (const piece of step.text.match(/[\s\S]{1,12}/g) ?? []) {
      const pause = record?.firstTextAt !== undefined ? step.chunkDelayMs : undefined;

      if (pause && !await waitForReply(res, pause)) return;
      res.write(chunk({ content: piece }));

      if (record) { record.firstTextAt ??= Date.now(); record.lastTextAt = Date.now(); }
    }

    if (step.thenTool) {
      res.write(chunk({ tool_calls: [{ index: 0, id: callId, type: "function", function: { name: step.thenTool.name, arguments: JSON.stringify(step.thenTool.args) } }] }));
      res.write(chunk({}, "tool_calls"));
    } else res.write(chunk({}, "stop"));
  } else {
    res.write(chunk({ tool_calls: toolCalls(step, callId) }));
    res.write(chunk({}, "tool_calls"));
  }

  const usage = { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 };
  res.write(`data: ${JSON.stringify({ id: "chatcmpl-scripted", object: "chat.completion.chunk", created: 0, model: "demo-model", choices: [], usage })}\n\n`);
  res.end("data: [DONE]\n\n");
}

function json(res: ServerResponse, step: TextStep | { tool: ToolCall } | { tools: ToolCall[] }, callId: string): void {
  const message = "text" in step ? { role: "assistant", content: step.text }
    : { role: "assistant", content: null, tool_calls: toolCalls(step, callId).map(({ index: _index, ...call }) => call) };

  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
    id: "chatcmpl-scripted", object: "chat.completion", created: 0, model: "demo-model",
    choices: [{ index: 0, message, finish_reason: "text" in step ? "stop" : "tool_calls" }],
    usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
  }));
}

async function body(req: IncomingMessage): Promise<string> {
  let text = "";

  // WHY: 请求体跨网络分块时，一个中文字可能被切开；不设编码逐块转字符串会变成乱码，规则匹配随请求长度时好时坏。
  req.setEncoding("utf8");

  for await (const part of req) text += part;

  return text;
}

export type TranslateOptions = { delayMs?: number; textFor?: (source: string) => string };

// WHY: 有的用例收尾后自己 process.exit(0)，会盖掉先设好的退出码，所以真正退出时再改一次；要排在运行台账前面，台账才记得到失败。
const failRun = () => { process.exitCode = 1; process.prependOnceListener("exit", () => { process.exitCode = 1; }); };

export async function startScriptedModel(rules: Rule[], translate?: TranslateOptions, inspect?: (payload: { messages?: ChatMessage[]; stream?: boolean; tools?: unknown[] }) => void | Promise<void>) {
  const origin = Date.now();
  const requests: ModelRequest[] = [];
  let calls = 0;
  const unmatched: string[] = [];
  const failures: string[] = [];

  const server = createServer((req, res) => {
    void answer(req, res).catch((error: unknown) => {
      if (!req.complete) return;
      failures.push(error instanceof Error ? error.stack ?? error.message : String(error));
      if (!res.headersSent) res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "scripted model failed" } }));
    });
  });

  async function answer(req: IncomingMessage, res: ServerResponse) {
    const path = (req.url ?? "/").split("?")[0] ?? "/";

    if (req.method === "GET" && path.endsWith("/models")) {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ object: "list", data: [{ id: "demo-model", object: "model" }] }));

      return;
    }

    if (req.method !== "POST" || !path.endsWith("/chat/completions")) {
      res.writeHead(404).end();

      return;
    }

    const raw = await body(req);
    const payload = JSON.parse(raw) as { messages?: ChatMessage[]; stream?: boolean; tools?: unknown[] };
    const messages = payload.messages ?? [];
    await inspect?.(payload);

    if (translate && messages.some((m) => m.role === "system" && textOf(m.content).startsWith("Translate the supplied webpage text"))) {
      requests.push({ atMs: Date.now() - origin, rule: "translate", step: 0, status: 200 });
      if (!await waitForReply(res, translate.delayMs ?? 800)) return;
      const input = JSON.parse(textOf(messages.find((m) => m.role === "user")?.content)) as { blocks: Array<{ segments: Array<{ id: string; text: string }> }> };
      const out = input.blocks.flatMap((b) => b.segments.map((seg) => ({ id: seg.id, text: translate.textFor?.(seg.text) ?? `中文译文：${seg.text}` })));
      const step = { text: JSON.stringify(out) };

      if (payload.stream === false) json(res, step, `call_${++calls}`);
      else await stream(res, step, `call_${++calls}`);

      return;
    }

    if (messages.some((m) => m.role === "system" && textOf(m.content).startsWith("Name a browser task"))) {
      const input = JSON.parse(textOf(messages.find((m) => m.role === "user")?.content)) as { pages: Array<{ site: string }> };
      const step = { text: JSON.stringify({ title: `起名 ${new Set(input.pages.map((p) => p.site)).size} 站` }) };

      if (payload.stream === false) json(res, step, `call_${++calls}`);
      else await stream(res, step, `call_${++calls}`);

      return;
    }

    const found = pick(rules, messages);
    const picked: Step = found ? found.rule.steps[found.step]! : { text: textOf(messages.at(-1)?.content).includes("Reply with the single word OK") ? "OK" : "好的。" };
    const step = withRecheck(picked, textOf(messages.at(-1)?.content));
    const atMs = Date.now() - origin;

    if ("status" in step) {
      requests.push({ atMs, rule: found?.rule.match ?? null, step: found?.step ?? 0, status: step.status });
      res.writeHead(step.status, { "content-type": "application/json" }).end(step.body);

      return;
    }

    if (!found && payload.tools?.length) unmatched.push(textOf(messages.findLast((m) => m.role === "user")?.content).replace(/\s+/g, " ").slice(-160));

    const record: ModelRequest = { atMs, rule: found?.rule.match ?? null, step: found?.step ?? 0, status: 200, tools: !!payload.tools?.length };
    requests.push(record);
    res.on("close", () => { record.closedAt = Date.now(); record.finished = res.writableFinished; });

    if (step.delayMs && !await waitForReply(res, step.delayMs)) return;
    const callId = `call_${++calls}`;

    if (payload.stream === false) json(res, step, callId);
    else await stream(res, step, callId, record);
  }

  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));

  return {
    baseUrl: `http://127.0.0.1:${siteAddress(server).port}/v1`,
    requests,
    close: () => new Promise<void>((done) => {
      if (unmatched.length) {
        console.error(`脚本模型有 ${unmatched.length} 次主模型请求没匹配到规则，只回了“好的。”，这次不能算通过：\n${unmatched.join("\n")}`);
        failRun();
      }

      if (failures.length) {
        console.error(`脚本模型处理请求时出错 ${failures.length} 次，这次不能算通过：\n${failures.join("\n")}`);
        failRun();
      }

      server.closeAllConnections(); server.close(() => done());
    }),
  };
}

const RECHECK_MARK = "\nRECHECK:";

export const recheckProbe = (probe: string, fields: { verificationSubject: string; evidence: string }) => `${probe}${RECHECK_MARK}${JSON.stringify(fields)}`;

function withRecheck(step: Step, lastUser: string): Step {
  const at = lastUser.indexOf(RECHECK_MARK);
  if (at < 0 || !("text" in step) || typeof step.text !== "string") return step;
  try {
    const verdict = JSON.parse(step.text) as { status?: string };
    if (verdict.status !== "continue") return step;
    return { ...step, text: JSON.stringify({ ...verdict, ...(JSON.parse(lastUser.slice(at + RECHECK_MARK.length)) as object) }) };
  } catch { return step; }
}

export function reverifyContinue(body: string): { verificationSubject: string; evidence: string } | null {
  const request = JSON.parse(body) as { messages?: ChatMessage[] };
  const user = (request.messages ?? []).find((m) => m.role === "user");
  let input: { lastReply?: string; verification?: { finding?: { verificationSubject?: string }; reads?: Array<{ data?: string }> } };
  try { input = JSON.parse(textOf(user?.content)) as typeof input; } catch { return null; }
  if (!input.verification) return null;
  const verificationSubject = input.verification.finding?.verificationSubject ?? "page";
  const source = verificationSubject === "answer" ? input.lastReply ?? "" : (input.verification.reads ?? []).map((read) => read.data ?? "").find((data) => data.trim()) ?? "";
  const evidence = source.split("\n").map((line) => line.trim()).find((line) => line.length > 0 && !/^[a-z_]+:$/i.test(line))?.slice(0, 60) ?? "";
  return { verificationSubject, evidence };
}
