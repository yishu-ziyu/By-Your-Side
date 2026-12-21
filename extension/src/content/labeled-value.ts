const VALUE_MAX = 80;

const tidy = (text: string | null | undefined): string => (text ?? "").replace(/\s+/g, " ").trim();

const SKIP = "script,style,noscript,template,[data-sideagent-overlay]";

function valueBeside(el: HTMLElement): string {
  for (let node: HTMLElement | null = el, depth = 0; node && depth < 3; node = node.parentElement, depth += 1) {
    const next = node.nextElementSibling;
    if (next instanceof HTMLElement) return tidy(next.innerText);
    if (tidy(node.parentElement?.innerText) !== tidy(node.innerText)) return "";
  }
  return "";
}

export function readLabeledValues(labels: string[]): Record<string, string> {
  const wanted = new Map(labels.map((label) => [tidy(label).toLowerCase(), label]));
  const found: Record<string, string> = {};
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);

  for (let node = walker.nextNode(); node && wanted.size; node = walker.nextNode()) {
    const el = node.parentElement;
    const own = tidy(node.textContent);
    if (!el || !own || own.length > VALUE_MAX * 2 || el.closest(SKIP) || !el.checkVisibility()) continue;
    const [, head = "", rest = ""] = /^([^:：]+)[:：]?(.*)$/.exec(own) ?? [];
    const key = head.trim().toLowerCase();
    const label = wanted.get(key);
    if (label === undefined) continue;
    const after = node.nextSibling instanceof HTMLElement ? tidy(node.nextSibling.innerText) : "";
    const value = rest.trim() || after || valueBeside(el);
    if (!value || value.length > VALUE_MAX) continue;
    found[label] = value;
    wanted.delete(key);
  }

  return found;
}
