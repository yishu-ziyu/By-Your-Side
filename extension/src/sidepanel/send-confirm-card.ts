import { createElement as icon, Send } from "lucide";
import { SEND_ARM_MS, SEND_CONFIRM_PANEL_PORT } from "../relay.js";
import { HELD_TEXT } from "./steps.js";
import { confirmCopy, confirmCountdown, confirmSecondsLeft } from "../../../shared/send-confirm-copy.js";
import { isSendConfirmFields, type SendConfirmField, type SendConfirmFields, type SendConfirmOutcome, type SendConfirmView } from "../../../shared/protocol.js";

const OUTCOMES: readonly SendConfirmOutcome[] = ["send", "decline", "stopped", "left", "timeout"];

const CLICKS: readonly unknown[] = ["yes", "no", "unknown", "changed", "unverified"];

const SENT_TEXT: Record<NonNullable<SendConfirmView["clicked"]>, string> = {
  yes: "你确认过，已发送",
  no: "你确认了，但没点到发送键，草稿还在",
  unknown: "你确认了发送，没能确认发出去没有，请看一眼网页",
  changed: "确认后内容、收件人或目标发生变化，未发送；请检查后重新确认",
  unverified: "无法核对发送内容，未发送；请检查网页",
};

const NETWORK_SENT_TEXT: Record<NonNullable<SendConfirmView["clicked"]>, string> = {
  yes: "你确认过，已允许本次会话访问",
  no: "你确认了，但这次请求未发出",
  unknown: "你确认了访问，但没有连上这个网站",
  changed: "确认后目标发生变化，未发出；请重新确认",
  unverified: "无法核对目标地址，未发出",
};

export const declinedToSend = (view: SendConfirmView | undefined): boolean => view?.outcome === "decline" && view.kind !== "submit" && view.kind !== "delete" && view.kind !== "fill";

const commitText = (view: SendConfirmView): string | null => {
  if (view.kind === "fill") return view.outcome === "send" ? "你同意了这次跨站填写" : "没有跨站填写";
  if (view.kind !== "submit" && view.kind !== "delete") return null;
  const button = `「${view.label.trim()}」`;

  if (view.outcome === "send") {
    if (!view.clicked) return `你同意点${button}`;

    return { yes: `你确认过，已点${button}`, no: `你确认了，但没点到${button}`, unknown: `你确认了，没能核实${button}点成没有，请看一眼网页`, changed: `确认后网页内容变了，没有点${button}；请检查后重新确认`, unverified: `无法核对网页内容，没有点${button}` }[view.clicked];
  }

  return { decline: `你选择先不要：没有点${button}`, stopped: `没有点${button}：你中止了任务`, left: `没有点${button}：你离开了这个页面`, timeout: `没有点${button}：2 分钟没确认` }[view.outcome!];
};

const OUTCOME_TEXT: Record<Exclude<SendConfirmOutcome, "send">, string> = {
  decline: HELD_TEXT.declined,
  stopped: HELD_TEXT.stopped,
  left: HELD_TEXT.left,
  timeout: HELD_TEXT.timeout,
};

const OPTIONAL_STR = ["content", "recipient", "query", "path", "method", "body"] as const;
const OPTIONAL_NUM = ["startedAt", "expiresAt"] as const;
const KINDS = ["search", "send", "request", "network", "submit", "delete", "fill"] as const;

function isSendConfirmView(v: unknown): v is SendConfirmView {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;

  return typeof o.id === "string" && o.id.length > 0 && o.id.length <= 64 && typeof o.host === "string" && typeof o.label === "string"
    && (o.outcome === undefined || (OUTCOMES as readonly unknown[]).includes(o.outcome))
    && (o.clicked === undefined || CLICKS.includes(o.clicked))
    && (o.route === undefined || ["click", "script", "enter", "request"].includes(o.route as string))
    && (o.kind === undefined || (KINDS as readonly unknown[]).includes(o.kind))
    && (o.fields === undefined || isSendConfirmFields(o.fields))
    && OPTIONAL_STR.every(key => o[key] === undefined || typeof o[key] === "string")
    && OPTIONAL_NUM.every(key => o[key] === undefined || (typeof o[key] === "number" && Number.isFinite(o[key])));
}

interface Card { view: SendConfirmView; el: HTMLElement; answering: boolean; announced?: boolean; warned?: boolean; armedAt?: number; tick?: number; rendered?: string }

const cards = new Map<string, Card>();

let pending = new Set<string>();

const ended = new Set<string>();

type PanelLink = { phase: "offline" } | { phase: "syncing" | "synced"; port: chrome.runtime.Port };
let link: PanelLink = { phase: "offline" };

const seen = new Set<string>();

const unresolved = () => [...cards.values()].some(card => !card.view.outcome && !ended.has(card.view.id) && card.el.isConnected);

function ensurePort(): void {
  if (link.phase !== "offline" || !unresolved()) return;
  let port: chrome.runtime.Port;

  try { port = chrome.runtime.connect({ name: SEND_CONFIRM_PANEL_PORT }); } catch { return; }
  link = { phase: "syncing", port };
  port.onMessage.addListener((message: { pending?: unknown }) => {
    if (link.phase === "offline" || link.port !== port || !Array.isArray(message?.pending)) return;
    pending = new Set(message.pending.filter((id): id is string => typeof id === "string"));

    for (const id of pending) seen.add(id);

    for (const card of cards.values()) if (!card.view.outcome && !pending.has(card.view.id) && (link.phase === "syncing" || seen.has(card.view.id))) endLater(card);
    link = { phase: "synced", port };
    refreshAll();
  });
  port.onDisconnect.addListener(() => {
    if (link.phase === "offline" || link.port !== port) return;
    link = { phase: "offline" };
    seen.clear();
    pending = new Set();
    refreshAll();
    setTimeout(ensurePort, 1000);
  });
}

const ENDED_GRACE_MS = 1500;

function endLater(card: Card): void {
  setTimeout(() => {
    if (cards.get(card.view.id) !== card || !card.el.isConnected || card.view.outcome || pending.has(card.view.id) || ended.has(card.view.id)) return;
    ended.add(card.view.id);
    paint(card);
  }, ENDED_GRACE_MS);
}

function refreshAll(): void {
  for (const card of cards.values()) if (card.el.isConnected) paint(card);
}

export function resetSendConfirmCards(): void {
  for (const card of cards.values()) stopTick(card);
  cards.clear();
  const shelf = dock();
  shelf?.replaceChildren();
  if (shelf) shelf.hidden = true;
}

function stopTick(card: Card): void {
  if (!card.tick) return;
  clearInterval(card.tick);
  card.tick = 0;
}

function dock(): HTMLElement | null {
  return document.getElementById("confirm-dock");
}

function place(card: Card, live: boolean): void {
  const shelf = dock();
  const { el } = card;

  if (live && shelf) {
    if (el.parentElement !== shelf) shelf.append(el);
    shelf.hidden = shelf.childElementCount === 0;
    return;
  }

  if (shelf?.contains(el)) {
    const messages = document.getElementById("messages");
    if (messages && el.parentElement !== messages) messages.append(el);
    shelf.hidden = shelf.childElementCount === 0;
  }
}

function resultLine(card: Card, text: string, state: string): void {
  const { el, view } = card;
  stopTick(card);
  el.replaceChildren();
  el.dataset.sendConfirm = view.id;
  el.dataset.state = state;
  const line = document.createElement("p");
  line.className = "send-confirm-line";
  line.textContent = text;
  el.append(line);
  place(card, false);
}

function announce(text: string): void {
  const region = document.getElementById("confirm-announce");

  if (region) region.textContent = text;
}

function isSingleCheckbox(field: SendConfirmField): boolean {
  if (!("checked" in field)) return false;
  const { name, checked, unchecked, moreChecked, moreUnchecked } = field;
  return checked.length + unchecked.length === 1 && !moreChecked && !moreUnchecked && (checked[0] ?? unchecked[0]) === name;
}

function fieldText(field: SendConfirmField): string {
  if ("value" in field) return field.value === "" && field.changedSinceTakeover ? "已清空" : field.value;
  if ("picked" in field) return field.picked ?? "未选";
  const { checked, unchecked, moreChecked, moreUnchecked } = field;
  if (isSingleCheckbox(field)) return checked.length ? "已勾" : "未勾";

  const list = (words: string, names: string[], more = 0) => names.length || more ? `${words}：${names.join("、")}${more ? `${names.length ? "，" : ""}还有 ${more} 项未列出` : ""}` : "";

  return [list("已勾", checked, moreChecked), list("未勾", unchecked, moreUnchecked)].filter(Boolean).join("；");
}

function changedFieldsCount(fields: SendConfirmFields | undefined): number {
  return fields ? fields.items.filter(item => item.changedSinceTakeover).length : 0;
}

function fieldDetail(item: SendConfirmField): HTMLElement {
  const detail = document.createElement("dd");
  const current = fieldText(item);
  if (!item.changedSinceTakeover) {
    detail.textContent = current;
    return detail;
  }
  detail.dataset.changed = "true";
  const multiCheck = "checked" in item && !isSingleCheckbox(item);
  if (item.previousValue !== undefined && !multiCheck) {
    const diff = document.createElement("span");
    diff.className = "send-confirm-diff";
    const prev = document.createElement("span");
    prev.className = "send-confirm-prev";
    prev.textContent = item.previousValue === "" ? ("picked" in item ? "未选" : "空") : item.previousValue;
    const arrow = document.createElement("span");
    arrow.className = "send-confirm-arrow";
    arrow.setAttribute("aria-hidden", "true");
    arrow.textContent = "→";
    const now = document.createElement("span");
    now.className = "send-confirm-now";
    now.textContent = current;
    diff.append(prev, arrow, now);
    detail.append(diff);
    return detail;
  }
  const now = document.createElement("span");
  now.className = "send-confirm-now";
  now.textContent = current;
  const note = document.createElement("span");
  note.className = "send-confirm-prev-note";
  note.textContent = item.previousValue ?? "与填写时不同";
  detail.append(now, note);
  return detail;
}

function fieldList({ items, empty, omitted }: SendConfirmFields): HTMLElement {
  const list = document.createElement("dl");
  list.className = "send-confirm-fields";
  list.tabIndex = 0;

  const row = (name: string, text: string) => {
    const term = document.createElement("dt"), detail = document.createElement("dd");
    term.textContent = name;
    detail.textContent = text;
    list.append(term, detail);
  };

  for (const item of items) {
    if (!item.changedSinceTakeover) {
      row(item.name, fieldText(item));
      continue;
    }
    const term = document.createElement("dt");
    term.dataset.changed = "true";
    const tag = document.createElement("span");
    tag.className = "send-confirm-changed-tag";
    tag.textContent = "已变动";
    term.append(document.createTextNode(item.name), tag);
    list.append(term, fieldDetail(item));
  }
  if (empty.length) row("未填", empty.join("、"));
  if (omitted) row("其余", `还有 ${omitted} 栏没有列出，请看网页`);

  return list;
}

function paint(card: Card): void {
  const { view, el } = card;

  if (view.outcome) {
    if (view.outcome === "timeout" && card.announced) announce(OUTCOME_TEXT.timeout);
    const network = view.kind === "network";
    const text = commitText(view) ?? (view.outcome === "send"
      ? view.clicked ? (network ? NETWORK_SENT_TEXT : SENT_TEXT)[view.clicked] : network ? "你确认了访问" : "你确认了发送"
      : network && view.outcome === "decline" ? "你拒绝了这次后台访问" : OUTCOME_TEXT[view.outcome]);
    resultLine(card, text, "done");
    return;
  }

  if (ended.has(view.id)) {
    resultLine(card, "这次确认已经结束", "ended");
    return;
  }

  const live = pending.has(view.id);
  const rendered = JSON.stringify([view, live, card.answering]);
  // WHY: 重复同步会在按下和松开之间换掉按钮，让一次可信点击消失。
  if (card.rendered === rendered && el.childElementCount) { place(card, live); return; }
  card.rendered = rendered;
  el.dataset.sendConfirm = view.id;
  el.dataset.state = live ? "open" : "checking";
  el.replaceChildren();
  const copy = confirmCopy(view);
  const title = document.createElement("h2");
  title.className = "send-confirm-title";
  if (copy.kind === "send") {
    title.append(icon(Send), document.createTextNode(view.recipient?.trim() || view.label.trim() || "发送"));
    const site = document.createElement("p");
    site.className = "send-confirm-site";
    site.textContent = view.host;
    el.append(title, site);
  } else {
    title.textContent = copy.headline;
    el.append(title);
  }

  if (copy.impact) {
    const impact = document.createElement("p");
    impact.className = "send-confirm-impact";
    impact.textContent = copy.impact;
    el.append(impact);
  }

  const changedCount = changedFieldsCount(view.fields);
  if (view.fields) {
    if (changedCount > 0) {
      const note = document.createElement("p");
      note.className = "send-confirm-changed-note";
      note.setAttribute("role", "note");
      note.textContent = `有 ${changedCount} 栏在填写后有变动，提交前请核对。`;
      el.append(note);
    }
    el.append(fieldList(view.fields));
  } else if (copy.quote) {
    const quote = document.createElement("blockquote");
    quote.className = "send-confirm-quote";
    quote.textContent = copy.quote;
    el.append(quote);
  }

  if (copy.tech) {
    const details = document.createElement("details");
    details.className = "send-confirm-tech";
    const summary = document.createElement("summary");
    summary.textContent = "技术细节";
    const pre = document.createElement("pre");
    pre.textContent = [copy.tech.method, copy.tech.path, copy.tech.body].filter(Boolean).join("\n");
    details.append(summary, pre);
    el.append(details);
  }

  if (live) {
    card.armedAt ??= performance.now() + SEND_ARM_MS;
    const wait = document.createElement("p");
    wait.className = "send-confirm-wait";

    if (!card.announced) {
      card.announced = true;
      announce(changedCount > 0 ? `需要你确认：${copy.headline}，有 ${changedCount} 栏在填写后有变动` : `需要你确认：${copy.headline}`);
    }

    const tick = () => {
      const now = Date.now();
      wait.textContent = confirmCountdown(now, view.startedAt, view.expiresAt);
      const left = confirmSecondsLeft(now, view.startedAt, view.expiresAt);

      if (left > 0 && left <= 10 && !card.warned) {
        card.warned = true;
        announce("这次确认还剩 10 秒");
      }
    };
    tick();
    stopTick(card);
    card.tick = window.setInterval(tick, 1000);
    const acts = document.createElement("div");
    acts.className = "send-confirm-acts";
    acts.append(wait, button("decline", copy.no, card), button("send", copy.yes, card));
    el.append(acts);
  }

  place(card, live);
}

function button(choice: "send" | "decline", text: string, card: Card): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = choice === "send" ? "send-confirm-yes" : "send-confirm-no";
  b.textContent = text;
  b.disabled = card.answering;

  if (choice === "send") {
    const wait = (card.armedAt ?? 0) - performance.now();

    if (wait > 0) {
      b.toggleAttribute("data-arming", true);
      setTimeout(() => {
        b.toggleAttribute("data-arming", false);
        b.toggleAttribute("data-armed", true);
      }, wait);
    } else b.toggleAttribute("data-armed", true);
  }

  b.addEventListener("click", event => {
    if (!event.isTrusted || (choice === "send" && ((event.detail === 0 && document.activeElement !== b) || performance.now() < (card.armedAt ?? Infinity))) || card.answering || link.phase !== "synced" || !pending.has(card.view.id)) return;
    card.answering = true;
    link.port.postMessage({ id: card.view.id, choice });
    paint(card);
  });

  return b;
}

export function sendConfirmCard(raw: unknown): HTMLElement | null {
  if (!isSendConfirmView(raw)) return null;
  const known = cards.get(raw.id);

  if (known?.el.isConnected) {
    known.view = { ...known.view, ...raw };
    paint(known);

    return null;
  }

  const el = document.createElement("div");
  el.className = "send-confirm";
  el.setAttribute("role", "group");
  el.setAttribute("aria-label", raw.kind === "fill" ? "跨站填写确认" : "发送确认");
  const card: Card = { view: raw, el, answering: false };
  cards.set(raw.id, card);
  paint(card);

  if (link.phase === "synced" && !pending.has(raw.id)) endLater(card);

  queueMicrotask(ensurePort);

  return el;
}
