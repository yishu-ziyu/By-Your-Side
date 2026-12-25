import type { ToolName } from "./protocol.js";

export const WRITE_TOOLS = [
  "tab_ownership",
  "page_translation",
  "open_tab",
  "switch_tab",
  "close_tab",
  "navigate",
  "click",
  "double_click",
  "hover",
  "fill",
  "type_text",
  "press_key",
  "scroll",
  "mark",
  "clear_marks",
  "page_skim",
  "page_transform",
  "arm_event",
  "wait_event",
  "disarm_event",
  "accept_dialog",
  "dismiss_dialog",
  "download_url",
  "select_option",
  "upload_file",
] as const satisfies readonly ToolName[];

export const WRITE_TOOL_SET: ReadonlySet<ToolName> = new Set(WRITE_TOOLS);

export function isWriteTool(name: string): name is ToolName {
  return WRITE_TOOL_SET.has(name as ToolName);
}

type EffectClass = "read" | "write" | "unknown";

interface EffectDecision {
  class: EffectClass;
  requiresControlGate: boolean;
}

const READ_TOOLS = new Set([
  "js",
  "snapshot",
  "page_text",
  "read_element",
  "read_elements",
  "list_tabs",
  "get_active_tab",
  "network",
  "video_captions",
  "screenshot",
  "observe_page",
  "consume_events",
  "dialog_info",
  "read_attachment",
  "answer_ui_guide",
]);

function methodOf(params?: Record<string, unknown>): string {
  return String(params?.method ?? "GET").toUpperCase();
}

function hasBody(params?: Record<string, unknown>): boolean {
  return typeof params?.body === "string" && params.body.length > 0;
}

export function classifyToolEffect(name: string, params?: Record<string, unknown>): EffectDecision {
  if (name === "fetch") {
    const method = methodOf(params);

    if (method === "POST" || hasBody(params)) {
      return {
        class: "write",
        requiresControlGate: true,
      };
    }

    return {
      class: "unknown",
      requiresControlGate: true,
    };
  }

  if (name === "cdp") {
    return {
      class: "write",
      requiresControlGate: true,
    };
  }

  if (name === "upload_file") {
    return {
      class: "write",
      requiresControlGate: true,
    };
  }

  if (name === "accept_dialog" || name === "dismiss_dialog") {
    return {
      class: "write",
      requiresControlGate: true,
    };
  }

  if (name === "press_key") {
    return {
      class: "write",
      requiresControlGate: true,
    };
  }

  if (READ_TOOLS.has(name)) {
    return {
      class: "read",
      requiresControlGate: false,
    };
  }

  return {
    class: "unknown",
    requiresControlGate: true,
  };
}

export function requiresControlGate(name: string, params?: Record<string, unknown>): boolean {
  return classifyToolEffect(name, params).requiresControlGate;
}

export const HOST_PAGE_PROBES = {
  documentState: "({readyState:document.readyState,href:location.href,timeOrigin:performance.timeOrigin})",
  pageInfo: "({href:location.href,title:document.title,readyState:document.readyState,viewport:{width:innerWidth,height:innerHeight},scroll:{x:Math.round(scrollX),y:Math.round(scrollY)},timeOrigin:performance.timeOrigin})",
} as const;

const HOST_PAGE_PROBE_CODES: ReadonlySet<string> = new Set(Object.values(HOST_PAGE_PROBES));

export function isHostPageProbe(name: string, params?: { readonly code?: unknown }): boolean {
  if (name !== "js") return false;
  return HOST_PAGE_PROBE_CODES.has(String(params?.code));
}

export const USER_WAIT_ABORTED_RESULT_TEXT = "用户停下了任务或接管了页面：这一步教学已经结束，圈和光标都收起了。工具没有替用户点任何东西。";

const ABORTABLE_USER_WAIT_TOOLS: ReadonlySet<string> = new Set(["guide_step"]);

export function isAbortableUserWaitTool(name: string): boolean {
  return ABORTABLE_USER_WAIT_TOOLS.has(name);
}
