import { recordObservedDocument } from "../observation-document.js";
import { LEAD_SESSION_ID, type ToolContract } from "../../../../shared/protocol.js";
import { SENSITIVE_FIELD_NAME } from "../../../../shared/trace-sanitize.js";
import { assertNoPendingDialog } from "../page-events.js";
import { ensureDomOps } from "./page-call.js";
import { getWorkingTabId, resolveReadableTab } from "../state.js";

const MIN_LIMIT = 1;

const MAX_LIMIT = 200;

const DEFAULT_LIMIT = 60;

const MAX_OUTPUT_CHARS = 200_000;

type ReadElementsResult = ToolContract["read_elements"]["data"];

type ElementSummary = ReadElementsResult["elements"][number];

type ElementsPage = Pick<ReadElementsResult, "total" | "truncated" | "elements">;

type ElementsReply = { ok: true; data: ElementsPage } | { ok: false; error: string };

type ElementsRead = { data: ElementsPage; documentId?: string };

function readElementsInPage(selector: string, limit: number, sensitiveName: string): ElementsReply {
  try {
    let matches: NodeListOf<Element>;

    try { matches = document.querySelectorAll(selector); }
    catch { throw new Error(`无效的 CSS 选择器: ${selector}`); }

    const total = matches.length;
    const truncated = total > limit;
    const count = Math.min(total, limit);
    const uniqueIds = new Map<string, boolean>();
    const isUniqueId = (id: string): boolean => {
      const cached = uniqueIds.get(id);

      if (cached !== undefined) return cached;
      const ok = document.querySelectorAll(`#${CSS.escape(id)}`).length === 1;
      uniqueIds.set(id, ok);

      return ok;
    };

    const uniqueBody = document.body ? document.querySelectorAll("body").length === 1 : false;
    const childIndexCache = new WeakMap<Element, number>();
    const indexedParents = new WeakSet<Element>();
    const ancestorPathCache = new WeakMap<Element, string>();
    const scopeRoles = new Set(["form", "dialog", "region", "group", "row", "article", "section", "fieldset"]);
    const scopeLabelCache = new WeakMap<Element, string | null>();

    const nthIndex = (node: Element): number => {
      const parent = node.parentElement;

      if (!parent) return 1;
      if (!indexedParents.has(parent)) {
        indexedParents.add(parent);
        const kids = parent.children;

        for (let i = 0; i < kids.length; i += 1) childIndexCache.set(kids[i]!, i + 1);
      }

      return childIndexCache.get(node) ?? 1;
    };

    // WHY: an :nth-child chain anchored at a unique #id, unique body, or documentElement is unique by construction, avoiding O(limit * depth) document.querySelectorAll scans.
    const uniquePathFor = (el: Element): string => {
      const cached = ancestorPathCache.get(el);

      if (cached !== undefined) return cached;
      const id = el.getAttribute("id");

      if (id && isUniqueId(id)) {
        const path = `#${CSS.escape(id)}`;
        ancestorPathCache.set(el, path);

        return path;
      }

      if (el === document.body && uniqueBody) {
        ancestorPathCache.set(el, "body");

        return "body";
      }

      if (el === document.documentElement) {
        const rootTag = CSS.escape(el.tagName.toLowerCase());
        ancestorPathCache.set(el, rootTag);

        return rootTag;
      }

      const parent = el.parentElement;
      const tag = CSS.escape(el.tagName.toLowerCase());
      const seg = parent ? `${tag}:nth-child(${nthIndex(el)})` : tag;
      const path = parent ? `${uniquePathFor(parent)} > ${seg}` : seg;
      ancestorPathCache.set(el, path);

      return path;
    };

    const readScopeLabel = (scope: Element): string | null => {
      const cached = scopeLabelCache.get(scope);

      if (cached !== undefined) return cached;
      const role = scope.getAttribute?.("role") || scope.tagName?.toLowerCase();

      if (!scopeRoles.has(role)) {
        scopeLabelCache.set(scope, null);

        return null;
      }

      const labelledBy = scope.getAttribute?.("aria-labelledby");
      const name = scope.getAttribute?.("aria-label")
        || (labelledBy ? labelledBy.split(/\s+/).map(id => document.getElementById(id)?.textContent ?? "").join(" ") : "")
        || scope.querySelector?.(":scope > legend, :scope > h1, :scope > h2, :scope > h3")?.textContent;
      const label = name?.trim() ? `${role}: ${name.trim().slice(0, 180)}` : null;
      scopeLabelCache.set(scope, label);

      return label;
    };

    const readIframeSummary = (element: Element): { src?: string; frameTitle?: string; crossOrigin: boolean } => {
      const frame = element as HTMLIFrameElement;
      const hasSrcdoc = frame.hasAttribute("srcdoc");
      const rawSrc = frame.getAttribute("src")?.trim() ?? "";
      let src: string | undefined;
      let crossOrigin = false;

      if (hasSrcdoc) {
        src = "srcdoc";
      } else if (!rawSrc) {
        src = "about:blank";
      } else {
        try {
          const parsed = new URL(rawSrc, document.baseURI);
          if (parsed.protocol === "http:" || parsed.protocol === "https:") {
            src = `${parsed.origin}${parsed.pathname}`.slice(0, 240);
            if (parsed.origin !== location.origin) crossOrigin = true;
          } else if (parsed.protocol === "about:") {
            src = `about:${parsed.pathname}`.slice(0, 240);
          } else if (parsed.protocol === "blob:") {
            src = (parsed.origin && parsed.origin !== "null" ? `blob:${parsed.origin}` : "blob:").slice(0, 240);
          } else {
            src = parsed.protocol;
          }
        } catch {
          src = undefined;
        }
      }

      if (!crossOrigin) {
        try {
          const doc = frame.contentDocument;
          // WHY: Chromium returns null for cross-origin iframe.contentDocument instead of throwing; probing contentWindow.document detects cross-origin redirects and opaque sandboxed frames.
          if (!doc && frame.contentWindow) void frame.contentWindow.document;
        } catch {
          crossOrigin = true;
        }
      }

      const rawTitle = (frame.getAttribute("title") || frame.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim().slice(0, 120);
      const out: { src?: string; frameTitle?: string; crossOrigin: boolean } = { crossOrigin };
      if (src) out.src = src;
      if (rawTitle) out.frameTitle = rawTitle;
      return out;
    };

    const summarizeElement = (element: Element, index: number): ElementSummary => {
      const tagName = String(element.tagName || "").toLowerCase();
      const text = window.__sideagent!.dom!.readField.call(element, null, 0, sensitiveName)?.sensitive ? "" : String(element.textContent ?? "").trim().slice(0, 200);
      const style = getComputedStyle(element);
      const visible = element.getClientRects().length > 0 && style.visibility !== "hidden" && style.visibility !== "collapse" && style.display !== "none";
      const box = element.getBoundingClientRect();
      const rect = { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) };
      const scopeLabels: string[] = [];
      let scope = element.parentElement;

      for (let depth = 0; scope && depth < 8 && scopeLabels.length < 4; depth += 1, scope = scope.parentElement) {
        const label = readScopeLabel(scope);

        if (label) scopeLabels.push(label);
      }

      let target: string | undefined;

      if (element !== document.documentElement) {
        try {
          target = `loc=css:${uniquePathFor(element)}`;
        } catch {
          target = undefined;
        }
      }

      const summary: ElementSummary = {
        index, tagName, text, visible, rect,
        style: { backgroundColor: style.backgroundColor, color: style.color, outline: style.outline, border: style.border, textDecoration: style.textDecoration, fontWeight: style.fontWeight },
      };

      if (target) summary.target = target;

      if (scopeLabels.length) summary.scopeLabels = scopeLabels;

      if (tagName === "iframe") {
        const frame = readIframeSummary(element);
        if (frame.src !== undefined) summary.src = frame.src;
        if (frame.frameTitle !== undefined) summary.frameTitle = frame.frameTitle;
        summary.crossOrigin = frame.crossOrigin;
      }

      return summary;
    };

    const elements: ElementSummary[] = new Array<ElementSummary>(count);

    for (let index = 0; index < count; index += 1) {
      elements[index] = summarizeElement(matches[index]!, index);
    }

    return { ok: true, data: { total, truncated, elements } };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function parseSelector(raw: string): { css: string; normalized: string } {
  if (typeof raw !== "string" || !raw) throw new Error("selector 不能为空");

  if (raw.startsWith("@")) throw new Error("read_elements 不支持 @ref，请使用 loc=css: 或原生 CSS 选择器");

  if (raw.startsWith("loc=") && !raw.startsWith("loc=css:")) throw new Error("read_elements 只支持 loc=css: 或原生 CSS 选择器");
  const css = raw.startsWith("loc=css:") ? raw.slice("loc=css:".length) : raw;

  if (!css) throw new Error("CSS 选择器不能为空");

  return { css, normalized: `loc=css:${css}` };
}

function parseLimit(raw: number | undefined): number {
  if (raw === undefined) return DEFAULT_LIMIT;

  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < MIN_LIMIT || raw > MAX_LIMIT) {
    throw new Error(`limit 必须是 ${MIN_LIMIT}-${MAX_LIMIT} 之间的整数`);
  }

  return raw;
}

function assertBounded(data: ElementsPage): ElementsPage {
  if (JSON.stringify(data.elements).length > MAX_OUTPUT_CHARS) {
    throw new Error(`read_elements 输出超过安全上限 ${MAX_OUTPUT_CHARS} 字符，未返回部分内容；请缩小 selector 匹配范围或降低 limit`);
  }

  return data;
}

async function readInDocument(tabId: number, member: string, css: string, limit: number): Promise<{ data: ElementsPage; documentId?: string }> {
  await ensureDomOps(tabId);
  const results = await chrome.scripting.executeScript({
    injectImmediately: true,
    target: { tabId },
    world: "ISOLATED",
    func: readElementsInPage,
    args: [css, limit, SENSITIVE_FIELD_NAME.source],
  });

  const first = results[0] as (chrome.scripting.InjectionResult<ElementsReply> & { error?: unknown }) | undefined;

  if (!first) throw new Error("页面读取没有返回结果");

  const reply = first.result;

  if (!reply || typeof reply.ok !== "boolean") throw new Error("页面读取未返回结构化结果");

  if (!reply.ok) throw new Error(reply.error);
  const data = assertBounded(reply.data);

  if (first.documentId) recordObservedDocument(tabId, member, first.documentId);

  const read: ElementsRead = { data };

  if (first.documentId) read.documentId = first.documentId;

  return read;
}

export async function readElements(
  params: ToolContract["read_elements"]["params"],
  executionKey: string = LEAD_SESSION_ID,
): Promise<ReadElementsResult> {
  const { css, normalized } = parseSelector(params.selector);
  const limit = parseLimit(params.limit);
  const tabId = params.tabId ?? await getWorkingTabId(executionKey);

  if (tabId == null) throw new Error("当前执行成员没有工作标签页；请提供需要读取的 tabId");
  const tab = await resolveReadableTab(tabId, executionKey);

  if (tab.id == null) throw new Error(`标签页 ${tabId} 已关闭`);
  assertNoPendingDialog(tabId);
  const { data, documentId } = await readInDocument(tabId, executionKey, css, limit);

  const result: ReadElementsResult = { tabId, selector: normalized, ...data };

  if (documentId) result.documentId = documentId;

  return result;
}
