import {
  createElement as icon,
  Sparkles,
  X,
  RotateCcw,
  ChevronRight,
  Square,
  Check,
  Pause,
  Play,
  ArrowUpRight,
  TextQuote,
  ChevronLeft,
  MessageCircle,
  ArrowUp,
} from "lucide";
import {
  THOUGHT_READ,
  THOUGHT_REVEAL,
  THOUGHT_PORT,
  type IntentInput,
  type Reaction,
  type ThoughtEvent,
  type SourcePage,
  type Spec,
  type Choice,
} from "../../shared/thought.js";
import { activeTargetTab } from "../target-window.js";
import { ReactionHistory, reaction, continuedInput, REACTION_IDLE, MAX_REQUESTS, cleanText } from "./reactions.js";
import type { SceneOutput } from "./scene.js";
import { redactCredentialText } from "../../../../shared/untrusted.js";
import { evaluateCursorPrivacy, hasSecretText } from "../../../../shared/cursor-ask.js";

type Target = { tabId: number; url: string; windowId: number; conversation: string };
type Evidence = { tabId: number; url: string; page: SourcePage; stamp: string };
type Preview = {
  spec: Spec;
  frame: HTMLIFrameElement;
  origin: Evidence;
  values: Record<string, Choice>;
  before?: Record<string, Choice>;
  draft: string;
  visible: string;
  outcome?: string;
  extension: boolean;
  touched: boolean;
  worker: Worker;
  started: boolean;
};
type Opts = { input: HTMLTextAreaElement; connected(): boolean; conversation(): string; onToggle(): void; busy(): boolean };
const IDLE = 950;
const invalid = "这次生成的界面没法操作。原话还在，可以重新生成。";

function same(t: Target | undefined, tab: chrome.tabs.Tab | undefined, conversation: string) {
  return (
    !!t && !!tab && t.tabId === tab.id && t.url === tab.url && t.windowId === tab.windowId && t.conversation === conversation
  );
}

function createButton(title: string, graphic?: Parameters<typeof icon>[0], text = true) {
  const b = document.createElement("button");
  b.type = "button";
  b.title = title;
  b.setAttribute("aria-label", title);
  if (graphic) b.append(icon(graphic, { "aria-hidden": "true" }));
  if (text) b.append(title);
  return b;
}
async function readPage(t: Target): Promise<Evidence> {
  const stamp = crypto.randomUUID();
  const target = { tabId: t.tabId, frameIds: [0] };
  await chrome.scripting.executeScript({ target, files: ["content-thought.js"], injectImmediately: true });
  const response = await chrome.tabs.sendMessage(t.tabId, { type: THOUGHT_READ, stamp, url: t.url }, { frameId: 0 });
  if (response?.error === "sensitive") throw new Error("sensitive");
  if (!response?.page?.blocks?.length && !response?.page?.selected) throw new Error("empty");
  return { tabId: t.tabId, url: t.url, page: response.page, stamp };
}
function reusable(view: Preview) {
  if (!view.touched) return {};
  return Object.fromEntries(
    Object.entries(view.values).filter(
      ([key, value]) =>
        !hasSecretText(key) && (typeof value !== "string" || (redactCredentialText(value) === value && !hasSecretText(value))),
    ),
  );
}

function dispose(view: Preview | undefined) {
  view?.worker.terminate();
  view?.frame.remove();
}

async function reveal(origin: Evidence, id: number, quote?: string) {
  const result = await chrome.tabs
    .sendMessage(origin.tabId, { type: THOUGHT_REVEAL, stamp: origin.stamp, id, quote, url: origin.url }, { frameId: 0 })
    .catch(() => null);
  return !!result?.ok;
}
function shell(input: HTMLTextAreaElement) {
  const root = document.createElement("section");
  root.id = "thought";
  root.setAttribute("aria-label", "边写边想");
  const bar = document.createElement("div");
  bar.className = "th-bar";
  const entry = createButton("边写边想", Sparkles);
  entry.id = "thought-toggle";
  entry.setAttribute("aria-expanded", "false");
  const status = document.createElement("span");
  status.className = "th-status";
  status.setAttribute("role", "status");
  const update = createButton("重新生成", RotateCcw, false);
  const suspend = createButton("暂停自动生成", Pause, false);
  const close = createButton("关闭边写边想", X, false);
  const cancel = createButton("停止生成", Square, false);
  const panel = document.createElement("div");
  panel.className = "th-body";
  panel.hidden = true;
  const message = document.createElement("div");
  message.className = "th-info";
  const previous = createButton("返回上一步", ChevronLeft, false);
  previous.className = "th-previous";
  previous.hidden = true;
  const aside = document.createElement("div");
  aside.className = "th-aside";
  aside.hidden = true;
  aside.setAttribute("aria-live", "polite");
  const result = document.createElement("div");
  result.className = "th-result";
  const foot = document.createElement("div");
  foot.className = "th-foot";
  const refs = createButton("依据", TextQuote);
  const reply = createButton("补一句", MessageCircle);
  reply.className = "th-reply";
  reply.title = "说说刚才的感受，不改原草稿";
  const comment = document.createElement("div");
  comment.className = "th-comment";
  comment.hidden = true;
  const response = document.createElement("textarea");
  response.rows = 1;
  response.setAttribute("aria-label", "对这一步的想法");
  response.autocomplete = "off";
  response.placeholder = "哪里不对，或刚想到了什么…";
  response.maxLength = 240;
  const submit = createButton("接着想", ArrowUp, false);
  const cancelReply = createButton("收起补充", X, false);
  comment.append(response, submit, cancelReply);
  const apply = createButton("写入草稿", Check);
  const info = document.createElement("div");
  info.className = "th-refs";
  info.hidden = true;
  foot.append(refs, reply, apply);
  bar.append(entry, previous, status, cancel, suspend, update, close);
  panel.append(message, result, aside, comment, foot, info);
  root.append(bar, panel);
  input.before(root);
  return {
    root,
    bar,
    entry,
    previous,
    aside,
    reply,
    response,
    submit,
    comment,
    cancelReply,
    status,
    update,
    suspend,
    cancel,
    close,
    panel,
    message,
    result,
    foot,
    info,
    refs,
    apply,
  };
}

export function mountThought(options: Opts) {
  const input = options.input,
    ui = shell(input);
  let target: Target | undefined, current: Preview | undefined, staging: Preview | undefined;
  const trail = new ReactionHistory();
  const stack: Preview[] = [];
  let following = false;
  let generation = 0,
    serial = 0,
    requests = 0,
    lastRequest = 0,
    requestPort: chrome.runtime.Port | undefined;
  let timer = 0,
    networkTimer = 0,
    renderTimer = 0;
  let mode: "off" | "question" | "auto" | "once" | "paused" = "off";
  let working = false,
    composing = false,
    silent = false,
    armed = false;
  const idle = () => mode === "off" || mode === "question";
  function paint() {
    const on = !idle();
    ui.root.classList.toggle("th-on", mode !== "off");
    ui.root.classList.toggle("th-busy", working);
    ui.entry.setAttribute("aria-expanded", String(mode !== "off"));
    ui.entry.setAttribute("aria-pressed", String(on));
    ui.close.hidden = mode === "off";
    ui.previous.hidden = stack.length === 0;
    ui.cancel.hidden = !working;
    ui.suspend.hidden = !(mode === "auto" || mode === "paused") || working;
    const paused = mode === "paused";
    ui.suspend.replaceChildren(icon(paused ? Play : Pause, { "aria-hidden": "true" }));
    ui.suspend.title = paused ? "恢复自动生成" : "暂停自动生成";
    ui.suspend.setAttribute("aria-label", ui.suspend.title);
    ui.update.hidden = !on || working || !input.value.trim();
    ui.apply.hidden = !current?.outcome && !undoable;
    ui.reply.hidden =
      mode !== "auto" || (working && !following) || !ui.comment.hidden || !current || current.draft !== input.value.trim();
    ui.foot.hidden = !current || (ui.apply.hidden && ui.reply.hidden && !current.spec.refs.length);
    ui.message.hidden = !ui.message.hasChildNodes();
    ui.panel.hidden = ui.message.hidden && !current && !staging;
    ui.refs.hidden = !current?.spec.refs.length;
  }
  function say(message = "", extra?: HTMLButtonElement) {
    ui.message.replaceChildren();
    if (message) {
      const p = document.createElement("p");
      p.textContent = message;
      ui.message.append(p);
    }
    if (extra) ui.message.append(extra);
    paint();
  }
  function status(text: string) {
    ui.status.textContent = text;
    ui.status.title = text;
  }
  function discardStaging() {
    clearTimeout(renderTimer);
    dispose(staging);
    staging = undefined;
  }
  function clearAside() {
    ui.aside.replaceChildren();
    ui.aside.hidden = true;
  }
  function closeComment(erase = false) {
    ui.comment.hidden = true;
    ui.reply.setAttribute("aria-expanded", "false");
    if (erase) ui.response.value = "";
  }
  function stop() {
    following = false;
    closeComment();
    clearAside();
    clearTimeout(timer);
    clearTimeout(networkTimer);
    generation++;
    try {
      requestPort?.postMessage({ kind: "stop" });
      requestPort?.disconnect();
    } catch {}
    requestPort = undefined;
    working = false;
    discardStaging();
  }
  function forget() {
    closeComment(true);
    clearAside();
    for (const v of stack.splice(0)) dispose(v);
    dispose(current);
    current = undefined;
    ui.info.replaceChildren();
    ui.info.hidden = true;
  }
  function off() {
    trail.clear();
    serial++;
    stop();
    forget();
    inserted = "";
    undoable = false;
    armed = false;
    target = undefined;
    mode = "off";
    requests = 0;
    lastRequest = 0;
    status("");
    say();
    options.onToggle();
  }
  function fail(text: string) {
    stop();
    status(current ? "保留上次结果" : "未生成");
    say(text);
  }
  function show(next: Preview) {
    closeComment(true);
    ui.info.replaceChildren();
    ui.info.hidden = true;
    next.frame.hidden = false;
    current = next;

    next.frame.classList.remove("th-staging");
    next.frame.inert = false;
    ui.refs.lastChild!.textContent = `查看原文 · ${next.spec.refs.length}`;
    ui.refs.setAttribute("aria-label", ui.refs.lastChild!.textContent);
    ui.refs.setAttribute("aria-expanded", "false");
    resetApply();
    working = false;
    status(mode === "auto" ? "本页自动" : mode === "paused" ? "已暂停" : "仅此一次");
    say();
  }
  function ready(next: Preview) {
    clearTimeout(renderTimer);
    staging = undefined;
    if (next.extension && current) {
      current.worker.postMessage({ hidden: true });
      current.frame.inert = true;
      current.frame.hidden = true;
      stack.push(current);
      if (stack.length > 3) dispose(stack.shift());
    } else forget();
    show(next);
    ui.panel.scrollTop = 0;
  }
  function draw(spec: Spec, origin: Evidence, draft: string, extension = false) {
    const el = document.createElement("iframe");
    el.setAttribute("sandbox", "allow-scripts");
    el.title = spec.title;
    el.className = "th-staging";
    el.inert = true;
    el.referrerPolicy = "no-referrer";
    const worker = new Worker(chrome.runtime.getURL("thought-worker.js"), { type: "module" });
    const view: Preview = {
      frame: el,
      spec,
      worker,
      visible: "",
      extension,
      values: {},
      origin,
      draft,
      touched: false,
      started: false,
    };
    staging = view;
    const failure = () => {
      if (staging === view) fail(invalid);
      else if (current === view) {
        forget();
        fail(invalid);
      }
    };
    worker.onerror = failure;
    worker.onmessage = (event: MessageEvent<{ kind: string; scene: SceneOutput; action: boolean }>) => {
      if (current !== view && staging !== view) return;
      const { kind, scene, action } = event.data;
      if (kind === "error") {
        failure();
        return;
      }
      if (kind !== "scene") return;
      if (action) view.touched = true;
      if (action && current === view && mode === "auto" && !view.before)
        trail.changed(view.spec.title, view.values, scene.values);
      view.values = scene.values;
      const note = scene.note;
      if ((action || !view.outcome) && note !== view.outcome) {
        view.outcome = note;
        if (view === current) {
          resetApply();
          paint();
        }
      }
      view.frame.contentWindow?.postMessage({ kind: "draw", html: scene.html }, "*");
    };
    el.src = chrome.runtime.getURL("mini-app.html#thought");
    ui.result.append(el);
    paint();
    renderTimer = window.setTimeout(() => {
      if (staging === view) failure();
    }, 6000);
  }
  function mark(view: Preview, act: Reaction["action"], label: string, value?: unknown) {
    if (view !== current || mode !== "auto") return;
    const item = reaction(view.spec.title, act, label, value);
    if (!item) {
      if (act === "input") trail.discardUnfinishedInput();
      if (following) stop();
      clearTimeout(timer);
      status("这次调整仅在本地使用");
      paint();
      return;
    }
    const hint = cleanText(ui.aside.querySelector("span")?.textContent, 140);
    if (hint) item.hintShown = hint;
    if (!trail.remember(item)) return;
    if (view.before) trail.changed(view.spec.title, view.before, view.values);
    view.touched = true;
    if (input.value.trim() !== view.draft || composing || (working && !following)) return;
    stop();
    if (requests >= MAX_REQUESTS) {
      mode = "paused";
      status("已暂停");
      say("本页已连续生成 8 次。点播放可继续。");
      return;
    }
    status("本页自动");
    say();
    const ticket = generation;
    timer = window.setTimeout(
      () => {
        if (current === view && ticket === generation && mode === "auto" && input.value.trim() === view.draft) void run(true);
      },
      Math.max(REACTION_IDLE, 3500 - (Date.now() - lastRequest)),
    );
  }
  function offer(spec: Spec, origin: Evidence, draft: string) {
    const parent = current;
    if (!parent) return;
    clearAside();
    const line = spec.aside || spec.title;
    if (!cleanText(line, 180)) return;
    const text = document.createElement("span");
    text.textContent = line;
    if (spec.program) {
      const go = createButton(line, undefined, false);
      go.className = "th-expand";
      go.append(text, icon(ChevronRight, { "aria-hidden": "true" }));
      go.onclick = () => {
        if (parent !== current || draft !== input.value.trim()) return;
        stop();
        const entry = reaction(parent.spec.title, "opened", line);
        if (entry) trail.remember(entry);
        parent.touched = true;
        working = true;
        status("正在展开…");
        draw(spec, origin, draft, true);
      };
      ui.aside.append(go);
    } else ui.aside.append(text);
    const dismiss = createButton("收起这个想法", X, false);
    dismiss.className = "th-dismiss";
    dismiss.onclick = () => {
      const entry = reaction(parent.spec.title, "dismissed", line);
      if (entry) trail.remember(entry);
      clearAside();
    };
    ui.aside.append(dismiss);
    ui.aside.hidden = false;
    const bottom = ui.aside.getBoundingClientRect().bottom + ui.foot.offsetHeight;
    ui.panel.scrollTop += Math.max(0, bottom - ui.panel.getBoundingClientRect().bottom);
  }
  window.addEventListener("message", (event) => {
    const view =
      staging?.frame.contentWindow === event.source
        ? staging
        : current?.frame.contentWindow === event.source
          ? current
          : undefined;
    if (!view || !event.data || typeof event.data !== "object") return;
    const { miniApp, h, action, id } = event.data;
    if (miniApp === "ready" && staging === view && !view.started) {
      view.started = true;
      const prior = current ? reusable(current) : {};
      view.touched = !!Object.keys(prior).length;
      view.worker.postMessage({ program: view.spec.program, prior, width: view.frame.clientWidth });
    } else if (miniApp === "visible" && typeof event.data.text === "string") {
      view.visible = cleanText(event.data.text, 480);
    } else if (miniApp === "editing" && view === current && mode === "auto" && input.value.trim() === view.draft) {
      view.before ??= view.values;
      if (!working || following) {
        stop();
        status("本页自动");
        paint();
      }
    } else if (miniApp === "reaction" && view === current) {
      mark(view, event.data.kind, event.data.label, event.data.choice);
      view.before = undefined;
    } else if (miniApp === "height" && Number.isFinite(h)) {
      view.frame.style.height = Math.max(42, Math.min(850, h + 3)) + "px";
    } else if (miniApp === "mounted" && view === staging) {
      ready(view);
    } else if (miniApp === "error") {
      if (view === current) forget();
      fail(invalid);
    } else if (miniApp === "locate" && view === current && view.spec.refs.includes(id)) {
      const source = view.spec.sources.find((x) => x.id === id);
      void reveal(view.origin, id, source?.text || undefined).then((ok) => {
        if (ok && source?.text) mark(view, "source", source.text);
        if (!ok && current === view) status("原句已变化，请重新生成");
      });
    } else if (
      miniApp === "selection" &&
      view === current &&
      typeof event.data.text === "string" &&
      event.data.text.length <= 500
    ) {
      view.outcome = event.data.text.trim();
      mark(view, "select", event.data.text);
      resetApply();
      paint();
    } else if (miniApp === "interaction" && view === current && action && typeof action.type === "string") {
      view.worker.postMessage(action);
    }
  });
  function receive(ev: ThoughtEvent, origin: Evidence, draft: string) {
    if (ev.kind === "start") {
      status(following ? "正在结合刚才的操作…" : "正在理解这页…");
      return;
    }
    if (ev.kind === "title") {
      if (!following) status(ev.text);
      return;
    }
    clearTimeout(networkTimer);
    requestPort?.disconnect();
    requestPort = undefined;
    if (following) {
      if (ev.kind !== "error") ui.response.value = "";
      following = false;
      working = false;
      status(ev.kind === "error" ? "保留当前探索" : "本页自动");
      if (ev.kind === "ready") offer(ev.spec, origin, draft);
      paint();
      return;
    }
    if (ev.kind === "ready") {
      draw(ev.spec, origin, draft);
      return;
    }
    working = false;
    if (ev.kind === "empty") {
      forget();
      status("可以直接提问");
      say();
      return;
    }
    fail(
      {
        invalid,
        timeout: "这次等待时间过长，已中止。",
        model: "模型没有返回可用内容。请检查连接或稍后再试。",
        unavailable: "还没连上模型，请先连接后再试。",
        busy: "模型正在忙，稍后再试。",
      }[ev.reason],
    );
  }
  async function run(follow = false) {
    if (!target || idle() || composing) return;
    stop();
    if (follow && (!current || mode !== "auto" || requests >= MAX_REQUESTS || current.draft !== input.value.trim())) return;
    following = follow;
    const cycle = generation,
      t = target,
      draft = input.value.trim();
    if (!draft) {
      following = false;
      status("等你输入");
      say();
      return;
    }
    if (options.busy()) {
      following = false;
      status("回答结束后可手动生成");
      paint();
      return;
    }
    if (draft.length > 3000) {
      fail("草稿超过 3000 字，缩短后可生成。");
      return;
    }
    if (hasSecretText(draft) || redactCredentialText(draft) !== draft) {
      fail("草稿可能含有密钥，未发送。");
      return;
    }
    working = true;
    status(follow ? "正在结合刚才的操作…" : "读取当前页…");
    say();
    const valid = () => cycle === generation && target === t && input.value.trim() === draft;
    try {
      const tab = await activeTargetTab();
      if (!valid()) return;
      if (!same(t, tab, options.conversation())) {
        off();
        return;
      }
      const origin = await readPage(t);
      if (!valid()) return;
      let payload: IntentInput = { draft, page: origin.page };
      if (current && (current.touched || follow || current.draft !== draft)) {
        payload = continuedInput(
          payload,
          { title: current.spec.title, values: reusable(current), visible: current.visible, draft: current.draft },
          trail,
          follow,
        );
      }
      armed = false;
      requests++;
      lastRequest = Date.now();
      const port = chrome.runtime.connect({ name: THOUGHT_PORT });
      requestPort = port;
      port.onMessage.addListener((message: ThoughtEvent) => {
        if (valid() && requestPort === port) receive(message, origin, draft);
      });
      port.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        if (valid() && requestPort === port) fail("模型连接中断。草稿还在，点重新生成即可。");
      });
      networkTimer = window.setTimeout(() => {
        if (valid()) fail("模型暂时没有回应，已中止。");
      }, 38000);
      port.postMessage({ kind: "generate", input: payload });
    } catch (error) {
      if (!valid()) return;
      const why = error instanceof Error ? error.message : "";
      fail(
        why === "sensitive"
          ? "当前页含敏感内容，未发送。"
          : why === "empty"
            ? "页面上还没有可读的文字。可以先展开内容，再点重新生成。"
            : "暂时读不到这页。请在普通网页上重试。",
      );
    }
  }
  function changed() {
    if (idle() || silent || composing) return;
    if (inserted && !input.value.endsWith(inserted)) {
      inserted = "";
      resetApply();
    }
    stop();
    if (!input.value.trim()) {
      trail.clear();
      forget();
      status(mode === "auto" ? "本页自动" : "等你输入");
      say();
      return;
    }
    if (mode === "once" && armed) {
      status("停笔后生成一次");
      say();
      timer = window.setTimeout(() => void run(), IDLE);
      return;
    }
    if (mode !== "auto") {
      status(mode === "paused" ? "已暂停" : "点右侧重新生成");
      paint();
      return;
    }
    if (requests >= MAX_REQUESTS) {
      mode = "paused";
      status("已暂停");
      say("已连续生成 8 次。点播放可继续。");
      return;
    }
    status("停笔后生成");
    say();
    timer = window.setTimeout(() => void run(), Math.max(IDLE, 2400 - (Date.now() - lastRequest)));
  }
  async function ask() {
    if (mode !== "off") {
      off();
      return;
    }
    mode = "question";
    const turn = ++serial;
    paint();
    const tab = await activeTargetTab().catch(() => undefined);
    if (turn !== serial) return;
    if (!tab?.id || !tab.url || !/^https?:/.test(tab.url)) {
      say("请先打开一个有正文的网页，再开启边写边想。");
      return;
    }
    if (evaluateCursorPrivacy({ url: tab.url, visibleTextSample: "", hasPasswordInput: false }).blocked) {
      say("当前网页可能包含敏感信息，本页不自动生成。");
      return;
    }
    if (!options.connected()) {
      const connect = createButton("连接模型", ArrowUpRight);
      connect.onclick = () => {
        off();
        void chrome.runtime.openOptionsPage();
      };
      say("需要先连接模型才能生成交互界面。", connect);
      return;
    }
    target = { tabId: tab.id, url: tab.url, windowId: tab.windowId, conversation: options.conversation() };
    const consentTarget = target;
    status(new URL(tab.url).hostname);
    say(
      "主模型会收到本页摘录和草稿。「本页跟着我想」还会结合预览里的操作、选中文字和补充，在操作间歇判断是否接着想。每次判断消耗额度，连续最多 8 次，换页即关。",
    );
    const actions = document.createElement("div");
    actions.className = "th-consent";
    const once = createButton("只生成一次"),
      auto = createButton("本页跟着我想", ChevronRight);
    const enable = async (which: "auto" | "once") => {
      const now = await activeTargetTab().catch(() => undefined);
      if (turn !== serial || target !== consentTarget || !same(target, now, options.conversation())) {
        off();
        return;
      }
      mode = which;
      armed = which === "once";
      options.onToggle();
      ui.message.replaceChildren();
      status(which === "once" ? "仅此一次" : "本页自动");
      paint();
      input.focus({ preventScroll: true });
      if (input.value.trim()) void run();
      else if (which === "once") {
        status("停笔后生成一次");
        paint();
      }
    };
    once.onclick = () => void enable("once");
    auto.onclick = () => void enable("auto");
    actions.append(once, auto);
    ui.message.append(actions);
    paint();
  }
  ui.reply.onclick = () => {
    if (!current || mode !== "auto" || (working && !following) || current.draft !== input.value.trim()) return;
    if (following) {
      stop();
      status("本页自动");
    }
    clearTimeout(timer);
    ui.comment.hidden = false;
    ui.reply.setAttribute("aria-expanded", "true");
    paint();
    ui.response.focus();
  };
  ui.cancelReply.onclick = () => {
    closeComment();
    paint();
    ui.reply.focus();
  };
  ui.response.onkeydown = (e) => {
    e.stopPropagation();
    if (e.isComposing) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      ui.submit.click();
    }
    if (e.key === "Escape") {
      e.preventDefault();
      ui.cancelReply.click();
    }
  };
  ui.submit.onclick = () => {
    const value = ui.response.value.trim();
    if (!current || !value || mode !== "auto" || working || current.draft !== input.value.trim()) return;
    if (requests >= MAX_REQUESTS) {
      mode = "paused";
      closeComment();
      status("已暂停");
      say("本页已连续生成 8 次。点播放可继续。");
      return;
    }
    const label = ui.aside.querySelector("span")?.textContent || current.spec.title;
    const item = reaction(current.spec.title, "reply", label, value);
    if (!item) {
      status("补充可能含敏感内容，未发送");
      return;
    }
    trail.remember(item);
    current.touched = true;
    closeComment();
    void run(true);
  };
  ui.previous.onclick = () => {
    const old = stack.pop();
    if (!old) return;
    stop();
    if (current) {
      const entry = reaction(current.spec.title, "back", old.spec.title);
      if (entry) trail.remember(entry);
    }
    dispose(current);
    old.touched = true;
    old.draft = input.value.trim();
    old.worker.postMessage({ hidden: false });
    show(old);
  };
  ui.entry.onclick = () => void ask();
  ui.close.onclick = () => {
    off();
    input.focus({ preventScroll: true });
  };
  ui.update.onclick = () => void run();
  ui.cancel.onclick = () => {
    armed = false;
    stop();
    if (mode === "auto") mode = "paused";
    status("已中止");
    say();
  };
  ui.suspend.onclick = () => {
    stop();
    mode = mode === "auto" ? "paused" : "auto";
    requests = 0;
    status(mode === "paused" ? "已暂停" : "本页自动");
    say();
    if (mode === "auto" && current?.draft !== input.value.trim()) changed();
  };
  ui.refs.onclick = () => {
    if (!current) return;
    ui.info.hidden = !ui.info.hidden;
    ui.refs.setAttribute("aria-expanded", String(!ui.info.hidden));
    ui.info.replaceChildren();
    if (ui.info.hidden) return;
    const view = current;
    const { origin, spec } = current;
    for (const id of spec.refs) {
      const text = origin.page.blocks[id - 1]?.text;
      if (!text) continue;
      const excerpt = spec.sources.find((source) => source.id === id);
      const b = createButton(excerpt?.text || text);
      b.title = "回到网页原文";
      b.onclick = async () => {
        if (!(await reveal(origin, id, excerpt?.text || undefined)) && current?.origin === origin)
          status("原文已变化，请重新生成");
        else if (current === view) mark(view, "source", excerpt?.text || text);
      };
      ui.info.append(b);
    }
  };
  let inserted = "",
    undoable = false;
  function resetApply(undo = false) {
    undoable = undo;
    const title = undo ? "撤回写入" : inserted && input.value.endsWith(inserted) ? "更新草稿" : "写入草稿";
    ui.apply.replaceChildren(icon(undo ? RotateCcw : Check, { "aria-hidden": "true" }), title);
    ui.apply.setAttribute("aria-label", title);
    ui.apply.title = !undo && current?.outcome ? current.outcome : title;
    ui.apply.disabled = false;
  }
  ui.apply.onclick = () => {
    if (!current) return;
    stop();
    paint();
    const summary = current.outcome;
    if (!summary && !undoable) return;
    const original = inserted && input.value.endsWith(inserted) ? input.value.slice(0, -inserted.length) : input.value;
    const undo = undoable && !!inserted && input.value.endsWith(inserted);
    inserted = undo ? "" : `\n${summary}`;
    silent = true;
    try {
      input.value = original + inserted;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.focus({ preventScroll: true });
      input.setSelectionRange(input.value.length, input.value.length);
    } finally {
      silent = false;
    }
    if (mode === "auto") {
      const entry = reaction(current.spec.title, undo ? "undo" : "write", summary ?? "");
      if (entry) trail.remember(entry);
    }
    resetApply(!undo);
    current.draft = input.value.trim();
    paint();
    status(undo ? "已撤回" : "已写入，仍可修改");
  };
  input.addEventListener("input", changed);
  input.addEventListener("compositionstart", () => {
    composing = true;
    if (!idle()) stop();
  });
  input.addEventListener("compositionend", () => {
    composing = false;
    changed();
  });
  chrome.tabs.onActivated.addListener((info) => {
    if (target && info.windowId === target.windowId && info.tabId !== target.tabId) off();
  });
  chrome.tabs.onRemoved.addListener((id) => {
    if (id === target?.tabId) off();
  });
  chrome.tabs.onUpdated.addListener((id, info) => {
    if (id === target?.tabId && (info.status === "loading" || (info.url && info.url !== target.url))) off();
  });
  window.addEventListener("pagehide", () => {
    stop();
    forget();
    trail.clear();
  });
  paint();
  return {
    active: () => !idle(),
    reset: () => {
      if (mode !== "off") off();
    },
  };
}
