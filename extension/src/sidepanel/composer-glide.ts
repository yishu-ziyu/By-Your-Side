import { reducedMotion } from "./branch-graph.js";

const MIN_MOVE_PX = 2;

function translateY(el: HTMLElement): number {
  const t = getComputedStyle(el).transform;
  return t && t !== "none" ? new DOMMatrixReadOnly(t).m42 : 0;
}

export function mountComposerGlide(app: HTMLElement, dock: HTMLElement, starter: HTMLElement, watch: HTMLElement[]): void {
  let lastBottom = dock.getBoundingClientRect().bottom;
  let lastStarter: DOMRect | null = null;
  let motion: { phase: "initial" | "arming" | "ready" } | { phase: "moving"; animation: Animation } = { phase: "initial" };
  let settleRaf = 0;
  const cancelSettle = () => {
    if (!settleRaf) return;
    cancelAnimationFrame(settleRaf);
    settleRaf = 0;
  };
  const stopMotion = () => {
    if (motion.phase === "moving") { motion.animation.cancel(); motion = { phase: "ready" }; }
  };
  const viewport = () => `${innerWidth}x${innerHeight}`;
  let lastViewport = viewport();
  const arm = () => {
    if (motion.phase !== "initial" || !app.classList.contains("starter-ready")) return;
    motion = { phase: "arming" };
    requestAnimationFrame(() => requestAnimationFrame(() => { motion = { phase: "ready" }; remember(); }));
  };

  const starterShown = () => getComputedStyle(starter).display !== "none";

  const remember = () => {
    lastViewport = viewport();
    if (motion.phase === "moving") return;
    lastBottom = dock.getBoundingClientRect().bottom;
    if (!app.classList.contains("starter-leaving")) lastStarter = starterShown() ? starter.getBoundingClientRect() : null;
  };

  const onResize = () => {
    // WHY: 布局变更已排队待下一帧测量滑移动画，期间 ResizeObserver 不得抢先覆写旧底边坐标，否则会吞掉 FLIP 位移。
    if (settleRaf) return;
    remember();
  };

  const settle = () => {
    // WHY: 确认按钮移动会让按下与松开落在不同元素上，吞掉用户的确认或取消。
    if (dock.querySelector("#confirm-dock:not([hidden])")) {
      stopMotion();
      remember();
      return;
    }
    if (viewport() !== lastViewport) {
      stopMotion();
      remember();

      return;
    }

    const shift = translateY(dock);
    const bottom = dock.getBoundingClientRect().bottom - shift;
    const from = lastBottom + shift - bottom;
    const leaving = lastStarter && !starterShown() && !app.classList.contains("starter-leaving") ? lastStarter : null;

    if (motion.phase === "initial" || motion.phase === "arming") { arm(); remember(); return; }

    if (Math.abs(bottom - lastBottom) < MIN_MOVE_PX) { if (motion.phase !== "moving") remember(); return; }

    stopMotion();
    lastBottom = bottom;

    if (reducedMotion()) { remember(); return; }

    const style = getComputedStyle(app);
    const duration = parseFloat(style.getPropertyValue("--m-morph")) || 420;
    const easing = style.getPropertyValue("--e-sweep").trim() || "ease-in-out";
    const current = dock.animate([{ transform: `translateY(${from}px)` }, { transform: "translateY(0)" }], { duration, easing });
    motion = { phase: "moving", animation: current };

    if (leaving) {
      const appTop = app.getBoundingClientRect().top;
      starter.style.setProperty("--starter-leaving-top", `${leaving.top - appTop}px`);
      starter.style.setProperty("--starter-leaving-height", `${leaving.height}px`);
      app.classList.add("starter-leaving");
      const fade = starter.animate([{ opacity: 1, transform: "translateY(0)" }, { opacity: 0, transform: "translateY(-12px)" }], { duration: duration * 0.6, easing, fill: "forwards" });
      void fade.finished.finally(() => { app.classList.remove("starter-leaving"); fade.cancel(); lastStarter = null; });
    }

    current.finished.then(() => { if (motion.phase === "moving" && motion.animation === current) { motion = { phase: "ready" }; remember(); } }, () => {});
  };

  const scheduleSettle = () => {
    // WHY: 确认栏显现时立刻停掉位移动画，避免在等待下一帧期间按钮偏移吞掉用户的确认或取消点击。
    if (dock.querySelector("#confirm-dock:not([hidden])")) {
      cancelSettle();
      stopMotion();
      remember();
      return;
    }
    if (motion.phase === "initial") { arm(); return; }
    if (motion.phase === "arming" || settleRaf) return;
    settleRaf = requestAnimationFrame(() => {
      settleRaf = 0;
      settle();
    });
  };

  const observer = new MutationObserver(scheduleSettle);
  // WHY: 只观察直接子列表与状态类名，严禁对 #messages 启用 subtree: true，避免流式正文微任务里反复触发同步强制回流。
  for (const el of watch) observer.observe(el, { attributes: true, attributeFilter: ["class", "hidden"], childList: true });
  const confirmation = dock.querySelector("#confirm-dock");
  if (confirmation) observer.observe(confirmation, { attributes: true, attributeFilter: ["hidden"], childList: true });
  new ResizeObserver(onResize).observe(dock);
  new ResizeObserver(onResize).observe(app);
  arm();
}
