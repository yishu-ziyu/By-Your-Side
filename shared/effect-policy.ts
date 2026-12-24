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
  reason: string;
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
  "describe_target",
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
        reason: "fetch POST（或带 body）可能改变服务端状态，不能当只读。",
      };
    }

    return {
      class: "unknown",
      requiresControlGate: true,
      reason: "GET 名字不能证明业务无副作用；带着登录态的请求仍走控制闸门。",
    };
  }

  if (name === "cdp") {
    return {
      class: "write",
      requiresControlGate: true,
      reason: "通用 CDP escape hatch 是 power tool：不做 read/write 分类，全部按写操作走控制闸门。",
    };
  }

  if (name === "upload_file") {
    return {
      class: "write",
      requiresControlGate: true,
      reason: "文件上传改变页面状态，按写操作处理。",
    };
  }

  if (name === "accept_dialog" || name === "dismiss_dialog") {
    return {
      class: "write",
      requiresControlGate: true,
      reason: "处理网页 JS dialog 会解除页面阻塞并可能继续业务流，按写操作处理；不等于危险业务授权。",
    };
  }

  if (name === "press_key") {
    const key = String(params?.key ?? params?.keys ?? "").toLowerCase();
    const submits = key === "enter" || key === "return" || key.includes("enter");

    return {
      class: submits ? "write" : "write",
      requiresControlGate: true,
      reason: submits ? "回车/提交可能提交表单。" : "键盘输入按写操作处理。",
    };
  }

  if (READ_TOOLS.has(name)) {
    return {
      class: "read",
      requiresControlGate: false,
      reason: "声明式只读。",
    };
  }

  return {
    class: "unknown",
    requiresControlGate: true,
    reason: `未知工具 ${name}，按有副作用处理。`,
  };
}

export function requiresControlGate(name: string, params?: Record<string, unknown>): boolean {
  return classifyToolEffect(name, params).requiresControlGate;
}

export const HOST_PAGE_PROBES = {
  documentState: "({readyState:document.readyState,href:location.href,timeOrigin:performance.timeOrigin})",
  pageInfo: "({href:location.href,title:document.title,readyState:document.readyState,viewport:{width:innerWidth,height:innerHeight},scroll:{x:Math.round(scrollX),y:Math.round(scrollY)},timeOrigin:performance.timeOrigin})",
} as const;

export type HostPageProbeName = keyof typeof HOST_PAGE_PROBES;

const HOST_PAGE_PROBE_CODES: ReadonlySet<string> = new Set(Object.values(HOST_PAGE_PROBES));

export function isHostPageProbe(name: string, params?: { readonly code?: unknown; readonly hostProbe?: unknown }): boolean {
  if (name !== "js") return false;
  if (params?.hostProbe !== undefined) {
    if (typeof params.hostProbe !== "string" || !Object.hasOwn(HOST_PAGE_PROBES, params.hostProbe)) return false;
    const expected = HOST_PAGE_PROBES[params.hostProbe as HostPageProbeName];
    return params.code === undefined || params.code === expected;
  }
  return HOST_PAGE_PROBE_CODES.has(String(params?.code));
}

export const USER_WAIT_ABORTED_RESULT_TEXT = "用户停下了任务或接管了页面：这一步教学已经结束，圈和光标都收起了。工具没有替用户点任何东西。";

const ABORTABLE_USER_WAIT_TOOLS: ReadonlySet<string> = new Set(["guide_step"]);

export function isAbortableUserWaitTool(name: string): boolean {
  return ABORTABLE_USER_WAIT_TOOLS.has(name);
}
