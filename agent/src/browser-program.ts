import { getQuickJS, type QuickJSContext, type QuickJSDeferredPromise, type QuickJSHandle } from "quickjs-emscripten";
import { TOOL_NAMES, type ToolName } from "../../shared/protocol.js";
import { FETCH_MAX_BYTES } from "../../shared/fetch.js";
import { protectedResult, assertTransferable } from "../../shared/page-transfer.js";
import { redactCredentialText } from "../../shared/untrusted.js";
import { redactUrlCredentials } from "../../shared/network.js";
import { HOST_PAGE_PROBES } from "../../shared/effect-policy.js";
import { isRenderImageParams, isSaveFileParams, rejectRenderImageParams, rejectSaveFileParams, type RenderImageParams, type RenderedImageReceipt, type SaveFileParams, type SavedFileReceipt } from "./artifacts-tool.js";
import { fetchFailureReason, type FetchReply } from "./fetch-result.js";
import { runSiteMethod } from "./site-methods.js";
import { ProgramBudget } from "./program-budget.js";

export interface ProgramStep {
  parentId: string;
  id: string;
  name: string;
  phase: "start" | "end";
  params: Record<string, unknown>;
  result?: unknown;
  read?: { url: string; text: string };
  arrivalSnapshot?: true;
  error?: string;
  reason?: string;
  elapsedMs?: number;
}

export class ProgramWaitInterrupted extends Error {
  constructor() { super("The user just sent a new message, so this program stopped at its wait; no further actions dispatched. Deal with the message first, and wait again only if it is still needed."); }
}

export class ProgramAssertError extends Error {
  constructor(
    readonly assert: { failedAt: number; name: string; reason: string; completed: number },
    readonly steps: ProgramStep[],
  ) {
    super(`程序在第 ${assert.failedAt} 步「${assert.name}」停下${assert.reason ? `：${assert.reason}` : ""}（已完成 ${assert.completed} 步）`);
  }
}

interface ProgramOptions {
  code: string;
  input?: unknown;
  allowedMethods?: readonly string[];
  call(name: ToolName, params: Record<string, unknown>, stepId?: string, deadline?: number): Promise<unknown>;
  signal?: AbortSignal;
  id?: string;
  timeoutMs?: number;
  onStep?(step: ProgramStep): void;
  userMessageWaiting?(): boolean;
  saveFile?(params: SaveFileParams): SavedFileReceipt | Promise<SavedFileReceipt>;
  renderImage?(params: RenderImageParams): RenderedImageReceipt | Promise<RenderedImageReceipt>;
}

const NOT_IN_PROGRAMS = new Set<string>(["tab_ownership", "guide_step", "page_text", "field_history"]);

const RPC_ALIASES: Record<string, string> = Object.fromEntries(TOOL_NAMES
  .filter(name => name.includes("_") && !NOT_IN_PROGRAMS.has(name))
  .map(name => [name.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()), name]));

const BROWSER_PROGRAM_HELPERS = ["siteMethod", "waitFor", "waitForElement", "check", "assert", "sleep", "pageInfo", "waitForLoad", "waitForNetworkIdle",
  "scrollToBottomUntil", "armEvent", "waitEvent", "disarmEvent", "consumeEvents", "saveFile", "renderImage"] as const;

export function availableProgramHelpers(offer: { saveFile: boolean; renderImage?: boolean }) {
  return BROWSER_PROGRAM_HELPERS.filter(name => (name !== "saveFile" || offer.saveFile) && (name !== "renderImage" || !!offer.renderImage));
}

const HELPER_SNAKE_ALIASES: Record<string, string> = Object.fromEntries(BROWSER_PROGRAM_HELPERS
  .map(name => [name.replace(/[A-Z]/g, c => `_${c.toLowerCase()}`), name] as const)
  .filter(([snake, name]) => snake !== name && !(TOOL_NAMES as readonly string[]).includes(snake)));

function programMethods(offer: { saveFile: boolean; renderImage?: boolean }): string[] {
  return [
    ...TOOL_NAMES.filter(name => !NOT_IN_PROGRAMS.has(name)),
    ...Object.keys(RPC_ALIASES),
    ...availableProgramHelpers(offer),
  ];
}

const TABS_METHODS: Record<string, string> = { list: "list_tabs", active: "get_active_tab", open: "open_tab", switch: "switch_tab", show: "switch_tab", close: "close_tab" };

function tabsCall(raw: unknown): { name: string; params: Record<string, unknown>; showOpened?: true } {
  const { action, ...params } = isFields(raw) ? raw : {};
  const name = typeof action === "string" ? TABS_METHODS[action] : undefined;

  if (!name) throw new Error(`browser.tabs takes action: ${Object.keys(TABS_METHODS).join(", ")}.`);
  if (action === "list" || action === "active") return { name, params: {} };
  if (action === "show") return typeof params.tabId === "number" ? { name, params: { ...params, show: true } } : { name: "open_tab", params, showOpened: true };

  return { name, params };
}

async function maybeShowOpenedTab(
  showOpened: true | undefined,
  result: unknown,
  call: ProgramOptions["call"],
  stepId: string,
): Promise<void> {
  if (!showOpened || !result || typeof result !== "object") return;
  const opened = result as { tabClosed?: unknown; tabId?: unknown };

  if (opened.tabClosed || typeof opened.tabId !== "number") return;
  await call("switch_tab", { tabId: opened.tabId, show: true }, stepId);
}

function extractProgramImageResult(
  canonical: string,
  result: unknown,
  fallbackValue: unknown,
  images: Array<{ type: "image"; data: string; mimeType: string }>,
  imageSources: Array<{ imageIndex: number; tabId?: number; url?: string; width?: number; height?: number }>,
): unknown {
  if ((canonical !== "screenshot" && canonical !== "video_keyframes") || !result || typeof result !== "object" || !("imageBase64" in result)) {
    return fallbackValue;
  }
  const shot = result as Record<string, unknown>;
  const data = shot.imageBase64;
  const mediaType = typeof shot.mediaType === "string" ? shot.mediaType : "image/png";
  const width = typeof shot.pixelWidth === "number" ? shot.pixelWidth : typeof shot.width === "number" ? shot.width : undefined;
  const height = typeof shot.pixelHeight === "number" ? shot.pixelHeight : typeof shot.height === "number" ? shot.height : undefined;

  if (typeof data === "string") {
    images.push({ type: "image", data, mimeType: mediaType });
    imageSources.push({
      imageIndex: images.length,
      ...(typeof shot.tabId === "number" ? { tabId: shot.tabId } : {}),
      ...(typeof shot.url === "string" ? { url: redactUrlCredentials(shot.url) } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
    });
  }
  const meta = { ...shot };
  delete meta.imageBase64;
  return typeof data === "string"
    ? { ...meta, image: "attached to program result", imageIndex: images.length }
    : meta;
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();

  return new Promise<void>(resolve => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener("abort", finish, { once: true });
  });
}

function yieldTick(): Promise<void> {
  if (typeof setImmediate === "function") return new Promise<void>(resolve => setImmediate(resolve));
  if (typeof MessageChannel === "function") {
    return new Promise<void>(resolve => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        channel.port2.close();
        resolve();
      };
      channel.port2.postMessage(null);
    });
  }
  return new Promise<void>(resolve => setTimeout(resolve, 0));
}

interface WakeSignal {
  wake(): void;
  reset(): void;
  wait(deadlineMs: number): Promise<void>;
}

function createWakeSignal(signal: AbortSignal | undefined, shouldSkipWait: () => boolean): WakeSignal {
  let pending = false;
  let notify: (() => void) | null = null;

  const wake = () => {
    if (notify) {
      const finish = notify;
      notify = null;
      pending = false;
      finish();
    } else {
      pending = true;
    }
  };

  const reset = () => {
    pending = false;
  };

  const wait = (deadlineMs: number): Promise<void> => {
    if (pending || signal?.aborted || shouldSkipWait()) {
      pending = false;
      return Promise.resolve();
    }
    const remaining = deadlineMs - Date.now();
    if (remaining <= 0) return Promise.resolve();

    return new Promise<void>(resolve => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        if (notify === finish) notify = null;
        clearTimeout(timer);
        resolve();
      };
      notify = finish;
      const timer = setTimeout(finish, Math.min(remaining, 2_147_483_647));
    });
  };

  return { wake, reset, wait };
}

const MAX_STEP_RESULT_CHARS = 2 * FETCH_MAX_BYTES + 16_384;

const PAGE_GLOBALS = new Set(["window", "document", "Blob", "File", "FileReader", "fetch", "XMLHttpRequest", "location", "history", "localStorage", "sessionStorage", "navigator", "setTimeout", "setInterval", "alert", "URL", "atob", "btoa", "DOMParser", "TextEncoder", "TextDecoder", "performance"]);

function explainProgramError(error: { name?: unknown; message: string; stack?: unknown }, code: string, methods: readonly string[]): string {
  const text = explainSandboxError(error.message, code, methods);
  if (!/^(TypeError|ReferenceError|RangeError|SyntaxError)$/.test(String(error.name))) return text;
  const line = Number(/browser-program\.js:(\d+)/.exec(String(error.stack ?? ""))?.[1]) - 1;
  const source = code.split("\n")[line - 1]?.trim();

  return source ? `${error.name}: ${text} at program line ${line}: ${source.slice(0, 200)}` : text;
}

function explainSandboxError(text: string, code: string, methods: readonly string[]): string {
  const missing = /^'(\w+)' is not defined$/.exec(text)?.[1];

  if (missing && PAGE_GLOBALS.has(missing)) {
    const save = methods.includes("saveFile") ? ", save text with await browser.saveFile({filename, content})," : ",";

    return `browser_run has no page globals such as ${missing}: run page code with await browser.js({code: "..."})${save} and wait with await browser.sleep({ms}).`;
  }

  if (text === "not a function") {
    const unknown = [...code.matchAll(/\bbrowser\.(\w+)\s*\(/g)].map(m => m[1]!).find(name => !methods.includes(name));

    if (unknown) {
      const canonical = methods.filter(name => !(name in RPC_ALIASES) && !(name in HELPER_SNAKE_ALIASES));

      return `browser.${unknown} is not a browser method. Available: ${[...new Set(canonical)].join(", ")}.`;
    }
  }

  return text;
}

const isFields = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

const message = (error: unknown) => error instanceof Error ? error.message : String(error);

type JsToken = { kind: "id" | "lit" | "p"; text: string; start: number; end: number; line: number };

const REGEX_BEFORE_WORDS = new Set(["return", "case", "throw", "typeof", "in", "instanceof", "of", "delete", "void", "yield", "await", "else", "do", "new"]);
const CONDITIONAL_PAREN_WORDS = new Set(["if", "while", "for", "with"]);
const TWO_CHAR_PUNCT = new Set(["=>", "++", "--", "&&", "||", "??", "?."]);
const ID_START = /[\p{ID_Start}$_]/u;
const ID_CONTINUE = /[\p{ID_Continue}$]/u;

function scanQuoted(code: string, start: number, quote: string): { end: number; lines: number } {
  let i = start + 1;
  let lines = 0;

  while (i < code.length) {
    const ch = code[i]!;
    if (ch === "\\") {
      if (code[i + 1] === "\n") lines++;
      i += 2;
      continue;
    }
    if (ch === "\n") lines++;
    if (ch === quote) return { end: i + 1, lines };
    i++;
  }

  return { end: i, lines };
}

function scanTemplateChunk(code: string, start: number): { end: number; lines: number; opensExpr: boolean } {
  let i = start;
  let lines = 0;

  while (i < code.length) {
    const ch = code[i]!;
    if (ch === "\\") {
      if (code[i + 1] === "\n") lines++;
      i += 2;
      continue;
    }
    if (ch === "`") return { end: i + 1, lines, opensExpr: false };
    if (ch === "$" && code[i + 1] === "{") return { end: i + 2, lines, opensExpr: true };
    if (ch === "\n") lines++;
    i++;
  }

  return { end: i, lines, opensExpr: false };
}

function scanRegexLiteral(code: string, start: number): number {
  let i = start + 1;
  let inClass = false;

  while (i < code.length) {
    const ch = code[i]!;
    if (ch === "\n" || ch === "\r") return -1;
    if (ch === "\\") {
      if (i + 1 >= code.length || code[i + 1] === "\n" || code[i + 1] === "\r") return -1;
      i += 2;
      continue;
    }
    if (ch === "[") inClass = true;
    else if (ch === "]") inClass = false;
    else if (ch === "/" && !inClass) {
      i++;
      while (i < code.length && /[a-z]/i.test(code[i]!)) i++;
      return i;
    }
    i++;
  }

  return -1;
}

function canStartRegex(tokens: readonly JsToken[]): boolean {
  const prev = tokens.at(-1);
  if (!prev) return true;
  if (prev.kind === "lit") return false;
  if (prev.kind === "id") return tokens.at(-2)?.text !== "." && REGEX_BEFORE_WORDS.has(prev.text);
  if (prev.text === "]" || prev.text === "++" || prev.text === "--") return false;
  if (prev.text !== ")") return true;

  let depth = 1;
  for (let i = tokens.length - 2; i >= 0; i--) {
    const t = tokens[i]!.text;
    if (t === ")") depth++;
    else if (t === "(") {
      depth--;
      if (depth === 0) {
        const before = tokens[i - 1];
        return !!before && before.kind === "id" && CONDITIONAL_PAREN_WORDS.has(before.text);
      }
    }
  }
  return false;
}

function tokenizeJs(code: string): JsToken[] {
  const tokens: JsToken[] = [];
  const templateBraceDepths: number[] = [];
  let braceDepth = 0;
  let line = 1;
  let i = 0;

  while (i < code.length) {
    const ch = code[i]!;
    if (ch === "\n") { line++; i++; continue; }
    if (/\s/.test(ch)) { i++; continue; }

    if (ch === "/" && code[i + 1] === "/") {
      const nl = code.indexOf("\n", i + 2);
      i = nl < 0 ? code.length : nl;
      continue;
    }

    if (ch === "/" && code[i + 1] === "*") {
      const close = code.indexOf("*/", i + 2);
      const end = close < 0 ? code.length : close + 2;
      for (let k = i + 2; k < end; k++) if (code[k] === "\n") line++;
      i = end;
      continue;
    }

    if (ch === "'" || ch === '"') {
      const scanned = scanQuoted(code, i, ch);
      tokens.push({ kind: "lit", text: ch, start: i, end: scanned.end, line });
      line += scanned.lines;
      i = scanned.end;
      continue;
    }

    if (ch === "`") {
      const scanned = scanTemplateChunk(code, i + 1);
      tokens.push({ kind: "lit", text: "`", start: i, end: scanned.end, line });
      line += scanned.lines;
      if (scanned.opensExpr) {
        templateBraceDepths.push(braceDepth);
        braceDepth++;
        tokens.push({ kind: "p", text: "{", start: scanned.end - 1, end: scanned.end, line });
      }
      i = scanned.end;
      continue;
    }

    if (ch === "}" && templateBraceDepths.at(-1) === braceDepth - 1) {
      braceDepth--;
      templateBraceDepths.pop();
      tokens.push({ kind: "p", text: "}", start: i, end: i + 1, line });
      const scanned = scanTemplateChunk(code, i + 1);
      tokens.push({ kind: "lit", text: "`", start: i + 1, end: scanned.end, line });
      line += scanned.lines;
      if (scanned.opensExpr) {
        templateBraceDepths.push(braceDepth);
        braceDepth++;
        tokens.push({ kind: "p", text: "{", start: scanned.end - 1, end: scanned.end, line });
      }
      i = scanned.end;
      continue;
    }

    if (ch === "/" && canStartRegex(tokens)) {
      const end = scanRegexLiteral(code, i);
      if (end > 0) {
        tokens.push({ kind: "lit", text: "/", start: i, end, line });
        i = end;
        continue;
      }
    }

    if (ID_START.test(ch)) {
      const start = i++;
      while (i < code.length && ID_CONTINUE.test(code[i]!)) i++;
      tokens.push({ kind: "id", text: code.slice(start, i), start, end: i, line });
      continue;
    }

    if (/[0-9]/.test(ch)) {
      const start = i++;
      while (i < code.length && /[0-9a-zA-Z._]/.test(code[i]!)) i++;
      tokens.push({ kind: "lit", text: "0", start, end: i, line });
      continue;
    }

    const two = code.slice(i, i + 2);
    if (TWO_CHAR_PUNCT.has(two)) {
      tokens.push({ kind: "p", text: two, start: i, end: i + 2, line });
      i += 2;
      continue;
    }

    if (ch === "{") braceDepth++;
    else if (ch === "}") braceDepth--;
    tokens.push({ kind: "p", text: ch, start: i, end: i + 1, line });
    i++;
  }

  return tokens;
}

function matchClose(tokens: readonly JsToken[], open: number, hi: number): number {
  const stack: string[] = [];

  for (let i = open; i < hi; i++) {
    const t = tokens[i]!.text;
    if (t === "(") stack.push(")");
    else if (t === "{") stack.push("}");
    else if (t === "[") stack.push("]");
    else if (t === ")" || t === "}" || t === "]") {
      if (stack.pop() !== t) return -1;
      if (stack.length === 0) return i;
    }
  }

  return -1;
}

function classifyFunctionKeyword(tokens: readonly JsToken[], lo: number, hi: number, allowCrockfordIife: boolean): "function" | "iife" | "body" | null {
  const isAsyncFn = tokens[lo]!.kind === "id" && tokens[lo]!.text === "async"
    && tokens[lo + 1]?.kind === "id" && tokens[lo + 1]!.text === "function"
    && tokens[lo]!.line === tokens[lo + 1]!.line;
  const isFn = tokens[lo]!.kind === "id" && tokens[lo]!.text === "function";
  if (!isFn && !isAsyncFn) return null;

  let p = isAsyncFn ? lo + 2 : lo + 1;
  if (tokens[p]?.text === "*") return "body";
  if (tokens[p]?.kind === "id") p++;
  if (tokens[p]?.text !== "(") return "body";
  const paramsEnd = matchClose(tokens, p, hi);
  if (paramsEnd < 0 || tokens[paramsEnd + 1]?.text !== "{") return "body";
  const bodyEnd = matchClose(tokens, paramsEnd + 1, hi);
  if (bodyEnd < 0) return "body";
  if (bodyEnd === hi - 1) return "function";
  if (allowCrockfordIife && tokens[bodyEnd + 1]?.text === "(" && matchClose(tokens, bodyEnd + 1, hi) === hi - 1) return "iife";
  return "body";
}

function classifyArrowFunction(tokens: readonly JsToken[], lo: number, hi: number): "function" | "body" {
  let p = lo;
  if (tokens[p]!.kind === "id" && tokens[p]!.text === "async" && p + 1 < hi && tokens[p]!.line === tokens[p + 1]!.line && tokens[p + 1]!.text !== "=>") {
    p++;
  }

  let bodyStart = -1;
  if (tokens[p]?.text === "(") {
    const paramsEnd = matchClose(tokens, p, hi);
    if (paramsEnd >= 0 && tokens[paramsEnd + 1]?.text === "=>" && tokens[paramsEnd]!.line === tokens[paramsEnd + 1]!.line) {
      bodyStart = paramsEnd + 2;
    }
  } else if (tokens[p]?.kind === "id" && tokens[p + 1]?.text === "=>" && tokens[p]!.line === tokens[p + 1]!.line) {
    bodyStart = p + 2;
  }

  if (bodyStart < 0 || bodyStart >= hi) return "body";
  if (tokens[bodyStart]!.text === "{") return matchClose(tokens, bodyStart, hi) === hi - 1 ? "function" : "body";

  let depth = 0;
  for (let i = bodyStart; i < hi; i++) {
    const t = tokens[i]!.text;
    if (t === "(" || t === "{" || t === "[") depth++;
    else if (t === ")" || t === "}" || t === "]") {
      depth--;
      if (depth < 0) return "body";
    } else if (depth === 0 && (t === ";" || t === ",")) {
      return "body";
    }
  }

  return depth === 0 ? "function" : "body";
}

function classifyTokenRange(tokens: readonly JsToken[], lo: number, hi: number, allowCrockfordIife: boolean): "function" | "iife" | "body" {
  while (lo < hi && tokens[lo]!.text === "(") {
    const close = matchClose(tokens, lo, hi);
    if (close < 0) return "body";
    if (close === hi - 1) {
      lo++;
      hi--;
      allowCrockfordIife = true;
      continue;
    }
    if (tokens[close + 1]?.text === "(" && matchClose(tokens, close + 1, hi) === hi - 1) {
      return classifyTokenRange(tokens, lo + 1, close, true) === "function" ? "iife" : "body";
    }
    break;
  }

  if (lo >= hi) return "body";
  return classifyFunctionKeyword(tokens, lo, hi, allowCrockfordIife) ?? classifyArrowFunction(tokens, lo, hi);
}

type TopLevelProgramForm = { kind: "function" | "iife"; expression: string } | { kind: "body" };

function classifyTopLevelProgram(code: string): TopLevelProgramForm {
  const tokens = tokenizeJs(code);
  let hi = tokens.length;
  while (hi > 0 && tokens[hi - 1]!.text === ";") hi--;
  if (hi === 0) return { kind: "body" };

  const kind = classifyTokenRange(tokens, 0, hi, false);
  if (kind === "body") return { kind: "body" };
  return { kind, expression: code.slice(0, tokens[hi - 1]!.end) };
}

function canCompileExpression(vm: Pick<QuickJSContext, "evalCode">, expression: string): boolean {
  // WHY: wrapping in an uninvoked arrow parses the expression with QuickJS without executing user code, catching ASI multi-statement fallbacks and syntax errors.
  const probe = vm.evalCode(`()=>(\n${expression}\n)`);
  if (probe.error) {
    probe.error.dispose();
    return false;
  }
  probe.value.dispose();
  return true;
}

function programSource(options: ProgramOptions, vm?: Pick<QuickJSContext, "evalCode">): string {
  const input = options.input === undefined ? undefined : JSON.stringify(options.input);
  if (options.input !== undefined && input === undefined) throw new Error("Browser program input must be JSON-serializable");
  const declaration = input === undefined ? "" : `const input=JSON.parse(${JSON.stringify(input)});`;
  const form = classifyTopLevelProgram(options.code);

  if (form.kind !== "body" && (!vm || canCompileExpression(vm, form.expression))) {
    if (form.kind === "function") {
      const arg = input === undefined ? "" : "input";
      return `(async()=>{${declaration}const value=await(\n${form.expression}\n)(${arg});return JSON.stringify(value===undefined?null:value);})()`;
    }
    return `(async()=>{${declaration}const value=await(\n${form.expression}\n);return JSON.stringify(value===undefined?null:value);})()`;
  }

  return `(async()=>{${declaration}const value=await(async()=>{\n${options.code}\n})();return JSON.stringify(value===undefined?null:value);})()`;
}

export async function runBrowserProgram(options: ProgramOptions): Promise<{
  value: unknown;
  steps: number;
  images: Array<{ type: "image"; data: string; mimeType: string }>;
  imageSources: Array<{ imageIndex: number; tabId?: number; url?: string; width?: number; height?: number }>;
  notes: string[];
}> {
  if (options.code.length > 64_000) throw new Error("Browser program exceeds 64000 characters");
  const allowed = options.allowedMethods ? new Set(options.allowedMethods) : null;
  const METHODS = programMethods({ saveFile: !!options.saveFile, renderImage: !!options.renderImage })
    .filter(name => !allowed || allowed.has(name) || allowed.has(RPC_ALIASES[name] ?? name));
  const SNAKE = Object.fromEntries(Object.entries(HELPER_SNAKE_ALIASES).filter(([, name]) => METHODS.includes(name)));
  const FACADE = [...METHODS, ...Object.keys(SNAKE), ...(METHODS.includes("list_tabs") ? ["tabs"] : [])];
  const notes = new Set<string>();
  const engine = await getQuickJS();
  const vm = engine.newContext();
  vm.runtime.setMemoryLimit(16 * 1024 * 1024);
  vm.runtime.setMaxStackSize(256 * 1024);
  const budget = new ProgramBudget(Date.now, Math.min(Math.max(options.timeoutMs ?? 60_000, 1), 120_000));
  const call = options.call;
  options = { ...options, call: (name, params, stepId) => call(name, params, stepId, budget.deadline) };
  // WHY: finding a word with its surroundings in a 100 KB page takes the engine half a second; an endless loop must still not hold the agent for long.
  const CPU_MS = 1_000;
  const CPU_BUDGET_ERROR = "Browser program computed for over 1 second without a pause and was stopped. In long text find words with indexOf and slice; a regex with .{0,N} around the word is slow";
  const MICROTASK_BATCH = 1_000;
  const MICROTASK_YIELD_MS = 25;
  let cpuDeadline = Date.now() + CPU_MS;
  type Lifecycle = { phase: "running" } | { phase: "stopped"; error: Error } | { phase: "closed"; error?: Error };
  let lifecycle: Lifecycle = { phase: "running" };
  const isClosed = () => lifecycle.phase === "closed";
  const failure = () => lifecycle.phase === "running" ? undefined : lifecycle.error;
  const wakeSignal = createWakeSignal(options.signal, () => lifecycle.phase !== "running");
  const onAbort = () => wakeSignal.wake();
  const thrown = (error: Parameters<typeof explainProgramError>[0] | null | undefined) => failure()
    ?? new Error(error == null ? "The program stopped itself without giving a reason: it threw or rejected with no error value." : error.message ? explainProgramError(error, options.code, FACADE) : String(error));
  let steps = 0;
  let chain = Promise.resolve();
  let program: QuickJSHandle | undefined;
  const pending = new Set<QuickJSDeferredPromise>();
  const images: Array<{ type: "image"; data: string; mimeType: string }> = [];
  const imageSources: Array<{ imageIndex: number; tabId?: number; url?: string; width?: number; height?: number }> = [];
  const trail: ProgramStep[] = [];
  const stop = (reason: string | Error): Error => {
    const error = failure() ?? (reason instanceof Error ? reason : new Error(reason));
    lifecycle = { phase: lifecycle.phase === "closed" ? "closed" : "stopped", error };
    wakeSignal.wake();
    return error;
  };

  const guard = () => {
    if (options.signal?.aborted) throw stop("Browser program aborted; no further actions dispatched");

    if (budget.expired()) throw stop(budget.waitBudgetUsed() ? "Browser program waited 10 minutes and the page still has not finished; no further actions dispatched. Do not wait again the same way: tell the user what the page shows now or change method" : "Browser program timed out; no further actions dispatched");

    if (lifecycle.phase !== "running") throw stop("Browser program already ended");
  };

  vm.runtime.setInterruptHandler(() => {
    if (Date.now() >= cpuDeadline) stop(CPU_BUDGET_ERROR);

    if (options.signal?.aborted) stop("Browser program aborted");

    if (budget.expired()) stop("Browser program timed out");

    return lifecycle.phase !== "running";
  });
  const emit = (step: ProgramStep) => {
    if (step.phase === "end") trail.push(step);

    try { options.onStep?.(step); } catch {  }
  };

  async function sleep(ms: number) {
    if (!Number.isFinite(ms) || ms < 0 || ms > 10_000) throw new Error("INVALID_ARGUMENT: sleep.ms must be between 0 and 10000");
    const until = Date.now() + ms;

    while (Date.now() < until) {
      guard();
      if (options.userMessageWaiting?.()) throw stop(new ProgramWaitInterrupted());
      const started = Date.now();
      await pause(Math.min(50, until - Date.now()), options.signal);
      budget.creditWait(Date.now() - started);
    }

    guard();

    return { waitedMs: ms };
  }

  const nextSubId = (parentStepId: string) => {
    let n = 0;

    return () => `${parentStepId}/n${++n}`;
  };

  const isRetryableWait = (text: string) => /^(?:NOT_FOUND|NOT_READY):/.test(text);

  async function waitFor(params: Record<string, unknown>, stepId: string) {
    const target = params.selector;

    if (typeof target !== "string" || !target) {
      throw new Error("INVALID_ARGUMENT: wait_for 需要 selector（@N / loc=css: / loc=role: / loc=href: / 原生 CSS / xpath= / text=）");
    }

    const stateRaw = params.state === undefined ? "visible+enabled" : String(params.state);
    const allowed = new Set(["visible", "visible+enabled", "attached", "detached", "hidden"]);

    if (!allowed.has(stateRaw)) {
      throw new Error(`UNSUPPORTED_WAIT_STATE: waitFor 不支持 ${stateRaw}；可用 visible|visible+enabled|attached|detached|hidden`);
    }

    const state = stateRaw as "visible" | "visible+enabled" | "attached" | "detached" | "hidden";
    const timeout = Number(params.timeoutMs ?? 5000);

    if (!Number.isFinite(timeout) || timeout < 1 || timeout > 30_000) throw new Error("INVALID_ARGUMENT: wait_for.timeoutMs must be between 1 and 30000");
    const until = Math.min(budget.deadline, Date.now() + timeout);
    let polls = 0;
    const sub = nextSubId(stepId);

    // WHY: waiting asks whether something has appeared, not which one to act on, so any of several matches may answer.
    const probeVisible = async (): Promise<"yes" | "no" | "missing" | "pending"> => {
      try {
        const data = (await options.call(
          "read_element",
          { target, any: true, properties: ["visible"] },
          sub(),
        )) as { check?: { matched?: boolean }; properties?: { visible?: boolean } };

        if (data.properties?.visible === true || data.check?.matched === true) return "yes";

        if (data.properties?.visible === false) return "no";
        throw new Error("READ_RESULT_INVALID: visible state was not returned; absence of evidence is not hidden");
      } catch (error) {
        guard();
        const text = message(error);

        if (text.startsWith("NOT_FOUND:")) return "missing";

        if (text.startsWith("NOT_READY:")) return "pending";
        throw error;
      }
    };

    const probeEnabled = async (): Promise<boolean> => {
      try {
        const data = (await options.call(
          "read_element",
          { target, any: true, properties: ["enabled"] },
          sub(),
        )) as { check?: { matched?: boolean }; properties?: { enabled?: boolean } };

        return data.properties?.enabled === true || data.check?.matched === true;
      } catch (error) {
        const text = message(error);

        if (isRetryableWait(text)) return false;
        throw error;
      }
    };

    const probeAttached = async (): Promise<boolean | null> => {
      try {
        await options.call("read_element", { target, any: true, properties: ["visible"] }, sub());

        return true;
      } catch (error) {
        guard();
        const text = message(error);

        if (text.startsWith("NOT_FOUND:")) return false;

        if (text.startsWith("NOT_READY:")) return null;
        throw error;
      }
    };

    do {
      guard();
      polls++;

      if (state === "attached") {
        if (await probeAttached()) return { ready: true, polls, target, state };
      } else if (state === "detached") {
        if ((await probeAttached()) === false) return { ready: true, polls, target, state };
      } else if (state === "hidden") {
        const v = await probeVisible();

        if (v === "no" || v === "missing") return { ready: true, polls, target, state };
      } else if (state === "visible") {
        if ((await probeVisible()) === "yes") return { ready: true, polls, target, state };
      } else {
        let ready = (await probeVisible()) === "yes";

        if (ready) ready = await probeEnabled();

        if (ready) ready = (await probeVisible()) === "yes";

        if (ready) return { ready: true, polls, target, state: "visible+enabled" };
      }

      guard();

      if (Date.now() >= until) break;
      await sleep(Math.max(0, Math.min(150, until - Date.now())));
    } while (Date.now() <= until);

    throw new Error(`wait_for ${target} state=${state} timed out after ${timeout}ms (${polls} polls)`);
  }

  async function check(params: Record<string, unknown>, stepId: string) {
    const text = typeof params.text === "string" && params.text ? params.text : null;
    const selector = typeof params.selector === "string" && params.selector ? params.selector : null;

    if (!text && !selector) throw new Error("INVALID_ARGUMENT: check 需要 text（页面上应出现的文字）或 selector（统一 target）");
    const state = params.state === undefined ? "appears" : String(params.state);

    if (state !== "appears" && state !== "disappears") throw new Error(`INVALID_ARGUMENT: check.state 只支持 appears 或 disappears，收到 ${state}`);
    const timeout = Number(params.timeoutMs ?? 3000);

    if (!Number.isFinite(timeout) || timeout < 1 || timeout > 30_000) throw new Error("INVALID_ARGUMENT: check.timeoutMs must be between 1 and 30000");
    const until = Math.min(budget.deadline, Date.now() + timeout);
    const started = Date.now();
    let polls = 0;
    const sub = nextSubId(stepId);
    const target = selector ?? "body";
    const readParams = text
      ? { target, properties: ["visibleText"], expect: { property: "visibleText", contains: text } }
      : { target, properties: ["visible"], expect: { property: "visible", equals: true } };

    const holds = async (): Promise<boolean> => {
      try {
        const data = await options.call("read_element", readParams, sub()) as { check?: { matched?: boolean } };

        return data.check?.matched === true;
      } catch (error) {
        guard();

        if (isRetryableWait(message(error))) return false;
        throw error;
      }
    };

    do {
      guard();
      polls++;

      if ((await holds()) === (state === "appears")) return { ok: true, waitedMs: Date.now() - started, polls };
      guard();

      if (Date.now() >= until) break;
      await sleep(Math.max(0, Math.min(150, until - Date.now())));
    } while (Date.now() <= until);

    return { ok: false, waitedMs: Date.now() - started, polls };
  }

  function assert(params: Record<string, unknown>, failedAt: number) {
    if (typeof params.ok !== "boolean") throw new Error("INVALID_ARGUMENT: assert.ok must be a boolean");

    if (typeof params.name !== "string" || !params.name.trim()) throw new Error("INVALID_ARGUMENT: assert.name must be a non-empty string");

    if (params.ok) return { ok: true };
    const reason = typeof params.reason === "string" ? params.reason : "";
    const completed = trail.length;

    throw new ProgramAssertError({ failedAt, name: params.name.trim(), reason, completed }, trail);
  }

  async function pageInfo(_params: Record<string, unknown>, stepId: string): Promise<unknown> {
    const sub = nextSubId(stepId);
    const tabs = await options.call("list_tabs", {}, sub()) as { tabs?: Array<{ id: number; title?: string; url?: string; working?: boolean }> };
    const working = tabs.tabs?.find(t => t.working === true) ?? null;

    if (working?.id == null) throw new Error("IDENTITY_CHANGED: pageInfo 没有工作标签页");

    const info = await options.call("js", {
      tabId: working.id,
      code: HOST_PAGE_PROBES.pageInfo,
    }, sub()) as { value?: unknown };

    const dialogData = await options.call("dialog_info", { tabId: working.id }, sub()) as { dialog?: unknown };
    const tabsAfter = await options.call("list_tabs", {}, sub()) as { tabs?: Array<{ id: number; title?: string; url?: string; working?: boolean }> };
    const after = tabsAfter.tabs?.find(t => t.working === true) ?? null;

    if (after?.id !== working.id) throw new Error("IDENTITY_CHANGED: working tab changed during pageInfo");

    return {
      tabId: working.id,
      tabTitle: working.title ?? null,
      tabUrl: working.url ?? null,
      page: info.value ?? null,
      dialog: dialogData.dialog ?? null,
    };
  }

  async function armEvent(params: Record<string, unknown>, stepId: string): Promise<unknown> {
    guard();
    const type = params.type;

    if (type !== "popup" && type !== "download" && type !== "filechooser") {
      throw new Error("INVALID_ARGUMENT: armEvent.type must be popup|download|filechooser");
    }

    const callParams: Record<string, unknown> = { type };

    if (typeof params.tabId === "number") callParams.tabId = params.tabId;

    if (typeof params.timeoutMs === "number") callParams.timeoutMs = params.timeoutMs;

    return options.call("arm_event", callParams, stepId);
  }

  async function waitForLoad(params: Record<string, unknown>, stepId: string): Promise<unknown> {
    const state = params.state === "load" ? "load"
      : params.state === undefined || params.state === "domcontentloaded" ? "domcontentloaded"
      : null;

    if (!state) throw new Error("INVALID_ARGUMENT: waitForLoad.state 只支持 domcontentloaded 或 load；network-idle 请用 waitForNetworkIdle");
    const timeout = Number(params.timeoutMs ?? 15_000);

    if (!Number.isFinite(timeout) || timeout < 1 || timeout > 30_000) throw new Error("INVALID_ARGUMENT: waitForLoad.timeoutMs must be between 1 and 30000");
    const until = Math.min(budget.deadline, Date.now() + timeout);
    const started = Date.now();
    let polls = 0;
    const sub = nextSubId(stepId);

    const readDoc = async () => {
      const jsParams = typeof params.tabId === "number" ? { code: HOST_PAGE_PROBES.documentState, tabId: params.tabId } : { code: HOST_PAGE_PROBES.documentState };
      const data = await options.call("js", jsParams, sub()) as { value?: { readyState?: string; href?: string; timeOrigin?: number } };

      const value = data.value;

      return {
        readyState: String(value?.readyState ?? ""),
        href: String(value?.href ?? ""),
        timeOrigin: typeof value?.timeOrigin === "number" ? value.timeOrigin : 0,
      };
    };

    let sawLoading = false;
    let committedOrigin: number | null = null;
    let stableReady = 0;
    let last = { readyState: "", href: "", timeOrigin: 0 };

    while (Date.now() <= until) {
      guard();
      last = await readDoc();
      polls++;

      if (committedOrigin === null) committedOrigin = last.timeOrigin;

      if (last.readyState === "loading" || last.timeOrigin !== committedOrigin) {
        sawLoading = true;
        committedOrigin = last.timeOrigin;
        stableReady = 0;
      }

      const reached = state === "load"
        ? last.readyState === "complete"
        : last.readyState === "interactive" || last.readyState === "complete";

      if (reached) {
        stableReady += 1;
        const needStable = sawLoading ? 1 : 2;

        if (stableReady >= needStable) {
          return { readyState: last.readyState, state, polls, waitedMs: Date.now() - started, timeOrigin: last.timeOrigin, href: last.href };
        }
      } else {
        stableReady = 0;
      }

      if (Date.now() >= until) break;
      await sleep(Math.max(0, Math.min(150, until - Date.now())));
    }

    throw new Error(`waitForLoad ${state} timed out after ${timeout}ms (${polls} polls; last=${JSON.stringify(last)})`);
  }

  async function waitForNetworkIdle(params: Record<string, unknown>, stepId: string): Promise<unknown> {
    const idleMs = Number(params.idleMs ?? 500);

    if (!Number.isFinite(idleMs) || idleMs < 100 || idleMs > 5_000) throw new Error("INVALID_ARGUMENT: waitForNetworkIdle.idleMs must be between 100 and 5000");
    const timeout = Number(params.timeoutMs ?? 10_000);

    if (!Number.isFinite(timeout) || timeout < 1_000 || timeout > 30_000) throw new Error("INVALID_ARGUMENT: waitForNetworkIdle.timeoutMs must be between 1000 and 30000");
    const until = Math.min(budget.deadline, Date.now() + timeout);
    const started = Date.now();
    let samples = 0;
    const sub = nextSubId(stepId);
    let lastGeneration: number | null = null;

    do {
      guard();

      const data = await options.call("network", { types: "all", limit: 1 }, sub()) as {
        total?: number;
        dropped?: number;
        inFlight?: number;
        excludedInFlight?: number;
        lastActivityAt?: number;
        generation?: number;
        integrity?: string;
        attached?: boolean;
      };

      samples++;
      const integrity = data.integrity ?? "none";
      const inFlight = Number(data.inFlight ?? NaN);
      const lastActivityAt = Number(data.lastActivityAt ?? 0);
      const generation = Number(data.generation ?? 0);

      if (lastGeneration !== null && generation !== lastGeneration) {
        throw new Error(`CAPTURE_INCOMPLETE: network capture generation changed during wait (${lastGeneration}→${generation})`);
      }

      lastGeneration = generation;

      if (integrity !== "ok" || data.attached === false) {
        if (Date.now() >= until) {
          throw new Error(`CAPTURE_INCOMPLETE: waitForNetworkIdle cannot claim idle under integrity=${integrity} (samples=${samples})`);
        }
      } else if (Number.isFinite(inFlight) && inFlight === 0 && Date.now() - lastActivityAt >= idleMs) {
        return {
          idle: true,
          idleMs: Date.now() - lastActivityAt,
          samples,
          waitedMs: Date.now() - started,
          inFlight: 0,
          excludedInFlight: Number(data.excludedInFlight ?? 0),
          generation,
          integrity,
          note: "network-idle means scoped in-flight is quiet; not page business completion",
        };
      }

      if (Date.now() >= until) break;
      await sleep(Math.max(0, Math.min(100, until - Date.now())));
    } while (Date.now() <= until);

    throw new Error(`waitForNetworkIdle timed out after ${timeout}ms (${samples} samples; no ${idleMs}ms idle with complete capture)`);
  }

  async function scrollToBottomUntil(params: Record<string, unknown>, stepId: string): Promise<unknown> {
    const selector = typeof params.selector === "string" && params.selector ? params.selector : null;
    const condition = typeof params.condition === "string" && params.condition ? params.condition : null;

    if (!selector && !condition) throw new Error("INVALID_ARGUMENT: scrollToBottomUntil 需要 selector 或 condition（滚动直到条件成立或到底）");
    const maxSteps = Number(params.maxSteps ?? 12);

    if (!Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > 30) throw new Error("INVALID_ARGUMENT: scrollToBottomUntil.maxSteps must be between 1 and 30");
    const timeout = Number(params.timeoutMs ?? 15_000);

    if (!Number.isFinite(timeout) || timeout < 1 || timeout > 30_000) throw new Error("INVALID_ARGUMENT: scrollToBottomUntil.timeoutMs must be between 1 and 30000");
    const until = Math.min(budget.deadline, Date.now() + timeout);
    const sub = nextSubId(stepId);

    const check = async (): Promise<boolean> => {
      if (selector) {
        try {
          const data = await options.call("read_element", { target: selector, properties: ["visible"], expect: { property: "visible", equals: true } }, sub()) as { check?: { matched?: boolean } };

          return data.check?.matched === true;
        } catch (error) {
          const text = message(error);

          if (isRetryableWait(text)) return false;
          throw error;
        }
      }

      const data = await options.call("js", { code: `(() => { try { return !!(${condition}) } catch (e) { return false } })()` }, sub()) as { value?: unknown };

      return data.value === true;
    };

    let stepsTaken = 0;
    let atBottom = false;
    let matched = await check();

    while (!matched && !atBottom && stepsTaken < maxSteps && Date.now() < until) {
      guard();
      const scroll = await options.call("scroll", {}, sub()) as { atBottom?: boolean };
      stepsTaken++;
      atBottom = scroll.atBottom === true;
      matched = await check();
    }

    if (matched || atBottom) return { matched, steps: stepsTaken, atBottom };

    if (stepsTaken >= maxSteps) return { matched: false, steps: stepsTaken, atBottom: false, stopped: "maxSteps" };
    throw new Error(`scrollToBottomUntil timed out after ${timeout}ms (${stepsTaken} steps)`);
  }

  function stepParamsFor(name: string, params: Record<string, unknown>): Record<string, unknown> {
    if (name === "saveFile") {
      return { filename: params.filename, chars: typeof params.content === "string" ? params.content.length : null };
    }
    if (name === "renderImage") {
      return {
        filename: params.filename,
        chars: typeof params.content === "string" ? params.content.length : null,
        ...(params.width !== undefined ? { width: params.width } : {}),
        ...(params.height !== undefined ? { height: params.height } : {}),
      };
    }

    return params;
  }

  async function dispatchStep(name: string, canonical: string, params: Record<string, unknown>, id: string, stepIndex: number): Promise<unknown> {
    if (name === "sleep") return sleep(Number(params.ms ?? 0));
    if (name === "waitFor" || name === "waitForElement") return waitFor(params, id);
    if (name === "check") return check(params, id);
    if (name === "assert") return assert(params, stepIndex);
    if (name === "pageInfo") return pageInfo(params, id);
    if (name === "waitForLoad") return waitForLoad(params, id);
    if (name === "waitForNetworkIdle") return waitForNetworkIdle(params, id);
    if (name === "scrollToBottomUntil") return scrollToBottomUntil(params, id);
    if (name === "armEvent") return armEvent(params, id);
    if (name === "siteMethod") {
      const sub = nextSubId(id);

      return runSiteMethod(params, { check: guard, call: (tool: ToolName, args: Record<string, unknown>) => options.call(tool, args, sub()) });
    }
    if (name === "saveFile" && options.saveFile) return isSaveFileParams(params) ? options.saveFile(params) : rejectSaveFileParams();
    if (name === "renderImage" && options.renderImage) return isRenderImageParams(params) ? options.renderImage(params) : rejectRenderImageParams();

    if (canonical === "fill" && typeof params.value === "string" && params.value.includes("[redacted]")) assertTransferable(params.value);
    return options.call(canonical as ToolName, params, id);
  }

  async function withArrivalSnapshot(canonical: string, value: unknown, params: Record<string, unknown>, id: string, url: string): Promise<unknown> {
    const tabId = fieldsOf(value)?.workingTabId ?? params.tabId;
    const read = { parentId: options.id ?? "program", id: nextSubId(id)(), name: "snapshot",
      arrivalSnapshot: true as const, params: typeof tabId === "number" ? {tabId} : {} };
    emit({...read, phase:"start"});
    try {
      const page = fieldsOf(await options.call("snapshot", read.params, read.id));
      if (typeof page?.text !== "string" || (page.url && page.url !== url)) throw new Error("Page unavailable or changed");
      value = withArrivalText(canonical, value, page.text);
      emit({...read, phase:"end", result:page});
    } catch {
      const error = "Snapshot unavailable after navigation; read the page again before acting.";
      emit({...read, phase:"end", error});
      notes.add(error);
      if (canonical === "navigate") value = {...fieldsOf(value), snapshotError:error};
    }
    return value;
  }

  const bridge = vm.newFunction("browserCall", (nameHandle, paramsHandle) => {
    guard();

    if (pending.size >= 32) throw stop("Too many pending browser calls; await each operation");
    const written = vm.getString(nameHandle);
    let raw: unknown;

    try {
      raw = JSON.parse(vm.getString(paramsHandle));
    } catch (error) {
      throw new Error(`Browser call parameters must be JSON: ${message(error)}`);
    }

    const tabs = written === "tabs" ? tabsCall(raw) : null;
    const name = tabs?.name ?? SNAKE[written] ?? written;

    if (!METHODS.includes(name)) throw new Error(`Unknown browser method: ${name}`);

    if (written !== name) notes.add(`browser.${written} ran as browser.${name}; write browser.${name}.`);
    if (tabs) raw = tabs.params;

    const target = RPC_ALIASES[name] ?? name;

    if (name === "sleep" && typeof raw === "number") {
      raw = { ms: raw };
      notes.add("browser.sleep(N) ran as browser.sleep({ms: N}); browser methods take one object of named fields.");
    } else if ((target === "navigate" || target === "open_tab") && typeof raw === "string") {
      raw = { url: raw };
      notes.add(`browser.${name}("…") ran as browser.${name}({url: "…"}); browser methods take one object of named fields.`);
    }

    if (!isFields(raw)) {
      throw new Error(`browser.${name} takes one object of named fields, e.g. browser.${name}({...}); got ${Array.isArray(raw) ? "array" : typeof raw}`);
    }
    const params = raw;
    if (target === "read_element") delete params.any;

    const deferred = vm.newPromise();
    pending.add(deferred);
    chain = chain.then(async () => {
      if (lifecycle.phase !== "running" || options.signal?.aborted) {
        wakeSignal.wake();
        return;
      }
      const id = `${options.id ?? "program"}/${++steps}`;
      const stepName = RPC_ALIASES[name] ?? (name === "waitFor" || name === "waitForElement" ? "wait_for" : name);
      const stepParams = stepParamsFor(name, params);
      const step = { parentId: options.id ?? "program", id, name: stepName, params: stepParams };
      const started = Date.now();
      let actualResult: unknown;
      emit({ ...step, phase: "start" });

      try {
        guard();
        const canonical = RPC_ALIASES[name] ?? name;
        const result = actualResult = await dispatchStep(name, canonical, params, id, steps);

        await maybeShowOpenedTab(tabs?.showOpened, result, options.call, nextSubId(id)());

        guard();
        let value = (canonical === "navigate" || canonical === "open_tab") && result && typeof result === "object" ? withoutLoadTimings(result as Record<string, unknown>) : result;

        const note = (canonical === "read_element" || canonical === "js") && result && typeof result === "object" && "note" in result ? result.note : undefined;

        if (typeof note === "string") notes.add(note);

        if (canonical === "fetch" && result && typeof result === "object" && (result as FetchReply).truncated) {
          const reply = result as FetchReply;
          notes.add(`fetch ${redactCredentialText(redactUrlCredentials(reply.url)).slice(0, 120)} read only the first ${reply.bytes} bytes; text past that point was not read, so something missing from it is not evidence that the page lacks it.`);
        }

        const landed = arrivalOf(canonical, result);

        if (landed && (landed.readiness === "interactive" || landed.readiness === "complete")) {
          value = await withArrivalSnapshot(canonical, value, params, id, landed.url);
          guard();
        }

        value = extractProgramImageResult(canonical, result, value, images, imageSources);

        // WHY: a read hands back what the expression returned. Programs used it as such, and with a wrapper around it they clicked on "[object Object]".
        if (canonical === "js") value = (value as { value?: unknown } | null)?.value;

        const pageData = ["js","read_element","read_elements","page_text","fetch","network"].includes(canonical);
        const json = JSON.stringify(value ?? null, pageData ? protectedResult : undefined);

        if (json.length > MAX_STEP_RESULT_CHARS) throw new Error("Browser result too large; extract a smaller result");
        const handle = vm.newString(json);
        deferred.resolve(handle);
        handle.dispose();
        const fetchFailed = canonical === "fetch" && result && typeof result === "object" ? fetchFailureReason(result as FetchReply, params.method) : null;
        const read = readOf(canonical, value);
        emit(fetchFailed
          ? { ...step, phase: "end", result, error: `HTTP ${(result as FetchReply).status} (not ok)`, reason: fetchFailed, elapsedMs: Date.now() - started }
          : { ...step, phase: "end", result, read, elapsedMs: Date.now() - started });
      } catch (error) {
        const text = message(error);
        stop(error instanceof ProgramAssertError ? error : text);
        emit({ ...step, phase: "end", result: actualResult, error: text, elapsedMs: Date.now() - started });

        if (!isClosed()) {
          const handle = vm.newError(`${step.name}: ${text}`);
          deferred.reject(handle);
          handle.dispose();
        }
      } finally {
        pending.delete(deferred);

        if (deferred.alive) deferred.dispose();
        wakeSignal.wake();
      }
    });

    return deferred.handle;
  });

  vm.setProp(vm.global, "__browserCall", bridge);
  bridge.dispose();
  const consoleUsed = vm.newFunction("consoleUsed", () => { notes.add("console output is not captured; return what you need from the program."); });
  vm.setProp(vm.global, "__consoleUsed", consoleUsed);
  consoleUsed.dispose();

  function drainJobSlice(): boolean {
    const sliceStart = Date.now();

    for (;;) {
      guard();
      const jobs = vm.runtime.executePendingJobs(MICROTASK_BATCH);

      if (jobs.error) {
        const error = vm.dump(jobs.error);
        jobs.error.dispose();
        throw thrown(error);
      }

      if (jobs.value === 0 || !vm.runtime.hasPendingJob()) return true;
      const now = Date.now();

      // WHY: keep one 1s CPU budget across microtask batches so infinite Promise loops cannot bypass it, while yielding between long slices so AbortSignal still interrupts promptly.
      if (now >= cpuDeadline) throw stop(CPU_BUDGET_ERROR);
      if (now - sliceStart >= MICROTASK_YIELD_MS) return false;
    }
  }

  try {
    options.signal?.addEventListener("abort", onAbort, { once: true });
    cpuDeadline = Date.now() + CPU_MS;
    const bootstrap = vm.evalCode(`{
      const call=globalThis.__browserCall; delete globalThis.__browserCall;
      const consoleUsed=globalThis.__consoleUsed; delete globalThis.__consoleUsed;
      const itself={get(){return this.valueOf();}}, unwrapped=read=>read&&typeof read==='object'&&!('value' in read)?Object.defineProperty(read,'value',itself):read;
      for(const {prototype} of [String,Number,Boolean])Object.defineProperty(prototype,'value',itself);
      const log=()=>{consoleUsed();};
      globalThis.console=Object.freeze({log,info:log,warn:log,error:log,debug:log});
      const invoke=name=>async params=>JSON.parse(await call(name,JSON.stringify(params??{})));
      const js=async params=>{
        if(params && typeof params.code==='function')params={...params,code:'('+params.code.toString()+')()'};
        return unwrapped(JSON.parse(await call('js',JSON.stringify(params??{}))));
      };
      const b={};
      for(const name of ${JSON.stringify(FACADE)})b[name]=name==='js'?js:invoke(name);
      globalThis.browser=Object.freeze(b);
    }`);

    vm.unwrapResult(bootstrap).dispose();
    guard();
    cpuDeadline = Date.now() + CPU_MS;
    const source = programSource(options, vm);
    cpuDeadline = Date.now() + CPU_MS;
    const evaluated = vm.evalCode(source, "browser-program.js");

    if (evaluated.error) {
      const error = vm.dump(evaluated.error);
      evaluated.error.dispose();
      throw thrown(error);
    }

    program = evaluated.value;

    for (;;) {
      wakeSignal.reset();
      cpuDeadline = Date.now() + CPU_MS;
      // WHY: even awaiting an already resolved promise dispatches queued host actions before the unawaited-call check.
      while (!drainJobSlice()) await yieldTick();

      const state = vm.getPromiseState(program);

      if (state.type === "fulfilled") {
        try {
          if (pending.size) throw stop("Unawaited browser calls; await every operation. Remaining actions stopped");
          const value = vm.getString(state.value);

          if (value.length > 128_000) throw new Error("Program output too large; return a concise result");

          return { value: JSON.parse(value), steps, images, imageSources, notes: [...notes] };
        } finally { state.value.dispose(); }
      }

      if (state.type === "rejected") {
        const error = vm.dump(state.error);
        state.error.dispose();
        throw thrown(error);
      }

      await wakeSignal.wait(budget.deadline);
    }
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
    lifecycle = { phase: "closed", error: failure() };

    try { await chain; }
    finally {
      for (const deferred of pending) if (deferred.alive) deferred.dispose();
      program?.dispose();
      vm.dispose();
    }
  }
}

const ARRIVING_ACTIONS: ReadonlySet<string> = new Set(["click", "double_click", "press_key", "select_option", "fill"]);

const fieldsOf = (value: unknown): Record<string, unknown> | null => isFields(value) ? value : null;

function effectOf(canonical: string, result: unknown): Record<string, unknown> | null {
  const data = fieldsOf(result);

  if (!data || !ARRIVING_ACTIONS.has(canonical)) return null;

  return fieldsOf(canonical === "fill" ? fieldsOf(data.submit)?.effect : data.effect);
}

function arrivalOf(canonical: string, result: unknown): { url: string; readiness: string } | null {
  const data = canonical === "navigate" ? fieldsOf(result) : fieldsOf(effectOf(canonical, result)?.arrived);

  return data && typeof data.url === "string" && typeof data.readiness === "string" ? { url: data.url, readiness: data.readiness } : null;
}

function withArrivalText(canonical: string, value: unknown, text: string): unknown {
  if (canonical === "navigate") return { ...fieldsOf(value), text };
  const data = fieldsOf(value)!;
  const effect = effectOf(canonical, data)!;
  const arrived = { ...effect, arrived: { ...fieldsOf(effect.arrived), text } };

  return canonical === "fill" ? { ...data, submit: { ...fieldsOf(data.submit), effect: arrived } } : { ...data, effect: arrived };
}

function readOf(canonical: string, value: unknown): { url: string; text: string } | undefined {
  const page = canonical === "navigate" || canonical === "open_tab" || canonical === "snapshot" || (canonical === "siteMethod" && typeof fieldsOf(value)?.offset === "number" && ["observed", "partial"].includes(String(fieldsOf(value)?.status)))
    ? fieldsOf(value)
    : fieldsOf(effectOf(canonical, value)?.arrived);

  return page && typeof page.url === "string" && typeof page.text === "string" ? { url: page.url, text: page.text } : undefined;
}

function withoutLoadTimings({ quietMs: _quiet, retryMs: _retry, ...rest }: Record<string, unknown>): Record<string, unknown> {
  return rest;
}
