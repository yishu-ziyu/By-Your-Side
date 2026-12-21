import { demonstrationInputs, type DemonstrationPlan } from "../../../shared/demonstrated-skill.js";
import { DEMONSTRATION_PORT, type DemonstrationControl, type DemonstrationUpdate } from "../shared/demonstration-messages.js";
import { requestDemonstration } from "./skill-operations.js";
import { activeTargetTab } from "./target-window.js";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(label: string, click: () => void, primary = false): HTMLButtonElement {
  const node = el("button", label, primary ? "pskill-btn primary" : "pskill-btn");
  node.type = "button";
  node.addEventListener("click", click);

  return node;
}

export function openDemonstration(sheet: HTMLElement, header: HTMLElement, saved: () => void, repair?: { id: string; index: number }): () => void {
  type Connection = { phase: "open" | "closed" } | { phase: "connected"; port: chrome.runtime.Port };
  let connection: Connection = { phase: "open" };
  const content = el("div", undefined, "pskill-form");
  const status = el("p", "正在打开示范…", "pskill-note");
  status.setAttribute("role", "status");
  sheet.replaceChildren(header, content);
  content.append(status);

  const send = (message: DemonstrationControl): void => { if (connection.phase === "connected") connection.port.postMessage(message); };
  const closePort = (phase: "open" | "closed" = "open"): void => {
    const previous = connection;
    connection = { phase };
    if (previous.phase === "connected") previous.port.disconnect();
  };

  const pick = button("点选结果区域", () => send({ type: "pick" }));
  const finish = button("结束示范", () => send({ type: "finish" }), true);
  finish.disabled = true;

  const connect = (
    tabId: number,
    target: Extract<DemonstrationControl, { type: "start" }>["repair"],
    receive: (update: DemonstrationUpdate) => void,
    disconnected: () => void = () => {},
  ): void => {
    closePort();
    const port = chrome.runtime.connect({ name: DEMONSTRATION_PORT });
    connection = { phase: "connected", port };
    port.onMessage.addListener(update => { if (connection.phase === "connected" && connection.port === port) receive(update); });
    port.onDisconnect.addListener(() => {
      if (connection.phase !== "connected" || connection.port !== port) return;
      connection = { phase: "open" };
      disconnected();
      status.textContent = "示范连接已断开，请重新开始。";
    });
    send({ type: "start", tabId, ...(target ? { repair: target } : {}) });
  };

  const review = (plan: DemonstrationPlan, draftId: string, tabId: number): void => {
    const verbs = { click: "点击", fill: "填写", select: "选择", read: "读取" };
    const stepText = (step: DemonstrationPlan["steps"][number]) => `${verbs[step.action]}「${step.target.label}」`;
    const steps = el("ol");
    for (const step of plan.steps) steps.append(el("li", stepText(step)));

    const name = el("input");
    name.value = plan.name;
    name.maxLength = 80;
    name.readOnly = !!repair;
    const nameLabel = el("label", "技能名称", "pskill-field");
    nameLabel.append(name);
    const fields = demonstrationInputs(plan.steps).map(({ key, label }) => {
      const field = el("input");
      field.maxLength = 500;
      field.autocomplete = "off";
      const wrap = el("label", label, "pskill-field");
      wrap.append(field);

      return { key, field, wrap };
    });

    const summary = el("pre", undefined, "skill-operation-result");
    summary.hidden = true;
    const actions = el("div", undefined, "pskill-actions");
    type Review = { phase: "ready"; repairIndex?: number; canSave: boolean }
      | { phase: "trying" | "saving" } | { phase: "picking" | "checking"; repairIndex: number };
    let state: Review;
    function show(next: Review): void {
      state = next;
      trial.disabled = next.phase !== "ready";
      commit.disabled = next.phase !== "ready" || !next.canSave;
      correct.hidden = !("repairIndex" in next) || next.repairIndex === undefined;
      correct.disabled = next.phase === "picking" || next.phase === "checking";
    }
    const trial = button("试跑", () => {
      const input = Object.fromEntries(fields.map(({ key, field }) => [key, field.value.trim()]));
      if (Object.values(input).some(value => !value)) { status.textContent = "填写试跑用的查询条件。"; return; }
      show({ phase: "trying" });
      summary.hidden = true;
      status.textContent = "正在试跑…";
      requestDemonstration({ action: "trial", draftId, input }, result => {
        if (connection.phase === "closed") return;
        const run = result.result;
        show({ phase: "ready", canSave: run?.status === "observed", repairIndex: run && "repairStep" in run ? run.repairStep : undefined });
        status.textContent = result.error ?? (run?.status === "observed" ? "已读到结果，请核对后保存。"
          : run && "reason" in run ? run.reason : "本次没有读到结果。");
        if (run?.status === "observed") {
          summary.textContent = String(run.data).slice(0, 1200);
          summary.hidden = false;
        }
      });
    });
    const correct = button("指出正确位置", () => {
      if (state.phase !== "ready" || state.repairIndex === undefined) return;
      const index = state.repairIndex;
      const step = plan.steps[index];
      if (!step) return;
      const ready = state;
      show({ phase: "picking", repairIndex: index });
      const reset = () => show(ready);
      connect(tabId, { site: plan.site, step }, update => {
        if (update.type === "picking") { status.textContent = "请在网页上点一下正确的控件。"; return; }
        if (update.type === "error") { reset(); closePort(); status.textContent = update.message; return; }
        if (update.type !== "replacement") return;
        closePort();
        show({ phase: "checking", repairIndex: index });
        status.textContent = "正在核对新控件…";
        requestDemonstration({ action: "retarget", draftId, index, step: update.step }, reply => {
          if (connection.phase === "closed") return;
          if (!reply.plan) { reset(); status.textContent = reply.error ?? "没能更新这一步。"; return; }
          plan = reply.plan;
          steps.children[index]!.textContent = stepText(update.step);
          const field = fields.find(item => item.key === `p${index + 1}`);
          if (field) field.wrap.firstChild!.textContent = update.step.target.label;
          show({ phase: "ready", canSave: false });
          status.textContent = "已更新这一步，请重新试跑。";
        });
      }, reset);
    });
    const commit = button(repair ? "更新技能" : "保存技能", () => {
      if (!name.value.trim()) { status.textContent = "填写技能名称。"; name.focus(); return; }
      show({ phase: "saving" });
      requestDemonstration({ action: "save", draftId, name: name.value.trim() }, result => {
        if (connection.phase === "closed") return;
        if (result.saved) { saved(); return; }
        show({ phase: "ready", canSave: true });
        status.textContent = result.error ?? "没能保存技能。";
      });
    }, true);
    show({ phase: "ready", canSave: false, repairIndex: repair?.index });
    actions.append(correct, trial, commit);
    status.textContent = "核对这次学到的操作。";
    content.replaceChildren(status, steps, nameLabel, ...fields.map(field => field.wrap), summary, actions);
    if (repair) correct.click();
    else name.focus();
  };

  const showDraft = (request: Parameters<typeof requestDemonstration>[0], tabId: number): void => {
    requestDemonstration(request, reply => {
      if (connection.phase === "closed") return;
      if (!reply.plan || !reply.draftId) { status.textContent = reply.error ?? "没能整理这次示范。"; return; }
      review(reply.plan, reply.draftId, tabId);
    });
  };

  const receive = (update: DemonstrationUpdate, tabId: number): void => {
    if (update.type === "error") { status.textContent = update.message; return; }
    if (update.type === "started") {
      status.textContent = "正在示范。请在当前网页操作一遍。";
      content.append(pick, finish);
      pick.focus();
    }
    if (update.type === "picking") status.textContent = "请在网页上点一下要读取的结果区域。";
    if (update.type === "picked") {
      status.textContent = "已点选结果区域。";
      pick.disabled = true;
      finish.disabled = false;
      finish.focus();
    }
    if (update.type === "finished") {
      closePort();
      content.replaceChildren(status);
      status.textContent = "正在整理步骤…";
      showDraft({ action: "learn", demonstration: update.demonstration, tabId }, tabId);
    }
  };

  void activeTargetTab().then(tab => {
    if (connection.phase === "closed") return;
    if (tab?.id === undefined) { status.textContent = "请打开要示范的网页。"; return; }
    const tabId = tab.id;
    if (repair) showDraft({ action: "edit", id: repair.id, tabId }, tabId);
    else connect(tabId, undefined, update => receive(update, tabId));
  }).catch(() => { status.textContent = "没有找到要示范的网页。"; });

  return () => closePort("closed");
}
