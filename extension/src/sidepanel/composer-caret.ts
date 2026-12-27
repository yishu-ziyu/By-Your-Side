type MeasurableInput = HTMLTextAreaElement & {
  createValueRange(start: number, end: number): { getBoundingClientRect(): DOMRect; disconnect(): void };
};

type Position = { x: number; y: number; scroll: number; width: number; offset: number };
type Cause = "layout" | "pointer" | "key" | "edit";

export function caretMotion(from: Position | undefined, to: Position, cause: Cause, editGap: number) {
  if (!from || cause === "layout" || from.scroll !== to.scroll || from.width !== to.width
    || Math.abs(from.y - to.y) >= 0.5 || Math.abs(from.x - to.x) < 1) return "snap";
  const delta = to.offset - from.offset;
  if (cause === "edit" && editGap < 120 && delta !== 0 && Math.abs(delta) <= 2) return "snap";
  if (cause === "key" || (cause === "edit" && delta < 0)) return "trail";
  return "glide";
}

function bounds(input: MeasurableInput, start: number, end = start): DOMRect {
  const range = input.createValueRange(start, end);
  try { return range.getBoundingClientRect(); }
  finally { range.disconnect(); }
}

function locate(input: MeasurableInput): Position | undefined {
  const offset = input.selectionStart, text = input.value;
  const width = input.clientWidth, scroll = input.scrollTop;
  if (!width || input.selectionEnd !== offset) return;
  let x: number, y: number;
  // WHY: 空行没有字形。末尾换行的折叠范围可能仍指着上一行的最后一个字。
  if ((!offset || text[offset - 1] === "\n") && (offset === text.length || text[offset] === "\n")) {
    if (offset && offset !== text.length) return;
    const style = getComputedStyle(input);
    x = parseFloat(style.paddingLeft);
    const half = parseFloat(style.lineHeight) / 2;
    y = (offset ? input.scrollHeight - half : half) - scroll;
  } else {
    const box = input.getBoundingClientRect(), r = bounds(input, offset);
    if (!r.height || r.width) return;
    // WHY: 自动折行处同一个下标可能落在上行末尾或下行开头。只有浏览器知道用户点了哪一处。
    if (offset && offset < text.length && text[offset] !== "\n") {
      const next = bounds(input, offset, offset + 1);
      if (next.top >= r.bottom || next.bottom <= r.top) return;
    }
    x = r.left - box.left;
    y = r.top - box.top + r.height / 2;
  }
  if (x < 0 || x > width || y < 0 || y > input.clientHeight) return;
  // WHY: 行内居中，字尾向外留一点空隙，避免粗光标盖住末字的笔画。
  const atEnd = offset === text.length || text[offset] === "\n";
  const left = atEnd && x > 1 ? x + 1 : x - 1.25;
  return { x: Math.max(0.5, Math.min(left, width - 2.5)), y, scroll, width, offset };
}

function caretLayer(input: HTMLTextAreaElement) {
  const layer = document.createElement("div"), trail = document.createElement("span"), bar = document.createElement("span");
  layer.className = "composer-caret-layer";
  layer.setAttribute("aria-hidden", "true");
  layer.hidden = true;
  trail.className = "composer-caret-trail";
  bar.className = "composer-caret";
  layer.append(trail, bar);
  input.after(layer);

  const blink = bar.animate([
    { opacity: 1 }, { opacity: 1, offset: 0.4, easing: "ease-in-out" },
    { opacity: 0.3, offset: 0.5 }, { opacity: 0.3, offset: 0.9, easing: "ease-in-out" }, { opacity: 1 },
  ], { duration: 1200, iterations: 8000 / 1200 });
  const fade = trail.animate([{ opacity: 0.6, scale: "1 1" }, { opacity: 0, scale: "0 1" }],
    { duration: 180, easing: getComputedStyle(input).getPropertyValue("--e-caret").trim() || "ease-out" });
  blink.cancel();
  fade.cancel();
  let lastTrail = -Infinity;

  function hide() {
    layer.hidden = true;
    blink.cancel();
    fade.cancel();
    lastTrail = -Infinity;
  }

  function paint(from: Position | undefined, to: Position, motion: ReturnType<typeof caretMotion>) {
    layer.hidden = false;
    bar.classList.toggle("gliding", motion === "glide");
    bar.style.translate = `${to.x}px ${to.y}px`;
    blink.currentTime = 0;
    blink.play();
    if (!from || motion === "snap") { fade.cancel(); return; }
    const now = performance.now(), width = Math.min(96, Math.abs(to.x - from.x));
    if (width < 2 || now - lastTrail < 32) return;
    lastTrail = now;
    const left = to.x < from.x;
    trail.classList.toggle("leftward", left);
    trail.style.width = `${width}px`;
    trail.style.translate = `${left ? to.x : to.x - width}px ${to.y}px`;
    fade.currentTime = 0;
    fade.play();
  }
  return { paint, hide };
}

export function mountComposerCaret(input: HTMLTextAreaElement): () => void {
  if (!("createValueRange" in input) || !CSS.supports("width", "anchor-size(width)")) return () => {};
  const native = matchMedia("(prefers-reduced-motion: reduce), (forced-colors: active)");
  const layer = caretLayer(input);
  let previous: Position | undefined;
  let pending: Cause = "layout", frame = 0, lastEdit = -Infinity, editGap = Infinity;

  function reset() {
    cancelAnimationFrame(frame);
    frame = 0;
    previous = undefined;
    pending = "layout";
    lastEdit = -Infinity;
    layer.hide();
  }
  function render() {
    frame = 0;
    const cause = pending;
    pending = "layout";
    if (native.matches || document.activeElement !== input || !document.hasFocus() || input.readOnly) return reset();
    let point;
    try { point = locate(input as MeasurableInput); }
    catch { return reset(); }
    if (!point) return reset();
    if (previous && point.x === previous.x && point.y === previous.y && point.offset === previous.offset && cause === "layout") return;
    layer.paint(previous, point, caretMotion(previous, point, cause, editGap));
    previous = point;
  }
  function schedule() {
    if (!frame && document.activeElement === input) frame = requestAnimationFrame(render);
  }
  input.addEventListener("input", event => {
    const now = performance.now();
    editGap = now - lastEdit;
    pending = event instanceof InputEvent && event.isTrusted ? "edit" : "layout";
    lastEdit = pending === "edit" ? now : -Infinity;
    schedule();
  });
  input.addEventListener("pointerdown", () => { pending = "pointer"; schedule(); });
  input.addEventListener("keydown", event => {
    if (event.key.startsWith("Arrow") || event.key === "Home" || event.key === "End") { pending = "key"; schedule(); }
  });
  input.addEventListener("selectionchange", schedule);
  input.addEventListener("scroll", schedule);
  input.addEventListener("focus", schedule);
  input.addEventListener("blur", reset);
  window.addEventListener("focus", schedule);
  window.addEventListener("blur", reset);
  native.addEventListener("change", schedule);
  schedule();
  return schedule;
}
