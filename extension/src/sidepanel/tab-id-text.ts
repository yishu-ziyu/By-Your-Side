const openTabIds = new Set<string>();

function refresh(): void {
  globalThis.chrome?.tabs?.query({}).then(tabs => {
    openTabIds.clear();

    for (const tab of tabs) if (tab.id !== undefined) openTabIds.add(String(tab.id));
  }, () => {});
}

refresh();
globalThis.chrome?.tabs?.onCreated.addListener(tab => { if (tab.id !== undefined) openTabIds.add(String(tab.id)); });
globalThis.chrome?.tabs?.onRemoved.addListener(id => { openTabIds.delete(String(id)); });

const TAB_WORD = "(?:tab|Tab|TAB|标签页|标签)";

const TRAILING = new RegExp(`(?<!\\s)\\s*[·•|｜]\\s*${TAB_WORD}\\s*#?\\s*\\d{6,}`, "g");

const PAREN = new RegExp(`(?<!\\s)\\s*[（(]\\s*${TAB_WORD}\\s*[:：#]?\\s*\\d{6,}\\s*[)）]`, "g");

const BARE_PAREN = /(?<!\s)\s*[（(]\s*(?:编号\s*[:：]?\s*)?(\d{6,12})\s*[)）]/g; // WHY: hardcode-ok 只清掉助手写出的标签页编号，不判断用户意图

const AFTER_WORD = new RegExp(`(${TAB_WORD})\\s*#?\\s*\\d{6,}(?:\\s+(?=[\\u4e00-\\u9fff，。、；：）]))?`, "g");

export function hideTabIdText(text: string, knownTabIds: ReadonlySet<string> = openTabIds): string {
  const cleaned = text.replace(TRAILING, "").replace(PAREN, "").replace(AFTER_WORD, "$1");

  return cleaned.replace(BARE_PAREN, (all: string, n: string) => (knownTabIds.has(n) ? "" : all)).replace(/（\s*，/g, "（");
}

function rowHasUrlCell(row: Element, skip: Element): boolean {
  for (const sibling of row.children) {
    if (sibling === skip) continue;

    if (sibling.querySelector("a[href]") || /https?:\/\//i.test(sibling.textContent ?? "")) return true;
  }

  return false;
}

export function hideTabIdsInHtml(html: string, knownTabIds: ReadonlySet<string> = openTabIds): string {
  if (!/\d{6,}/.test(html)) return html;
  const template = document.createElement("template");
  template.innerHTML = html;
  const explicitTabIds = new Set(
    [...template.content.querySelectorAll("[data-card-tab]")].map(el => (el.getAttribute("data-card-tab") ?? "").trim()).filter(Boolean),
  );

  for (const cell of template.content.querySelectorAll("td")) {
    const val = (cell.textContent ?? "").trim();

    if (!val || (!knownTabIds.has(val) && !explicitTabIds.has(val))) continue;
    const row = cell.parentElement;

    if (explicitTabIds.has(val) || (row && rowHasUrlCell(row, cell))) cell.textContent = "";
  }

  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const before = node.textContent ?? "";

    if (node.parentElement?.closest("pre, code") || !/\d{6,}/.test(before)) continue;
    const after = hideTabIdText(before, knownTabIds);

    if (after !== before) node.textContent = after;
  }

  return template.innerHTML;
}
