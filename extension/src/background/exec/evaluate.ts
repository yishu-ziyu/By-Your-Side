import { sendCommand } from "../debugger.js";
import { LEAD_SESSION_ID } from "../../../../shared/protocol.js";
import { SENSITIVE_FIELD_NAME } from "../../../../shared/trace-sanitize.js";
import { readFieldInPage } from "../../shared/field-read-in-page.js";
import { resolveWorkingTab } from "../state.js";
import { oneLine } from "../util.js";
import { redactCredentialText, wrapPageContent } from "../../../../shared/untrusted.js";

interface CdpEvalResult {
  result?: { type?: string; value?: unknown; objectId?: string; subtype?: string; className?: string; description?: string };
  exceptionDetails?: { lineNumber: number; columnNumber: number; exception?: { description?: string } };
}

function invokeBareFunction(code: string): string {
  // WHY: only what follows the closing semicolon may be dropped; an address inside the code holds // too.
  const body = code.trim().replace(/;+\s*(\/\/[^\n]*)?$/, "");
  return /^(async\s+)?(\(\s*\)\s*=>|function\s*[\w$]*\s*\(\s*\))/.test(body) ? `(${body}\n)()` : code;
}

// WHY: Chrome refuses these plain lookups in a read-only run although they change nothing, and scripts that only read the page failed on them. The stand-ins are built from calls it does allow and run under the same refusal.
export const PLAIN_LOOKUPS = `(() => {
  Document.prototype.getElementById = function (id) { return this.querySelector("[id=" + JSON.stringify(String(id)) + "]"); };
  const { matches, closest } = Element.prototype, scoped = selector => String(selector).includes(":scope");
  Element.prototype.matches = function (selector) { return scoped(selector) ? matches.call(this, selector) : [...this.parentNode?.querySelectorAll(selector) ?? []].includes(this); };
  Element.prototype.closest = function (selector) {
    if (scoped(selector)) return closest.call(this, selector);
    let root = this, node = this;
    while (root.parentNode) root = root.parentNode;
    const hits = [...root.querySelectorAll(selector)];
    while (node && !hits.includes(node)) node = node.parentElement;
    return node;
  };
  String.prototype.matchAll = function (pattern) {
    const every = new RegExp(pattern, (pattern?.flags ?? "").replace("g", "") + "g"), text = String(this), hits = [];
    every.lastIndex = pattern?.lastIndex ?? 0;
    for (let hit; (hit = every.exec(text)); hits.push(hit)) if (!hit[0]) every.lastIndex += /[uv]/.test(every.flags) && text.codePointAt(every.lastIndex) > 0xffff ? 2 : 1;
    return hits.values();
  };
})()`;

const SHORT_SECRET = 4;

// WHY: a script may return anything a page holds, while snapshots and element reads hide what sits in password and code fields. Here the fields themselves read back masked, and longer contents are also taken out of the result, since they can come by other ways such as the page source.
const HIDE_SECRETS = `(() => {
  const read = ${readFieldInPage.toString()}, roots = [document], hidden = new Set(), secrets = [];
  for (const root of roots) for (const el of root.querySelectorAll("*")) {
    let inner = el.shadowRoot;
    try { inner ??= el.contentDocument; } catch {}
    if (inner) roots.push(inner);
    if (!el.matches("input,textarea,[contenteditable]") || !read.call(el, null, 0, ${JSON.stringify(SENSITIVE_FIELD_NAME.source)})?.sensitive) continue;
    hidden.add(el);
    secrets.push(el.value ?? el.innerText, el.defaultValue);
  }
  for (const { defaultView } of roots) for (const kind of defaultView ? [defaultView.HTMLInputElement, defaultView.HTMLTextAreaElement] : []) {
    const { get } = Object.getOwnPropertyDescriptor(kind.prototype, "value");
    Object.defineProperty(kind.prototype, "value", { get() { const value = get.call(this); return value && hidden.has(this) ? "<" + value.length + " chars>" : value; } });
  }
  const drawn = roots.slice(1).filter(root => root.host).reduce((sum, root) => sum + [...root.children].reduce((length, el) => length + (/^(STYLE|SCRIPT|TEMPLATE)$/.test(el.tagName) ? 0 : el.textContent.trim().length), 0), 0);
  return { secrets: secrets.filter(secret => secret?.length >= ${SHORT_SECRET}), inComponents: drawn > 300 && drawn > (document.body?.innerText.trim().length ?? 0) };
})()`;

const IN_COMPONENTS = "Most of this page is drawn inside web components: document.querySelector and innerText do not reach it, so an empty result does not mean the page failed to load. Read it with snapshot or read_element.";

async function readContext(tabId: number): Promise<{ contextId: number; secrets: string[]; inComponents: boolean }> {
  const tree = await sendCommand<{ frameTree?: { frame?: { id?: unknown } } }>(tabId, "Page.getFrameTree", {}, undefined, 5_000);
  const frameId = tree.frameTree?.frame?.id;
  if (typeof frameId !== "string" || !frameId) throw refused("无法确认读取文档。");
  const world = await sendCommand<{ executionContextId?: unknown }>(tabId, "Page.createIsolatedWorld", {
    frameId, worldName: `sideagent-readonly-${crypto.randomUUID()}`,
  }, undefined, 5_000);
  const contextId = world.executionContextId;
  if (typeof contextId !== "number" || !Number.isInteger(contextId)) throw refused("无法建立隔离只读环境。");
  const found = await sendCommand<{ result?: { value?: { secrets?: unknown; inComponents?: unknown } } }>(tabId, "Runtime.evaluate", { expression: `(() => { const page = ${HIDE_SECRETS}; ${PLAIN_LOOKUPS}; return page; })()`, contextId, returnByValue: true }, undefined, 5_000);
  const page = found.result?.value;
  if (!Array.isArray(page?.secrets)) throw refused("没能确认页面上哪些内容要保密。");
  return { contextId, secrets: page.secrets as string[], inComponents: page.inComponents === true };
}

const READ_ONLY_MESSAGE = "JS 只允许读取页面和计算数据；点击、填写、导航和请求请使用对应的专用工具。";

function refused(detail: string): Error {
  return Object.assign(new Error(`${detail} ${READ_ONLY_MESSAGE}`), { executionFact: "not_executed" as const });
}

function readFailure(details: NonNullable<CdpEvalResult["exceptionDetails"]>, secrets: readonly string[]): string {
  if (details.exception?.description?.startsWith("EvalError: Possible side-effect")) return `脚本无法作为只读表达式执行：浏览器判定这个调用可能改动页面（例如 localStorage.getItem、localStorage.key、canvas 的 getImageData），换写法也会被拒绝。不要再试这个调用，改用 snapshot、read_element 或 screenshot 获取信息。${READ_ONLY_MESSAGE}`;
  const raw = withoutSecrets(details.exception?.description ?? "", secrets).split(/\n\s+at /)[0]!;
  // WHY: messages quote pieces of what a script read, and a piece of a secret matches none of them; on such a page the quotes are left out.
  const what = oneLine(secrets.length ? raw.replace(/(["'`])[\s\S]*?\1/g, "$1…$1") : raw).slice(0, 200);

  return `脚本读取时出错，没有拿到结果：${what ? wrapPageContent(redactCredentialText(what)) : "没有说明原因"}（第 ${details.lineNumber + 1} 行第 ${details.columnNumber + 1} 列）。`;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw refused("无法安全读取脚本返回值。");
  return value as Record<string, unknown>;
}

function withoutSecrets(text: string, secrets: readonly string[]): string {
  return secrets.reduce((out, secret) => out.replaceAll(secret, `<${secret.length} chars>`), text);
}

async function readData(tabId: number, remote: unknown, secrets: readonly string[]): Promise<unknown> {
  const ancestors = new Set<string>();
  let count = 0;
  let chars = 0;
  const read = async (raw: unknown, depth: number): Promise<unknown> => {
    const value = object(raw);
    if (++count > 10_000 || depth > 16) throw refused("脚本返回值过大或层级过深，请返回较少数据。");
    if (value.type === "undefined") return undefined;
    if (value.type === "string" && typeof value.value === "string") {
      chars += value.value.length;
      if (chars > 1_000_000) throw refused("脚本返回文本过大，请分段读取。");
      return withoutSecrets(value.value, secrets);
    }
    if (value.type === "boolean" && typeof value.value === "boolean") return value.value;
    if (value.type === "number") {
      if (typeof value.value === "number") return secrets.includes(String(value.value)) ? `<${String(value.value).length} chars>` : value.value;
      if (value.unserializableValue === "NaN") return NaN;
      if (value.unserializableValue === "Infinity") return Infinity;
      if (value.unserializableValue === "-Infinity") return -Infinity;
      if (value.unserializableValue === "-0") return -0;
    }
    if (value.type === "object" && value.subtype === "null") return null;
    const array = value.type === "object" && value.subtype === "array";
    const plain = value.type === "object" && value.subtype === undefined && value.className === "Object";
    if ((!array && !plain) || typeof value.objectId !== "string") throw refused("返回值只能是普通数据；不能返回函数、访问器、Proxy、Promise 或网页对象，请提取具体字段。");
    const id = value.objectId;
    if (ancestors.has(id)) throw refused("脚本返回值含循环引用，请提取具体字段。");
    ancestors.add(id);
    try {
      const properties = await sendCommand<{ result?: unknown; exceptionDetails?: unknown }>(tabId, "Runtime.getProperties", {
        objectId: id, ownProperties: true, generatePreview: false,
      }, undefined, 5_000);
      if (properties.exceptionDetails || !Array.isArray(properties.result)) throw refused("无法安全读取返回对象的自有数据字段。");
      const out: Record<string, unknown> | unknown[] = array ? [] : Object.create(null);
      for (const rawProperty of properties.result) {
        const property = object(rawProperty);
        if (typeof property.name !== "string" || property.symbol !== undefined || !("value" in property) || property.get !== undefined || property.set !== undefined) throw refused("返回对象包含访问器或无法核对的字段，请提取普通数据。");
        if (array && property.name === "length") {
          const length = object(property.value).value;
          if (typeof length !== "number" || !Number.isInteger(length) || length < 0 || length > 10_000) throw refused("返回数组过大，请分段读取。");
          (out as unknown[]).length = length;
          continue;
        }
        if (property.enumerable !== true) continue;
        if (array && !/^(0|[1-9]\d*)$/.test(property.name)) throw refused("返回数组包含额外字段，请改用普通对象。");
        const item = await read(property.value, depth + 1);
        Object.defineProperty(out, property.name, { value: item, enumerable: true, writable: true, configurable: true });
      }
      return out;
    } finally { ancestors.delete(id); }
  };
  return read(remote, 0);
}

export async function evaluateJs(
  params: { code: string; tabId?: number },
  sessionId: string = LEAD_SESSION_ID,
  beforeExecute?: (() => Promise<void>) & { checkNow?: () => void },
): Promise<{ value: unknown; note?: string }> {
  const tab = await resolveWorkingTab(params.tabId, sessionId);
  if (tab.id == null) throw refused("工作标签页无效。");
  const tabId = tab.id;
  const major = Number(/Chrome\/(\d+)/.exec(navigator.userAgent)?.[1]);
  if (!Number.isInteger(major) || major < 155) throw refused("当前浏览器无法安全执行只读 JS，请升级 Chrome 155 或更新版本；现在可使用 snapshot 和 read_element 读取页面。");
  const code = invokeBareFunction(params.code);
  const { contextId, secrets, inComponents } = await readContext(tabId);
  const objectGroup = `sideagent-read-${crypto.randomUUID()}`;
  try {
    const run = (expression: string) => sendCommand<CdpEvalResult>(tabId, "Runtime.evaluate", {
      expression,
      contextId,
      throwOnSideEffect: true,
      returnByValue: false,
      generatePreview: false,
      awaitPromise: false,
      disableBreaks: true,
      timeout: 3_000,
      objectGroup,
    }, beforeExecute, 8_000);
    const first = await run(code);
    // WHY: a function body is what programs often send; nothing in it has run when it is refused for its return.
    const result = first.exceptionDetails?.exception?.description?.startsWith("SyntaxError: Illegal return") ? await run(`(() => {${code}\n})()`) : first;
    if (result.exceptionDetails) throw Object.assign(new Error(readFailure(result.exceptionDetails, secrets)), { executionFact: "not_executed" as const });
    return { value: await readData(tabId, result.result, secrets), ...(inComponents ? { note: IN_COMPONENTS } : {}) };
  } finally {
    await sendCommand(tabId, "Runtime.releaseObjectGroup", { objectGroup }, undefined, 1_000).catch(error => { console.warn("[readonly-js] releaseObjectGroup failed:", oneLine(error)); });
  }
}
