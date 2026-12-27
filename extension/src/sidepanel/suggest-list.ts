interface SuggestList {
  show: (rows: HTMLElement[], empty?: HTMLElement) => void;
  hide: () => void;
  fadeOut: (className: string, ms: number) => void;
  isOpen: () => boolean;
  active: () => number;
  first: () => void;
  handleKeydown: (event: KeyboardEvent) => boolean;
}

// WHY: every list that opens for a text box goes through here; as three copies they had drifted, one swallowing Enter and one wiping another's screen-reader state.
export function suggestList({ menu, list = menu, field, id, pick, leave, tabPicks = false }: {
  menu: HTMLElement; list?: HTMLElement; field: HTMLElement; id: string; pick: (index: number) => void; leave: () => void; tabPicks?: boolean;
}): SuggestList {
  let rows: HTMLElement[] = [];
  let active = 0;
  let exit: { timer: number; className: string } | null = null;
  const cancelExit = () => {
    if (!exit) return;
    clearTimeout(exit.timer);
    menu.classList.remove(exit.className);
    exit = null;
  };
  menu.setAttribute("role", "listbox");
  menu.hidden = true;

  const highlight = (index: number): void => {
    active = Math.max(0, Math.min(index, rows.length - 1));
    rows.forEach((row, i) => row.setAttribute("aria-selected", String(i === active)));
    const row = rows[active];
    row?.scrollIntoView({ block: "nearest" });

    if (row) field.setAttribute("aria-activedescendant", row.id);
    else field.removeAttribute("aria-activedescendant");
  };

  return {
    show(next, empty) {
      cancelExit();
      rows = next;
      rows.forEach((row, i) => {
        row.id = `${id}-${i}`;
        row.setAttribute("role", "option");
        row.addEventListener("mousedown", event => event.preventDefault());
        row.addEventListener("click", () => { active = i; pick(i); });
        row.addEventListener("mousemove", () => { if (active !== i) highlight(i); });
      });
      list.replaceChildren(...(empty ? [empty] : []), ...rows);
      menu.hidden = false;
      field.setAttribute("aria-expanded", "true");
      highlight(active);
    },
    fadeOut(className, ms) {
      if (exit || menu.hidden) return;
      menu.classList.add(className);
      exit = { className, timer: window.setTimeout(() => this.hide(), ms) };
    },
    hide() {
      cancelExit();
      // WHY: two of these lists share one text box; closing the one that is not open must not report the other as closed.
      if (menu.hidden) return;
      menu.hidden = true;
      field.removeAttribute("aria-activedescendant");
      field.setAttribute("aria-expanded", "false");
    },
    isOpen: () => !menu.hidden && !exit,
    active: () => active,
    first: () => { active = 0; },
    handleKeydown(event) {
      if (exit || menu.hidden || event.isComposing) return false;
      const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;

      if (step) { if (rows.length) highlight((active + step + rows.length) % rows.length); }
      // WHY: with nothing to choose, Enter belongs to the text box, or a message ending in "@name" could never be sent.
      else if (rows.length && ((event.key === "Enter" && !event.shiftKey) || (event.key === "Tab" && tabPicks))) pick(active);
      else if (event.key === "Escape") { event.stopPropagation(); leave(); }
      else return false;
      event.preventDefault();

      return true;
    },
  };
}
