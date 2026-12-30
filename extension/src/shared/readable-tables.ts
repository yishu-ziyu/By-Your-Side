const FULL_WIDTH = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}，。、；：？！（）「」《》]/u;

// WHY: 数值与 .cell-long 的最小列宽配套：去掉左右内边距，约放得下五个半汉字。
const SHORT_EMS = 5.5;

const LONG_RUN = /[!-~]{25,}/;

export function isShortCell(text: string): boolean {
  let ems = 0;
  for (const char of text.trim()) {
    ems += FULL_WIDTH.test(char) ? 1 : 0.55;
    if (ems > SHORT_EMS) return false;
  }

  return true;
}

function markCells(table: HTMLTableElement): void {
  // WHY: 只看这张表自己的行，内嵌的表另算；否则层层嵌套时每层都重读一遍内层，会卡住侧栏。
  // WHY: 每格只按自己的内容标，不看整张表；卡片边生成边更新时会留用旧行，靠整张表算出的标记会过期。
  table.classList.add("md-table");
  for (const row of table.rows) {
    for (const cell of row.cells) cell.classList.add(!cell.querySelector("table") && isShortCell(cell.textContent ?? "") ? "cell-short" : "cell-long");
  }
}

function wrapLongRuns(root: DocumentFragment): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (LONG_RUN.test(node.nodeValue ?? "") && node.parentElement?.closest("td, th, pre")?.matches(".md-table :is(td, th)")) texts.push(node as Text);
  }

  for (let text of texts) {
    for (let hit = LONG_RUN.exec(text.data); hit; hit = LONG_RUN.exec(text.data)) {
      const run = text.splitText(hit.index);
      text = run.splitText(hit[0].length);
      const span = document.createElement("span");
      span.className = "cell-run";
      run.replaceWith(span);
      span.append(run);
    }
  }
}

// WHY: 回答正文允许随处断字，表格每列因此能缩到一个字母宽，永远不溢出，也就永远滚不起来。网页上的几处回答各有样式根，共用这一段；侧栏的同一套在 styles.css。
export const READABLE_TABLE_STYLES = `.md-table { display: block; max-width: 100%; overflow-x: auto; scrollbar-color: auto; }
.md-table :is(th, td) { word-break: normal; overflow-wrap: normal; }
.md-table:has(.cell-long) .cell-short { white-space: nowrap; }
.md-table .cell-long { min-width: 7em; }
.md-table .cell-run { overflow-wrap: anywhere; }
.md-table:focus-visible { outline: 2px solid var(--pen); outline-offset: -2px; }
.md-table::-webkit-scrollbar { height: 5px; }
.md-table::-webkit-scrollbar-track { background: transparent; }
.md-table::-webkit-scrollbar-thumb { background: color-mix(in srgb, currentColor 35%, transparent); border-radius: 999px; }`;

export function withReadableTables(html: string): string {
  if (!html.includes("<table")) return html;
  const template = document.createElement("template");
  template.innerHTML = html;
  for (const table of template.content.querySelectorAll("table")) markCells(table);
  wrapLongRuns(template.content);

  return template.innerHTML;
}
