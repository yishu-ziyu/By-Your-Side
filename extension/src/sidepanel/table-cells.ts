const FULL_WIDTH = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}，。、；：？！（）「」《》]/u;

// WHY: 数值与 styles.css 里 .cell-long 的 7em 最小列宽配套：去掉左右内边距，约放得下五个半汉字。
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
  const cells = [...table.rows].flatMap((row) => [...row.cells]);
  const short = cells.map((cell) => !cell.querySelector("table") && isShortCell(cell.textContent ?? ""));
  table.classList.add("md-table");
  if (short.every(Boolean)) return;
  cells.forEach((cell, i) => cell.classList.add(short[i] ? "cell-short" : "cell-long"));
}

function wrapLongRuns(root: DocumentFragment): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (LONG_RUN.test(node.nodeValue ?? "") && node.parentElement?.closest("td, th, pre, .gen-card")?.matches(".md-table :is(td, th)")) texts.push(node as Text);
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

export function withReadableTables(html: string): string {
  if (!html.includes("<table")) return html;
  const template = document.createElement("template");
  template.innerHTML = html;
  for (const table of template.content.querySelectorAll("table")) if (!table.closest(".gen-card")) markCells(table);
  wrapLongRuns(template.content);

  return template.innerHTML;
}
