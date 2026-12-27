import { readingSurface } from "../shared/reading-scope.js";

export function readMainText(max: number): { text: string; totalChars: number; url: string; title: string; links?: Array<{ text: string; href: string }> } {
  const SKIP = new Set(["NAV", "HEADER", "FOOTER", "ASIDE", "SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "svg", "CANVAS", "IFRAME", "BUTTON", "SELECT", "FORM"]);
  const scope = readingSurface();
  const visibleLabel = (el: Element): string => {
    let text = "";
    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) text += node.textContent ?? "";
      else if (node.nodeType === Node.ELEMENT_NODE) {
        const child = node as Element;
        if (!SKIP.has(child.tagName) && !child.matches(scope.inactive) && scope.visible(child)) text += visibleLabel(child);
      }
    }
    return text;
  };
  const root = scope.primary();
  const out: string[] = [];
  const externalLinks: Array<{ text: string; href: string }> = [];
  const internalLinks: Array<{ text: string; href: string }> = [];
  const seenHref = new Set<string>();
  const pageKey = `${location.origin}${location.pathname}${location.search}`;
  const collectLink = (el: Element): void => {
    const raw = el.getAttribute("href")?.trim();
    if (!raw || raw.startsWith("#")) return;
    let parsed: URL;
    try { parsed = new URL(raw, location.href); } catch { return; }
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || `${parsed.origin}${parsed.pathname}${parsed.search}` === pageKey) return;
    if (parsed.href.length > 240) return;
    const href = parsed.href;
    const label = visibleLabel(el).replace(/\s+/g, " ").trim().slice(0, 80);
    if (label.length < 2 || seenHref.has(href)) return;
    seenHref.add(href);
    const bucket = parsed.hostname === location.hostname ? internalLinks : externalLinks;
    if (bucket.length < 20) bucket.push({ text: label, href });
  };

  const walk = (el: Element, inCell: boolean): void => {
    if (SKIP.has(el.tagName) || el.matches(scope.inactive) || el.getAttribute("role") === "navigation") return;
    const cs = getComputedStyle(el);
    const contents = cs.display === "contents";
    if (!scope.visible(el)) return;
    if (el.tagName === "A") collectLink(el);
    if (el.tagName === "BR") { out.push("\n"); return; }
    const cell = cs.display === "table-cell";
    const block = !contents && !cell && !inCell && !cs.display.startsWith("inline");
    const level = /^H([1-6])$/.exec(el.tagName)?.[1];

    out.push(cell ? " " : block ? "\n" : "");

    if (level) out.push(`${"#".repeat(Number(level))} `);

    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) out.push(node.textContent ?? "");
      else if (node.nodeType === Node.ELEMENT_NODE) walk(node as Element, inCell || cell);
    }

    out.push(cell ? " " : block ? "\n" : "");
  };

  if (root) {
    walk(root, false);
    if (!out.join("").trim()) {
      SKIP.delete("FORM");
      walk(root, false);
    }
  }
  const text = out.join("").replace(/[ \t\u00A0]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const links = [...externalLinks, ...internalLinks].slice(0, 20);

  return { text: text.slice(0, max), totalChars: text.length, url: location.href, title: document.title, ...(links.length ? { links } : {}) };
}
