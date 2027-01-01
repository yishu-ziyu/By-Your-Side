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
  "video_keyframes",
  "screenshot",
  "observe_page",
  "consume_events",
  "dialog_info",
  "read_attachment",
  "answer_ui_guide",
  "field_history",
]);

export const readsOnly = (name: string): boolean => READ_TOOLS.has(name);

export const requiresControlGate = (name: string): boolean => !READ_TOOLS.has(name);

export function fetchWrites(params?: Record<string, unknown>): boolean {
  return String(params?.method ?? "GET").toUpperCase() === "POST" || typeof params?.body === "string" && params.body.length > 0;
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
