type Box = Pick<Element, "getBoundingClientRect">;

function clippingParents(element: HTMLElement, target: Box) {
  const clips: { node: HTMLElement; x: boolean; y: boolean }[] = [];
  for (let node = target === element ? element.parentElement : element; node && node !== document.scrollingElement; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.display === "contents" || style.display === "inline") continue;
    const x = style.overflowX !== "visible";
    const y = style.overflowY !== "visible";
    if (x || y) clips.push({ node, x, y });
    if (style.position === "fixed") break;
  }
  return clips;
}

export function sourceInView(element: HTMLElement, target: Box): boolean {
  const rect = target.getBoundingClientRect();
  if (!rect.width || !rect.height) return false;
  let top = 0, left = 0, right = innerWidth, bottom = innerHeight;

  for (const { node, x, y } of clippingParents(element, target)) {
    const viewport = node.getBoundingClientRect();
    if (x) {
      left = Math.max(left, viewport.left + node.clientLeft);
      right = Math.min(right, viewport.left + node.clientLeft + node.clientWidth);
    }
    if (y) {
      top = Math.max(top, viewport.top + node.clientTop);
      bottom = Math.min(bottom, viewport.top + node.clientTop + node.clientHeight);
    }
  }
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  return cx >= left && cx < right && cy >= top && cy < bottom;
}

export function scrollToSource(element: HTMLElement, target: Box, reduced: boolean): void {
  const clips = clippingParents(element, target);
  const precise = target !== element && (clips.length > 0 || element.getBoundingClientRect().height > innerHeight / 2);
  element.scrollIntoView({ behavior: reduced || precise ? "instant" : "smooth", block: "center", inline: "nearest" });
  if (!precise) return;

  // WHY: The cited range can be thousands of pixels from the middle of its element. Each scrollport has its own coordinates.
  for (const { node, x, y } of clips) {
    const rect = target.getBoundingClientRect();
    const viewport = node.getBoundingClientRect();
    const top = y && node.scrollHeight > node.clientHeight ? rect.top + rect.height / 2 - viewport.top - node.clientTop - node.clientHeight / 2 : 0;
    const left = x && node.scrollWidth > node.clientWidth ? rect.left + rect.width / 2 - viewport.left - node.clientLeft - node.clientWidth / 2 : 0;
    if (top || left) node.scrollBy({ top, left, behavior: "instant" });
  }
  if (!clips.length || !sourceInView(element, target)) {
    const r = target.getBoundingClientRect();
    window.scrollBy({ top: r.top + r.height / 2 - innerHeight / 2, behavior: "instant" });
  }
}
