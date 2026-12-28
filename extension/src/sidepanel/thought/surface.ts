import DOMPurify from "dompurify";
import type { Choice } from "../../shared/thought.js";
import type { SceneEvent } from "./scene.js";

const base = `
:root{color-scheme:light dark;--ink:light-dark(#182233,#efeff1);--muted:light-dark(#576375,#b6bdc8);--paper:light-dark(#fafbfd,#212225);--line:light-dark(#d7dfe9,#444851);--subtle:light-dark(#eff3f9,#303238);--accent:light-dark(#264f9b,#a7c8ff);--warm:light-dark(#a2470e,#ffb574)}
*{box-sizing:border-box}html,body{margin:0;max-width:100%;overflow-wrap:anywhere;overscroll-behavior:contain;scrollbar-width:thin}
body{font:14px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;color:var(--ink);background:var(--paper);padding:3px;overflow-x:hidden}
main[data-view]{display:flow-root;width:100%;min-width:0}
:where(p,h1,h2,h3,figure){margin:0} :where(svg,img){max-width:100%}
:where(button,input,textarea,select){margin:0;font:inherit;color:inherit;accent-color:var(--accent);max-width:100%}
:where(button){border:0;background:var(--subtle);padding:6px 10px;border-radius:8px}
:where(button,[data-id],summary,select,[data-ref]){cursor:pointer}
:where([data-ref]){color:var(--accent);text-decoration:underline;text-underline-offset:3px}
:where([data-drag]){touch-action:none;cursor:grab;user-select:none}
:where([data-drag]):active{cursor:grabbing}
:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
@media(prefers-reduced-motion:reduce){*,*::after,*::before{animation:none!important;transition:none!important;scroll-behavior:auto!important}}
`;

// WHY: 保留仍在编辑和拖动的真实节点，避免每次反馈都把光标、输入法和指针捕获重置。
function patch(parent: Element, source: Element) {
  let live: ChildNode | null = parent.firstChild;
  for (const item of Array.from(source.childNodes)) {
    if (!live) {
      parent.append(item);
      continue;
    }
    const old = live;
    live = old.nextSibling;
    if (
      old.nodeName !== item.nodeName ||
      (old instanceof Element && item instanceof Element && old.namespaceURI !== item.namespaceURI)
    ) {
      old.replaceWith(item);
      continue;
    }
    if (!(item instanceof Element) || !(old instanceof Element)) {
      if (old.textContent !== item.textContent) old.textContent = item.textContent;
      continue;
    }
    if (old.getAttribute("data-id") !== item.getAttribute("data-id")) {
      old.replaceWith(item);
      continue;
    }
    for (const attr of Array.from(old.attributes)) {
      if (!item.hasAttribute(attr.name) && !(old instanceof HTMLDetailsElement && attr.name === "open"))
        old.removeAttribute(attr.name);
    }
    for (const attr of Array.from(item.attributes)) {
      if (old.getAttribute(attr.name) !== attr.value) old.setAttribute(attr.name, attr.value);
    }
    if (old instanceof HTMLTextAreaElement && document.activeElement === old) continue;
    patch(old, item);
    if (old instanceof HTMLInputElement && item instanceof HTMLInputElement) {
      if (item.hasAttribute("value") && old.value !== item.value && document.activeElement !== old) old.value = item.value;
      if (old.type === "checkbox" || old.type === "radio") old.checked = item.checked;
    }
  }
  while (live) {
    const next = live.nextSibling;
    live.remove();
    live = next;
  }
}

function clean(html: string) {
  const fragment = DOMPurify.sanitize("<div>" + html + "</div>", {
    RETURN_DOM_FRAGMENT: true,
    USE_PROFILES: { html: true, svg: true, svgFilters: true, mathMl: true },
    ALLOW_DATA_ATTR: true,
    FORBID_TAGS: [
      "script",
      "a",
      "form",
      "iframe",
      "object",
      "embed",
      "frame",
      "base",
      "link",
      "meta",
      "video",
      "audio",
      "image",
      "feImage",
      "img",
      "use",
      "foreignObject",
      "animate",
      "set",
      "template",
      "dialog",
      "portal",
      "source",
      "picture",
    ],
    FORBID_ATTR: [
      "href",
      "src",
      "srcset",
      "srcdoc",
      "xlink:href",
      "action",
      "formaction",
      "autofocus",
      "accesskey",
      "form",
      "download",
      "ping",
      "target",
      "contenteditable",
      "popover",
      "autoplay",
    ],
  });
  if (!fragment || fragment.querySelectorAll("*").length > 850) throw Error("invalid view");
  for (const el of fragment.querySelectorAll("[data-ref]")) {
    if (el.querySelector("button,input,select,textarea,[data-id],[data-drag]")) el.removeAttribute("data-ref");
  }
  fragment.querySelectorAll("input").forEach((field) => {
    if (["password", "file", "image", "submit"].includes(field.type)) field.remove();
    else field.autocomplete = "off";
  });
  for (const el of fragment.querySelectorAll("[data-id],[data-ref]")) {
    if (el.matches("button,textarea,input,select,summary,[data-drag],[data-hover],[data-focus]")) continue;
    if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "0");
    if (!el.hasAttribute("role")) el.setAttribute("role", "button");
  }
  for (const item of fragment.querySelectorAll("style,[style]")) {
    const css = item.localName === "style" ? item.textContent : item.getAttribute("style");
    if (/@import|@font-face|url\(\s*(?!#)/i.test(css ?? "")) {
      if (item.localName === "style") item.remove();
      else item.removeAttribute("style");
    }
  }
  const wrap = document.createElement("div");
  wrap.append(fragment);
  return wrap;
}

const selector = "[data-id],[data-drag],[data-ref],button,input,select,textarea,summary,[name],[role=button]";
function value(el: Element): Choice {
  if (el instanceof HTMLInputElement) {
    if (el.type === "checkbox") return el.checked;
    if ((el.type === "range" || el.type === "number") && Number.isFinite(el.valueAsNumber)) return el.valueAsNumber;
    return el.value;
  }
  if (el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) return el.value;
  return el.getAttribute("value") ?? el.getAttribute("data-value") ?? el.textContent?.trim().slice(0, 140) ?? "";
}

export function mountThoughtSurface() {
  const post = (miniApp: string, props: Record<string, unknown> = {}) => parent.postMessage({ miniApp, ...props }, "*");
  const host = document.createElement("main");
  host.dataset.view = "";
  const style = document.createElement("style");
  style.textContent = base;
  document.head.append(style);
  document.body.replaceChildren(host);
  let shown = false;
  let busyIME = false;
  let drag: Element | undefined;
  let lastMove = 0;
  const width = () => Math.round(host.getBoundingClientRect().width);
  function dispatch(type: string, el: Element, event?: PointerEvent) {
    const id = el.getAttribute("data-id") || el.getAttribute("name") || el.id || el.getAttribute("data-drag") || "";
    const action: SceneEvent = { type, id: id.slice(0, 96), width: width(), value: value(el) };
    if (event) {
      const r = el.getBoundingClientRect();
      const part = (n: number) => Math.max(0, Math.min(1, n));
      action.x = part((event.clientX - r.left) / Math.max(r.width, 1));
      action.y = part((event.clientY - r.top) / Math.max(r.height, 1));
    }
    post("interaction", { action });
  }
  host.addEventListener("compositionstart", () => {
    busyIME = true;
  });
  host.addEventListener("compositionend", (e) => {
    busyIME = false;
    if (e.target instanceof Element) dispatch("input", e.target);
  });
  host.addEventListener("keydown", (e) => {
    if (!e.isTrusted || e.isComposing || !(e.target instanceof Element)) return;
    const el = e.target;
    if ((e.key === "Enter" || e.key === " ") && el.matches('[role="button"]:not(button):not(input)')) {
      e.preventDefault();
      if (el.hasAttribute("data-ref")) post("locate", { id: Number(el.getAttribute("data-ref")) });
      else dispatch("click", el);
    }
  });
  function selection() {
    const picked = getSelection();
    const text = picked?.anchorNode && host.contains(picked.anchorNode) ? picked.toString().trim() : "";
    if (text && text.length <= 500) {
      post("selection", { text });
    }
  }
  host.addEventListener("mouseup", selection);
  host.addEventListener("keyup", selection);
  host.addEventListener("click", (e) => {
    const el = e.target instanceof Element ? e.target.closest(selector) : null;
    if (!el || !e.isTrusted || getSelection()?.isCollapsed === false) return;
    if (el.hasAttribute("data-ref")) {
      post("locate", { id: Number(el.getAttribute("data-ref")) });
      return;
    }
    if (el.closest("[data-drag]") || el.matches("input:not([type=button]),textarea,select,summary")) return;
    dispatch("click", el);
  });
  host.addEventListener("input", (e) => {
    if (e.target instanceof Element && !busyIME) dispatch("input", e.target);
  });
  for (const kind of ["focusin", "focusout", "pointerover", "pointerout"] as const) {
    const focus = kind.startsWith("focus");
    host.addEventListener(kind, (e) => {
      if (!(e.target instanceof Element)) return;
      const el = e.target.closest(focus ? "[data-focus]" : "[data-hover]");
      if (!el || ("relatedTarget" in e && e.relatedTarget instanceof Node && el.contains(e.relatedTarget))) return;
      dispatch(focus ? (kind === "focusin" ? "focus" : "blur") : kind === "pointerover" ? "enter" : "leave", el);
    });
  }
  host.addEventListener("pointerdown", (e) => {
    if (!e.isPrimary || e.button !== 0 || !(e.target instanceof Element)) return;
    drag = e.target.closest("[data-drag]") ?? undefined;
    if (!drag) return;
    host.setPointerCapture(e.pointerId);
    dispatch("down", drag, e);
  });
  host.addEventListener("pointermove", (e) => {
    if (!drag || !e.isPrimary || performance.now() - lastMove < 16) return;
    lastMove = performance.now();
    dispatch("move", drag, e);
  });
  for (const end of ["pointerup", "pointercancel"] as const)
    host.addEventListener(end, (e) => {
      if (drag && e.isPrimary) {
        dispatch("up", drag, e);
        drag = undefined;
      }
    });
  function measure() {
    const h = Math.ceil(document.body.getBoundingClientRect().height);
    post("height", { h });
  }
  new ResizeObserver(measure).observe(document.body);
  let lastWidth = width();
  window.addEventListener("resize", () => {
    const next = width();
    if (shown && next > 0 && Math.abs(next - lastWidth) > 18) {
      lastWidth = next;
      post("interaction", { action: { type: "resize", width: next } });
    }
  });
  window.addEventListener("message", (e) => {
    if (e.source !== parent || e.data?.kind !== "draw" || typeof e.data.html !== "string" || e.data.html.length > 65536) return;
    try {
      const fragment = clean(e.data.html);
      patch(host, fragment);
      measure();
      if (!shown) {
        lastWidth = width();
        if (!host.innerText.trim() && !host.querySelector("svg,button,input,textarea,select,[data-id],[data-drag]"))
          throw Error("blank");
        shown = true;
        post("mounted");
      }
    } catch {
      post("error");
    }
  });
  post("ready", { width: width() });
}
