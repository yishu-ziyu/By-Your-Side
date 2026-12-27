import { reducedMotion } from "./branch-graph.js";

// WHY: 入场只属于刚发出的消息。历史恢复、再次挂载和切换动效偏好都不应该让旧气泡再动一次。
export function animateSentBubble(bubble: HTMLElement, openingPane?: HTMLElement): void {
  if (document.hidden || reducedMotion() || matchMedia("(forced-colors: active)").matches) return;
  // WHY: 只让已经打开的对话淡入。把首页重新挂回来淡出会让标题在新消息上重播。
  openingPane?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: "ease" });
  bubble.classList.add("just-sent");
  // WHY: 减弱动态效果可能在第一帧之前开启。此时等不到动画事件，要以这次实际创建的动画为准。
  const entry = bubble.getAnimations({ subtree: true }).filter(a =>
    a instanceof CSSAnimation && (a.animationName === "sentRise" || a.animationName === "sentSheen"));
  void Promise.allSettled(entry.map(a => a.finished)).then(() => bubble.classList.remove("just-sent"));
}
