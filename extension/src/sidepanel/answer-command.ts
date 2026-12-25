import { el } from "../shared/display.js";
import { answerPlainText, listResultActions, runPrimaryAction, showCopied, showFailed, type ResultAction } from "./answer-actions.js";
import { uiEvent } from "./ui-trace.js";
import { reducedMotion } from "./branch-graph.js";
import { suggestList } from "./suggest-list.js";

interface AnswerCommand {
  handleKeydown: (event: KeyboardEvent) => boolean;
  open: (answer?: HTMLElement | null) => void;
  close: () => void;
  isOpen: () => boolean;
  syncHint: () => void;
}

export function mountAnswerCommand(opts: {
  inputEl: HTMLTextAreaElement;
  enterActsOnAnswer: () => boolean;
  latestAnswer: () => HTMLElement | null;
  saveSkill: (text: string) => void;
  continueInNew: (text: string) => void;
}): AnswerCommand {
  const menu = el("div", "answer-command-menu");
  menu.id = "answer-command-menu";
  menu.setAttribute("aria-label", "对这条结果做什么");
  const search = el("input", "answer-command-search");
  search.type = "search";
  search.placeholder = "筛选动作…";
  search.setAttribute("aria-label", "筛选动作");
  const list = el("div", "answer-command-list");
  menu.append(search, list);
  document.body.append(menu);

  let items: ResultAction[] = [];
  let shown: ResultAction[] = [];
  let target: HTMLElement | null = null;
  const choices = suggestList({ menu, list, field: search, id: "answer-command-opt", pick: index => { if (shown[index]) void run(shown[index]); }, leave: () => close() });
  const isOpen = choices.isOpen;

  const close = (): void => {
    if (!isOpen()) return;
    if (reducedMotion()) choices.hide();
    else {
      menu.classList.add("answer-command-out");
      window.setTimeout(() => { menu.classList.remove("answer-command-out"); choices.hide(); }, 90);
    }
    search.value = "";
    target = null;
    opts.inputEl.focus({ preventScroll: true });
  };

  const paint = (): void => {
    const q = search.value.trim().toLowerCase();
    shown = items.filter((a) => !q || a.label.toLowerCase().includes(q) || a.id.includes(q));
    choices.show(shown.map((action) => {
      const row = el("div", "answer-command-item");
      row.append(el("span", "answer-command-name", action.label));
      if (action.shortcut) row.append(el("kbd", "answer-command-key", action.shortcut));
      return row;
    }), shown.length ? undefined : el("div", "answer-command-empty", "没有匹配的动作"));
  };

  async function run(action: ResultAction): Promise<void> {
    const answer = target;
    close();
    if (!answer) return;
    uiEvent("ui_answer_action", { action: action.id, from: "menu" });
      try {
      await action.run(answer);
      if (action.id.startsWith("copy")) showCopied(answer);
    } catch {
      showFailed(answer);
    }
  }

  const requestOf = (answer: HTMLElement): string => {
    const said: string[] = [];

    for (let node = answer.previousElementSibling; node; node = node.previousElementSibling) {
      if (node.matches(".msg.user")) {
        const text = node.querySelector(".user-msg-text")?.textContent?.trim();

        if (text) said.unshift(text);
      } else if (said.length && node.matches(".msg.assistant")) break;
    }

    return said.join("\n");
  };

  const extras = (answer: HTMLElement): ResultAction[] => [
    {
      id: "continue",
      label: "接着做",
      run: async () => { opts.inputEl.focus({ preventScroll: true }); },
    },
    {
      id: "new-session",
      label: "作为新会话继续",
      run: async () => {
        const body = answer.cloneNode(true) as HTMLElement;
        body.querySelectorAll(".answer-actions,.answer-panel,.answer-command-menu").forEach((n) => n.remove());
        opts.continueInNew(answerPlainText(body).slice(0, 400));
      },
    },
    ...(requestOf(answer) ? [{
      id: "save-skill",
      label: "存成技能",
      run: async () => { opts.saveSkill(requestOf(answer)); },
    }] : []),
  ];

  const open = (answer?: HTMLElement | null): void => {
    const latest = answer ?? opts.latestAnswer();
    if (!latest) return;
    target = latest;
    items = [...listResultActions(latest), ...extras(latest)];
    paint();
    search.focus({ preventScroll: true });
  };

  search.addEventListener("input", () => { choices.first(); paint(); });
  search.addEventListener("keydown", (e) => {
    if (choices.handleKeydown(e)) e.stopPropagation();
  });

  document.addEventListener("mousedown", (e) => {
    if (!menu.contains(e.target as Node)) close();
  });

  const isCommandChord = (e: KeyboardEvent): boolean =>
    (e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "k";

  function handleKeydown(e: KeyboardEvent): boolean {
    if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return false;
    if (isCommandChord(e)) {
      e.preventDefault();
      e.stopPropagation();
      if (isOpen()) close();
      else open();
      return true;
    }
    if (isOpen() && document.activeElement === search) return choices.handleKeydown(e);
    if (e.key === "Enter" && !e.shiftKey && opts.enterActsOnAnswer() && !opts.inputEl.value.trim() && document.activeElement === opts.inputEl) {
      const latest = opts.latestAnswer();
      if (latest && !isOpen()) {
        e.preventDefault();
        void runPrimaryAction(latest, { keyboard: true });
        return true;
      }
    }
    return false;
  }

  // WHY: 提示会改变「…」的位置；按下和松开之间移动按钮，点击就落空，所以等松手后再更新。
  let pressing = false;
  document.addEventListener("pointerdown", () => { pressing = true; }, true);
  for (const type of ["pointerup", "pointercancel"]) document.addEventListener(type, () => { pressing = false; window.setTimeout(syncHint); }, true);

  const syncHint = (): void => {
    if (pressing) return;
    const latest = opts.latestAnswer();
    const hint = latest?.querySelector<HTMLElement>(".answer-enter-hint");
    if (!hint) return;
    const show = opts.enterActsOnAnswer() && !opts.inputEl.value.trim() && document.hasFocus();
    hint.hidden = !show;
  };

  opts.inputEl.addEventListener("input", syncHint);
  document.addEventListener("focusin", syncHint);

  return { handleKeydown, open, close, isOpen, syncHint };
}

