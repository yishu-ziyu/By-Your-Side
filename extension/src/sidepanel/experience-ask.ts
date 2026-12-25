import type { AgentUiEvent, ClientMessage, ServerMessage } from "../../../shared/protocol.js";
import { plainError } from "../../../shared/user-facing.js";
import { el } from "../shared/display.js";

type ExperienceAsk = Extract<AgentUiEvent, { kind: "experience_ask" }>;
type AnswerResult = Extract<ServerMessage, { type: "experience_answer_result" }>;

interface Options {
  place: (card: HTMLElement, answerId?: string) => void;
  send: (message: ClientMessage) => boolean;
  replaying: () => boolean;
}

export function mountExperienceAsk({ place, send, replaying }: Options): { render: (event: ExperienceAsk) => void; receive: (message: AnswerResult) => void } {
  const shown = new Map<string, HTMLElement>();
  const waiting = new Map<string, (result: Pick<AnswerResult, "ok" | "error">) => void>();

  function settled(event: ExperienceAsk): void {
    const card = shown.get(event.id);
    if (!card) return;
    shown.delete(event.id);
    if (event.outcome === "declined" || replaying()) return card.remove();
    card.dataset.state = "kept";
    const line = el("p", "memory-ask-line", `已留下。下次到 ${event.site}，助手会先用上。`);
    const manage = el("button", "memory-ask-undo", "管理");
    manage.type = "button";
    manage.addEventListener("click", () => { void chrome.tabs.create({ url: chrome.runtime.getURL("settings.html#plugins") }); });
    line.append(manage);
    card.replaceChildren(line);
  }

  function render(event: ExperienceAsk): void {
    if (event.outcome) return settled(event);
    shown.get(event.id)?.remove();
    const card = el("section", "memory-ask experience-ask");
    card.dataset.state = "open";
    card.setAttribute("aria-label", "要不要留下这条经验");
    const error = el("p", "memory-ask-error");
    error.hidden = true;
    error.setAttribute("role", "alert");
    const pills = el("div", "memory-ask-pills");

    const answer = (label: string, keep: boolean): HTMLButtonElement => {
      const button = el("button", keep ? "memory-ask-pill memory-ask-yes" : "memory-ask-pill", label);
      button.type = "button";
      button.addEventListener("click", () => {
        const requestId = crypto.randomUUID();
        const buttons = [...pills.querySelectorAll("button")];
        for (const item of buttons) item.disabled = true;
        const fail = (reason: string): void => {
          for (const item of buttons) item.disabled = false;
          error.textContent = reason;
          error.hidden = false;
        };
        waiting.set(requestId, result => { if (!result.ok) fail(plainError(result.error, "没有存上，请再点一次。")); });

        if (send({ type: "experience_answer", requestId, id: event.id, keep })) return;
        waiting.delete(requestId);
        fail("助手没连上，请再点一次。");
      });

      return button;
    };

    pills.append(answer("留下", true), answer("不用", false));
    card.append(
      el("p", "memory-ask-line", `这次在 ${event.site} 绕了点路，要把走通的办法留下吗？`),
      el("p", "experience-ask-problem", event.problem),
      el("p", "experience-ask-fix", event.fix),
      pills, error,
    );
    place(card, event.answerId);
    shown.set(event.id, card);
  }

  function receive(message: AnswerResult): void {
    const done = waiting.get(message.requestId);
    waiting.delete(message.requestId);
    done?.(message);
  }

  return { render, receive };
}
