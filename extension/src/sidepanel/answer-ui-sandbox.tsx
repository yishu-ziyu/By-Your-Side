import { Renderer, type ActionEvent, type OpenUIError } from "@openuidev/react-lang";
import { createRoot } from "react-dom/client";
import { runLibraryAction } from "../vendor/openui/lib/actions";
import { library } from "../vendor/openui/lib/library";

let localView=false;
type Program = { thought?:boolean; html: string; state?: string | null; maxHeight?: number; streaming?: boolean };

const post = (kind: string, data: Record<string, unknown> = {}) => parent.postMessage({ miniApp: kind, ...data }, "*");

const CONTEXT_MAX = 2000;

function valueText(value: unknown): string {
  const inner = value && typeof value === "object" && "value" in value ? (value as { value: unknown }).value : value;

  return typeof inner === "string" ? inner : JSON.stringify(inner);
}

function sendText(event: ActionEvent): string {
  const context = event.params.context;
  const entries = Object.entries({ ...(event.formState ?? {}), ...(context === undefined ? {} : { context }) });
  const detail = entries.map(([name, value]) => `${name.replace(/^\$/, "")}：${valueText(value)}`).join("；").slice(0, CONTEXT_MAX);

  return detail ? `${event.humanFriendlyMessage}（当前 ${detail}）` : event.humanFriendlyMessage;
}

function onAction(event: ActionEvent): void {
  if(localView)return;
  if (event.type === "continue_conversation") post("send", { text: sendText(event) });
  else if (event.type === "open_url") post("open", { url: event.params.url });
  else void runLibraryAction(event);
}

let failed = false;

function onError(errors: OpenUIError[]): void {
  const first = errors.find((error) => (error as { severity?: string }).severity !== "warning");

  if (!first || failed) return;
  failed = true;
  post("error", { message: String(first.message).slice(0, 300) });
}

function parseState(state: string | null): Record<string, unknown> | undefined {
  try {
    return state === null ? undefined : JSON.parse(state) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function saveState(state: Record<string, unknown>): void {
  const text = JSON.stringify(state);

  if (text.length <= 50_000) post("save", { state: text });
}

function watchHeight(maxHeight: number): void {
  const height = () => {
    const h = Math.ceil(document.body.getBoundingClientRect().height);

    document.documentElement.style.overflowY = h <= maxHeight ? "hidden" : "auto";
    post("height", { h });
  };

  new ResizeObserver(height).observe(document.body);
  height();
}

function followTheme(): void {
  const dark = matchMedia("(prefers-color-scheme: dark)");
  const apply = () => document.documentElement.setAttribute("data-openui-theme", dark.matches ? "dark" : "light");

  apply();
  dark.addEventListener("change", apply);
}

type Surface = { phase: "empty" } | { phase: "streaming" | "complete"; root: ReturnType<typeof createRoot> };
let surface: Surface = { phase: "empty" };
let initialState: Record<string, unknown> | undefined;

addEventListener("message", (event: MessageEvent<Program>) => {
  if (event.source !== parent || typeof event.data?.html !== "string") return;
  if (surface.phase === "complete") return;
  const first = surface.phase === "empty";
  const streaming = event.data.streaming === true;
  if (first) {
    localView=event.data.thought===true;
    if(localView){
      const el=document.createElement("style");
      el.textContent="body{margin:0;padding:3px 3px 5px;overscroll-behavior:contain}#root{--iui-font:-apple-system,BlinkMacSystemFont,system-ui,sans-serif;overflow-wrap:anywhere}#root .iui-card{padding:12px;min-width:0}#root .iui-badge{white-space:normal;overflow-wrap:anywhere;max-width:100%;height:auto;border-radius:8px}#root .iui-row{flex-wrap:wrap}#root .iui-radio-pills{flex-wrap:wrap}#root .iui-title{overflow-wrap:anywhere}#root select{width:100%}#root .iui-radio-group{gap:5px}#root .iui-text{font-size:14px;line-height:1.55}#root .iui-caption{line-height:1.55}#root a{pointer-events:none}#root .iui-title{line-height:1.4}#root .iui-col{max-width:100%}";
      document.head.appendChild(el);
    }
    initialState = parseState(event.data.state ?? null);
    followTheme();
    surface = { phase: "streaming", root: createRoot(document.getElementById("root")!) };
  }
  surface.phase = streaming ? "streaming" : "complete";
  surface.root.render(<Renderer response={event.data.html} isStreaming={streaming} library={library} onAction={onAction} onError={onError} onStateUpdate={saveState} initialState={initialState} />);
  if (first) watchHeight(event.data.maxHeight ?? 720);
  if(localView)requestAnimationFrame(()=>requestAnimationFrame(()=>{
    const ok=document.querySelector("#root input,#root select,#root button,#root [role=radio],#root [role=slider],#root [role=combobox]");
    if(!failed)post(ok?"mounted":"error");
  }));
});

// WHY: 浏览器在布局来不及跟上时会报这条，界面其实正常；当成出错会让用户看到假的故障。
const BENIGN_ERROR = /^ResizeObserver loop/;

// WHY: 写到一半的程序里组件参数常常还不全，那时候报的错等写完会消失。
addEventListener("error", (event) => { if (!failed && surface.phase !== "streaming" && !BENIGN_ERROR.test(event.message)) { failed = true; post("error", { message: String(event.message).slice(0, 300) }); } });

// WHY: 沙箱不许弹窗，链接点了没反应；只能交给侧栏开标签页，由侧栏查用户是否真的点了。
document.addEventListener("click", (event) => {
  const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;

  if (!link) return;
  event.preventDefault();
  if(!localView)post("open", { url: link.href });
}, true);

// WHY: the parent treats later loads as navigation. Announce readiness only once the initial document has loaded.
window.addEventListener("load", () => post("ready"), { once: true });
