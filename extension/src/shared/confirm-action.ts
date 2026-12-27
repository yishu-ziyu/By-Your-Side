import { el } from "./display.js";

interface ConfirmOptions {
  title: string;
  description?: string;
  confirmLabel: string;
  // WHY: 默认焦点放在取消上，防回车误按就删；只有明确要“回车即确认”的地方才传 confirm
  initialFocus?: "cancel" | "confirm";
}

export function confirmAction(options: ConfirmOptions): Promise<boolean> {
  const dialog = el("dialog", "confirm-dialog");
  dialog.setAttribute("aria-labelledby", "confirm-settings-title");
  dialog.setAttribute("aria-describedby", "confirm-settings-description");
  const head = el("header", "connection-dialog-head");
  const title = el("h2", undefined, options.title);
  title.id = "confirm-settings-title";
  head.append(title);
  const body = el("div", "detail confirm-detail");
  if (options.description) {
    const description = el("p", "confirm-description", options.description);
    description.id = "confirm-settings-description";
    body.append(description);
  } else {
    dialog.removeAttribute("aria-describedby");
  }
  const actions = el("div", "d-actions confirm-actions");
  const cancel = el("button", "btn", "取消");
  cancel.type = "button";
  const confirm = el("button", "btn btn-danger", options.confirmLabel);
  confirm.type = "button";
  actions.append(cancel, confirm);
  body.append(actions);
  dialog.append(head, body);
  document.body.append(dialog);

  return new Promise((resolve) => {
    const done = (confirmed: boolean) => {
      if (dialog.open) dialog.close(confirmed ? "confirm" : "cancel");
    };
    cancel.addEventListener("click", () => done(false));
    confirm.addEventListener("click", () => done(true));
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      done(false);
    });
    dialog.addEventListener("close", () => {
      const confirmed = dialog.returnValue === "confirm";
      dialog.remove();
      resolve(confirmed);
    }, { once: true });
    dialog.showModal();
    (options.initialFocus === "confirm" ? confirm : cancel).focus();
  });
}
