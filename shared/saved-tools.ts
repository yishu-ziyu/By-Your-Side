export const SAVED_TOOLS_KEY = "sideagent_saved_tools";

export const TOOL_PAGE_MESSAGE = "TOOL_PAGE";

export type SavedToolSurface = "captions" | "page";

export interface SavedToolCapabilities {
  pageSurface: SavedToolSurface;
  canJump: boolean;
}

export interface SavedTool {
  id: string;
  name: string;
  site: string;
  html: string;
  canSeek: boolean;
  pageSurface?: SavedToolSurface;
  canJump?: boolean;
}

export type ToolCaptionStatus = "ok" | "none" | "login" | "unavailable";

export interface ToolCaptionsReply { status: ToolCaptionStatus; message: string; title: string; language: string; automatic: boolean; cues: Array<{ start: number; end: number; text: string }> }

export type ToolPageRequest =
  | { type: typeof TOOL_PAGE_MESSAGE; action: "captions"; tabId: number; url: string; documentId: string }
  | { type: typeof TOOL_PAGE_MESSAGE; action: "seek"; tabId: number; url: string; documentId: string; seconds: number }
  | { type: typeof TOOL_PAGE_MESSAGE; action: "read"; tabId: number; url: string; documentId: string }
  | { type: typeof TOOL_PAGE_MESSAGE; action: "jump"; tabId: number; url: string; documentId: string; section: number };

export interface ToolPageSection { index: number; level: number; text: string }

export interface ToolPageContent { title: string; text: string; sections: ToolPageSection[] }

export const toolTouchesPage = (html: string): boolean => /bys\.page\.(seek|jump)/.test(html);

export function inferSavedToolCapabilities(html: string, surface?: SavedToolSurface): SavedToolCapabilities {
  const readsPage = /bys\.page\.read\b/.test(html);
  const jumpsPage = /bys\.page\.jump\b/.test(html);
  const readsCaptions = /bys\.page\.captions\b/.test(html);
  const seeksVideo = /bys\.page\.seek\b/.test(html);
  const pageSurface: SavedToolSurface = surface ?? ((readsPage || jumpsPage) && !readsCaptions && !seeksVideo ? "page" : "captions");
  const canJump = pageSurface === "page" ? jumpsPage : seeksVideo;

  return { pageSurface, canJump };
}

export function describeSavedToolCapabilities(
  tool: Pick<SavedTool, "html" | "canSeek" | "pageSurface" | "canJump">,
  style: "form" | "menu" = "form",
): string {
  const inferred = inferSavedToolCapabilities(tool.html, tool.pageSurface);
  const pageSurface = tool.pageSurface ?? inferred.pageSurface;
  const canJump = typeof tool.canJump === "boolean" ? tool.canJump : (tool.canSeek === true || inferred.canJump);

  if (pageSurface === "page") {
    const sep = style === "menu" ? "，" : "；";

    return canJump ? `读当前页面的文字${sep}你点一节时跳到那一节` : "读当前页面的文字";
  }

  if (!canJump) return "读当前视频的字幕";

  return style === "menu" ? "读当前视频的字幕，点一句让视频跳转" : "读当前视频的字幕；你点一句时让视频跳转";
}

export const appMarkup = (tool: Pick<SavedTool, "name" | "html">): string => `<app title="${tool.name.replace(/["<>]/g, "")}">${tool.html}</app>`;

export function siteOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);

    return ["http:", "https:"].includes(parsed.protocol) ? parsed.origin : null;
  } catch { return null; }
}

export function sanitizeSavedTools(raw: unknown): SavedTool[] {
  if (!Array.isArray(raw)) return [];

  return raw.flatMap((item): SavedTool[] => {
    const tool = item && typeof item === "object" ? item as Record<string, unknown> : null;

    if (!tool || typeof tool.id !== "string" || !tool.id || typeof tool.name !== "string" || !tool.name.trim() || tool.name.length > 80) return [];

    if (typeof tool.site !== "string" || siteOf(tool.site) !== tool.site || typeof tool.html !== "string" || !tool.html || tool.html.length > 60_000) return [];

    const rawSurface = tool.pageSurface === "captions" || tool.pageSurface === "page" ? tool.pageSurface : undefined;
    const inferred = inferSavedToolCapabilities(tool.html, rawSurface);
    const pageSurface = rawSurface ?? inferred.pageSurface;
    const canJump = typeof tool.canJump === "boolean" ? tool.canJump : (tool.canSeek === true || inferred.canJump);

    return [{ id: tool.id, name: tool.name, site: tool.site, html: tool.html, canSeek: tool.canSeek === true, pageSurface, canJump }];
  }).slice(0, 50);
}
