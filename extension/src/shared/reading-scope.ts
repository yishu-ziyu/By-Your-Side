// WHY: The accessibility reader also runs this function in the page. Keep it self-contained so every read uses the same foreground boundary.
export function readingSurface() {
  const inactive = '[inert],[aria-hidden="true"]';
  const visibility = { checkOpacity: true, checkVisibilityCSS: true };
  const visible = (el: Element) => {
    if (el.checkVisibility(visibility)) return true;
    const style = getComputedStyle(el);
    if (style.display !== "contents" || style.visibility !== "visible") return false;
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
      const outer = getComputedStyle(parent);
      if (outer.display === "none" || outer.opacity === "0") return false;
    }
    return true;
  };

  const dialogs = [...document.querySelectorAll<HTMLElement>('dialog[open],[aria-modal="true"]')]
    .filter(el => (el.getAttribute("aria-modal") === "true" || el.matches(":modal"))
      && !el.closest(inactive) && visible(el));
  const top = dialogs.filter(el => !dialogs.some(other => el !== other && el.contains(other)));
  const modal = top.length < 2 ? top[0] : top.find(el => el.contains(document.activeElement));
  if (top.length && !modal) throw new Error("页面正在切换，无法确定当前展示的内容。");
  const root = modal ?? document.body;
  const contains = (el: Element) => !!root?.contains(el) && !el.closest(inactive) && visible(el);

  const primary = () => {
    if (!root) return null;
    const candidates = [...root.querySelectorAll<HTMLElement>("main, article, [role=main]")].filter(contains);
    const key = location.pathname?.split("/").filter(Boolean).at(-1);
    const linked = candidates.filter(el => {
      if (el.tagName !== "ARTICLE") return false;
      const id = el.getAttribute("id");
      return el.getAttribute("itemid") === location.href || !!key && (id === key || id?.endsWith("-" + key));
    });
    if (linked.length === 1) return linked[0]!;
    const roots = new Set(candidates);
    const outer = candidates.filter(el => {
      const parent = el.parentElement?.closest<HTMLElement>("main, article, [role=main]");
      return !parent || !roots.has(parent);
    });
    return outer.length === 1 ? outer[0]! : root;
  };

  return { root, modal, primary, contains, visible, inactive };
}
