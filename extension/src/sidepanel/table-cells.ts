const FULL_WIDTH = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}，。、；：？！（）「」《》]/u;

// WHY: 数值与 styles.css 里 .cell-long 的 7em 最小列宽配套：去掉左右内边距，约放得下五个半汉字。
const SHORT_EMS = 5.5;

const LONG_RUN = /[!-~]{25,}/;

export type CellKind = "short" | "long" | "break";

export function cellKind(text: string): CellKind {
  const plain = text.trim();

  if (LONG_RUN.test(plain)) return "break";
  let ems = 0;
  for (const char of plain) ems += FULL_WIDTH.test(char) ? 1 : 0.55;

  return ems > SHORT_EMS ? "long" : "short";
}

export function markTableCells(root: ParentNode): void {
  for (const table of root.querySelectorAll("table")) {
    const cells = [...table.querySelectorAll("th, td")].map((cell) => ({ cell, kind: cellKind(cell.textContent ?? "") }));
    table.classList.add("md-table");
    if (cells.every(({ kind }) => kind === "short")) continue;
    for (const { cell, kind } of cells) cell.classList.add(`cell-${kind}`);
  }
}
