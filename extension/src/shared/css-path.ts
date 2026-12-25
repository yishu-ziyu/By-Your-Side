export function cssPathOf(node: Node): string {
  const unique = (selector: string): boolean => document.querySelectorAll(selector).length === 1;
  const parts: string[] = [];

  for (let el = node instanceof Element ? node : node.parentElement; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
    const tag = el.tagName.toLowerCase();
    const anchor = (el.id && unique(`#${CSS.escape(el.id)}`) ? `#${CSS.escape(el.id)}` : undefined)
      ?? [...el.classList].map((name) => `${tag}.${CSS.escape(name)}`).find(unique);

    if (anchor) return [anchor, ...parts].join(" > ");
    const tagName = el.tagName;
    const same = el.parentElement ? [...el.parentElement.children].filter((child) => child.tagName === tagName) : [];
    parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(el) + 1})` : tag);
  }

  return ["body", ...parts].join(" > ");
}

export function positionPath(el: Element): string {
  const parts: string[] = [];

  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    const tag = cur.tagName.toLowerCase();
    const root = tag === "html" || tag === "body";

    if (cur.id && (cur === el || !root)) { parts.unshift(`#${CSS.escape(cur.id)}`); break; }

    if (root || !cur.parentElement) { parts.unshift(tag); break; }
    let idx = 1;

    for (const sib of Array.from(cur.parentElement.children)) {
      if (sib === cur) break;
      if (sib.tagName === cur.tagName) idx += 1;
    }
    parts.unshift(`${tag}:nth-of-type(${idx})`);
  }

  return parts.join(" > ");
}
