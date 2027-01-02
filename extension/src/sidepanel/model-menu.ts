import { isThinkingLevel, type ThinkingLevel, type ThinkingInfo, type ModelOption } from "../../../shared/protocol.js";
import { displayName, filterModels, groupModelsByProvider, providerLabel } from "./models.js";
import { servedModelKey } from "../../../shared/retired-models.js";
import { providerModelIcon } from "../shared/provider-icon.js";

const LEVEL: Record<string, string> = { off: "关", minimal: "最低", low: "低", medium: "中", high: "高", xhigh: "更高", max: "最高" };

const KEY = "sideagent.thinkingLevels";
const LEGACY_KEY = "sideagent.thinkingDeep";

export function readEffortChoices(raw: string | null): Record<string, ThinkingLevel> {
  try {
    const saved: unknown = JSON.parse(raw ?? '{}');
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return {};
    const choices = Object.entries(saved).filter((entry): entry is [string, ThinkingLevel] => entry[0].includes('/') && isThinkingLevel(entry[1]));
    return Object.fromEntries([...choices.map(([id, level]): [string, ThinkingLevel] => [servedModelKey(id), level]), ...choices]);
  } catch { return {}; }
}

const RECENT_KEY = "sideagent.recentModels";

const FIRST_LEVEL_MAX = 5;

const FIRST_LEVEL_MIN = 3;

const MENU_WIDTH = 280;

const MENU_INSET = 10;

const RAIL_ROOM = 50;

function readRecent(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");

    return Array.isArray(parsed) ? [...new Set(parsed.filter((id): id is string => typeof id === "string").map(servedModelKey))] : [];
  } catch {
    return [];
  }
}

const svg = (path: string, size = 16, stroke = 2) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;

const CHEVRON = svg('<path d="m6 15 6-6 6 6"/>', 10, 2.6);

const CHEVRON_RIGHT = svg('<path d="m9 6 6 6-6 6"/>', 14, 2);

const RESET_ICON = svg('<path d="M4 9a8 8 0 1 1 0 6M4 4v5h5"/>', 15, 2);

const CHECK = svg('<path d="M20 6 9 17l-5-5"/>', 16, 2.2);

function buildFixedPowerPanel(level: string | undefined): HTMLElement {
  const box = document.createElement("div");
  box.className = "mm-power mm-power-fixed";
  box.innerHTML = `<div class="mm-power-head"><div class="mm-power-title"><span class="mm-power-caption">思考强度</span>${level ? `<span class="mm-power-sep" aria-hidden="true">·</span><span class="mm-power-level"></span>` : ""}</div><span class="mm-power-fixed-note"></span></div>`;
  if (level) box.querySelector(".mm-power-level")!.textContent = level;
  box.querySelector(".mm-power-fixed-note")!.textContent = level ? "固定档位" : "不支持调节";
  return box;
}

function buildPowerPanel(
  thinking: NonNullable<ModelOption["thinking"]>,
  level: ThinkingLevel,
  base: ThinkingLevel | undefined,
  onSelect: (next: ThinkingLevel) => void,
): HTMLElement {
  const box = document.createElement("div");
  box.className = "mm-power";
  box.innerHTML = `<div class="mm-power-head"><div class="mm-power-title"><span class="mm-power-caption">思考强度</span><span class="mm-power-sep" aria-hidden="true">·</span><span class="mm-power-level"></span></div><button type="button" class="mm-power-reset" aria-label="恢复此模型默认档" title="恢复此模型默认档">${RESET_ICON}</button></div>
    <div class="mm-power-slider"><div class="mm-power-track"><div class="mm-power-fill"></div><div class="mm-power-ticks"></div></div><span class="mm-power-knob"></span><input type="range" min="0" step="1" aria-label="思考强度"></div><div class="mm-power-scale"></div><div class="mm-power-note"></div>`;
  const slider = box.querySelector<HTMLElement>(".mm-power-slider")!;
  const input = slider.querySelector("input")!;
  const scale = box.querySelector<HTMLElement>(".mm-power-scale")!;
  const maxIndex = thinking.levels.length - 1;
  const index = Math.max(0, thinking.levels.indexOf(level));
  input.max = String(maxIndex);
  const pos = (i: number) => `calc(14px + (100% - 28px) * ${i / maxIndex})`;
  const stops = thinking.levels.map((value, n) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "mm-power-stop";
    btn.tabIndex = -1;
    btn.style.left = pos(n);
    btn.textContent = LEVEL[value] ?? value;
    btn.addEventListener("click", () => { draw(n); onSelect(value); });
    return btn;
  });
  scale.replaceChildren(...stops);
  const draw = (i: number) => {
    const value = thinking.levels[i]!;
    input.value = String(i);
    input.setAttribute("aria-valuetext", `${LEVEL[value]} ${value}`);
    box.querySelector(".mm-power-level")!.textContent = LEVEL[value] ?? value;
    slider.style.setProperty("--effort-position", pos(i));
    slider.querySelector(".mm-power-ticks")!.replaceChildren(...thinking.levels.map((_, n) => {
      const tick = document.createElement("i");
      tick.classList.toggle("selected", n <= i);
      return tick;
    }));
    stops.forEach((btn, n) => btn.classList.toggle("active", n === i));
  };
  draw(index);
  box.querySelector(".mm-power-note")!.textContent = base && level !== base
    ? `从${LEVEL[base]}自动升至${LEVEL[level]} · 新任务回到${LEVEL[base]}`
    : "下次调用生效 · 按模型记住起始档";
  input.addEventListener("input", () => draw(Number(input.value)));
  input.addEventListener("change", () => onSelect(thinking.levels[Number(input.value)]!));
  input.addEventListener("pointerdown", () => slider.classList.add("dragging"));
  input.addEventListener("pointerup", () => slider.classList.remove("dragging"));
  input.addEventListener("pointercancel", () => { slider.classList.remove("dragging"); draw(index); });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); draw(index); slider.classList.remove("dragging"); }
    else if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(event.key)) event.stopPropagation();
  });
  return box;
}

const RING_FROM = 0.5;

interface ContextUsage { used: number; window: number; model: string }

const wan = (tokens: number) => { const v = tokens / 10_000; return String(v >= 100 ? Math.round(v) : Math.round(v * 10) / 10); };

function usageText(usage: ContextUsage): { head: string; figures: string; line: string; fraction: number } {
  const fraction = Math.min(1, usage.used / usage.window);
  const percent = Math.round(fraction * 100);
  const head = `对话用量 ${percent === 0 ? "不到 1" : percent}%`;
  const figures = `（约 ${wan(usage.used)} 万 / ${wan(usage.window)} 万字）`;

  return { head, figures, line: head + figures, fraction };
}

const FULL_NOTE = "对话太长时，会尝试精简网页内容；仍超限会提示。";

interface ModelMenu {
  update(model: string | undefined, models: ModelOption[] | undefined): void;
  thinking(value: ThinkingInfo): void;
  reset(): void;
  connected(): void;
  usage(value: ContextUsage | null): void;
}

export function mountModelMenu(options: { composer: HTMLElement; after: HTMLElement; sendThinking: (model: string, level: ThinkingLevel | null, restore?: true) => void; setModel: (id: string) => void }): ModelMenu {
  const chip = document.createElement("button");
  chip.id = "think-chip";
  chip.type = "button";
  chip.hidden = true;
  chip.title = "模型与思考强度";
  chip.setAttribute("aria-haspopup", "dialog");
  chip.setAttribute("aria-expanded", "false");
  options.after.after(chip);

  const pop = document.createElement("div");
  pop.id = "ctx-pop";
  pop.setAttribute("aria-hidden", "true");
  pop.innerHTML = `<div class="ctx-model"></div><div class="ctx-line"><span></span><span class="ctx-figures"></span></div><div class="ctx-bar"><b></b></div><div class="ctx-note"></div>`;
  pop.querySelector(".ctx-note")!.textContent = FULL_NOTE;
  options.composer.append(pop);

  const menu = document.createElement("div");
  menu.id = "think-menu";
  menu.setAttribute("role", "dialog");
  menu.setAttribute("aria-label", "模型与思考");
  menu.tabIndex = -1;
  menu.inert = true;
  menu.innerHTML = `<div class="mm-views"><div class="mm-view mm-main"></div><div class="mm-view mm-all">
    <div class="mm-head"><button type="button" class="mm-back" aria-label="返回">${svg('<path d="m15 18-6-6 6-6"/>')}</button>
    <label class="mm-search"><input type="text" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="mm-list" placeholder="搜索全部模型" aria-label="搜索全部模型" autocomplete="off" spellcheck="false"></label></div>
    <div id="mm-list" class="mm-list" role="listbox" aria-label="全部模型"></div><div class="mm-none" hidden></div></div></div><div class="mm-status" role="status" aria-live="polite" aria-atomic="true"></div>`;
  options.composer.append(menu);

  const rail = document.createElement("div");
  rail.id = "mm-rail";
  rail.setAttribute("aria-hidden", "true");
  options.composer.append(rail);
  let railFits = false;
  let jumped: string | undefined;

  const main = menu.querySelector<HTMLElement>(".mm-main")!;
  const all = menu.querySelector<HTMLElement>(".mm-all")!;
  const list = menu.querySelector<HTMLElement>(".mm-list")!;
  const none = menu.querySelector<HTMLElement>(".mm-none")!;
  const search = menu.querySelector<HTMLInputElement>(".mm-search input")!;
  const status = menu.querySelector<HTMLElement>(".mm-status")!;

  let chosen: Record<string, ThinkingLevel> = {};
  let actual: ThinkingInfo | null = null;
  let legacy: boolean | undefined;
  try {
    chosen = readEffortChoices(localStorage.getItem(KEY));
    const previous = localStorage.getItem(LEGACY_KEY);
    if (previous !== null) legacy = previous === '1';
  } catch {  }
  const saveChoices = () => { try { localStorage.setItem(KEY,JSON.stringify(chosen)); } catch {  } };

  let current: string | undefined;
  let models: ModelOption[] = [];
  let view: "main" | "all" = "main";
  let usage: ContextUsage | null = null;

  const currentOption = () => models.find((m) => m.id === current);
  const shownUsage = () => usage && usage.model === current ? usage : null;
  const baseLevel = () => current ? chosen[current] ?? currentOption()?.thinking?.default : undefined;
  const shownLevel = () => actual && actual.model === current ? actual.actual : baseLevel();

  let recent = readRecent();

  const firstLevel = () => {
    if (models.length <= FIRST_LEVEL_MAX) return models;
    const byId = new Map(models.map((m) => [m.id, m]));
    const provider = currentOption()?.provider;
    const ids = new Set([current, ...recent, ...models.filter((m) => m.featured === true).map((m) => m.id)].filter((id): id is string => Boolean(id && byId.has(id))));

    for (const m of models) {
      if (ids.size >= FIRST_LEVEL_MIN) break;

      if (m.provider === provider) ids.add(m.id);
    }

    return [...ids].slice(0, FIRST_LEVEL_MAX).map((id) => byId.get(id)!);
  };

  const row = (m: ModelOption, note?: string) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "mm-row";
    button.dataset.model = m.id;
    button.setAttribute("role", "menuitemradio");
    button.setAttribute("aria-checked", String(m.id === current));
    button.innerHTML = `<span class="mm-name"></span><span class="mm-desc"></span><span class="mm-check">${CHECK}</span>`;
    button.querySelector(".mm-name")!.textContent = displayName(m);
    button.querySelector(".mm-desc")!.textContent = note ?? providerLabel(m.provider);

    return button;
  };

  const paintChip = (changed?: "name" | "level") => {
    const option = currentOption();
    chip.hidden = !current;

    if (!current) return;
    const name = option ? displayName(option) : current.slice(current.lastIndexOf("/") + 1);
    const value = shownLevel();
    const level = option?.thinking && value ? LEVEL[value] : "";
    const shown = shownUsage();
    const used = shown ? usageText(shown) : null;
    const ring = used && used.fraction >= RING_FROM;
    chip.classList.toggle("ringed", Boolean(ring));
    chip.innerHTML = `<span class="think-model"></span>${level ? `<span class="think-sep">·</span><span class="think-level"></span>` : ""}${ring ? `<span class="think-ring" aria-hidden="true"></span>` : ""}${CHEVRON}`;
    chip.querySelector(".think-model")!.textContent = name;

    if (option) chip.prepend(providerModelIcon(option.provider, option.modelId, providerLabel(option.provider)));

    if (ring) chip.querySelector<HTMLElement>(".think-ring")!.style.setProperty("--ctx-fill", used.fraction.toFixed(3));
    const label = `模型：${name}${level ? ` · ${level}` : ""}`;
    chip.setAttribute("aria-label", used ? `${label}。${used.line}` : label);

    if (used) chip.removeAttribute("title");
    else chip.title = label;
    pop.querySelector(".ctx-model")!.textContent = label;
    pop.querySelector(".ctx-line span")!.textContent = used?.head ?? "";
    pop.querySelector(".ctx-figures")!.textContent = used?.figures ?? "";
    pop.querySelector<HTMLElement>(".ctx-bar b")!.style.width = `${((used?.fraction ?? 0) * 100).toFixed(1)}%`;

    if (!used) showPop(false);

    if (level) chip.querySelector(".think-level")!.textContent = level;
    chip.classList.toggle("deep", Boolean(level) && !["off","minimal","low"].includes(value ?? ""));

    if (changed) chip.querySelector(changed === "name" ? ".think-model" : ".think-level")?.classList.add("think-swap");
  };

  const showPop = (on: boolean) => {
    const visible = on && Boolean(shownUsage()) && !chip.hidden && !isOpen();

    if (visible) {
      const box = options.composer.getBoundingClientRect();
      const at = chip.getBoundingClientRect().left - box.left;
      pop.style.left = `${Math.max(8, Math.min(at, box.width - pop.offsetWidth - 8))}px`;
    }
    pop.classList.toggle("show", visible);
  };

  const mainRow = (m: ModelOption) => {
    const r = row(m);
    r.classList.add("mm-marked");
    r.tabIndex = -1;
    r.prepend(providerModelIcon(m.provider, m.modelId, providerLabel(m.provider)));

    return r;
  };

  const paintMain = () => {
    const option = currentOption();
    const thinking = option?.thinking;
    const hasPower = Boolean(option && thinking && thinking.levels.length >= 2);
    const limit = option ? FIRST_LEVEL_MIN : FIRST_LEVEL_MAX;
    const entries: HTMLElement[] = firstLevel().slice(0, limit).map(mainRow);
    if (models.length > entries.length) {
      const more = document.createElement("button");
      more.type = "button";
      more.className = "mm-row mm-more mm-model-link";
      more.setAttribute("role", "menuitem");
      more.tabIndex = -1;
      more.innerHTML = `<span class="mm-name">全部模型</span><span class="mm-chev">${CHEVRON_RIGHT}</span>`;
      entries.push(more);
    }
    const initial = entries.find((el) => el.getAttribute("aria-checked") === "true") ?? entries[0];
    if (initial) initial.tabIndex = 0;
    const menuList = document.createElement("div");
    menuList.className = "mm-main-list";
    menuList.setAttribute("role", "menu");
    menuList.setAttribute("aria-label", "切换模型");
    menuList.replaceChildren(...entries);

    if (!option) {
      main.replaceChildren(menuList);
      return;
    }

    if (!hasPower || !thinking) {
      const fixedValue = thinking?.levels[0];
      const fixedLabel = fixedValue && fixedValue !== "off" ? (LEVEL[fixedValue] ?? fixedValue) : undefined;
      main.replaceChildren(buildFixedPowerPanel(fixedLabel), document.createElement("hr"), menuList);
      return;
    }
    const level = shownLevel() ?? thinking.default;
    const base = actual && actual.model === current ? actual.base : baseLevel();
    const power = buildPowerPanel(thinking, level, base, (next) => setLevel(next));
    main.replaceChildren(power, document.createElement("hr"), menuList);
  };

  const listRow = (m: ModelOption, index: number) => {
    const r = row(m);
    r.id = `mm-opt-${index}`;
    r.setAttribute("role", "option");
    r.removeAttribute("aria-checked");
    r.setAttribute("aria-selected", String(m.id === current));
    r.tabIndex = -1;
    r.querySelector(".mm-desc")!.remove();
    r.prepend(providerModelIcon(m.provider, m.modelId, providerLabel(m.provider)));

    return r;
  };

  const section = (label: string, items: ModelOption[], groupIndex: number, startOptionIndex: number, provider?: string) => {
    const box = document.createElement("div");
    box.className = "mm-section";
    box.setAttribute("role", "group");
    const groupId = `mm-group-${groupIndex}`;
    box.setAttribute("aria-labelledby", groupId);
    const head = document.createElement("div");
    head.className = "mm-group";
    head.id = groupId;
    const inner = document.createElement("div");
    inner.className = "mm-group-inner";

    if (provider) {
      box.dataset.provider = provider;
      inner.append(providerModelIcon(provider, "", label));
    }
    inner.append(label);
    head.append(inner);
    box.append(head, ...items.map((item, offset) => listRow(item, startOptionIndex + offset)));

    return box;
  };

  const railButton = (provider: string) => {
    const button = document.createElement("button");
    button.type = "button";
    button.tabIndex = -1;
    button.dataset.provider = provider;
    button.title = providerLabel(provider);
    button.append(providerModelIcon(provider, "", providerLabel(provider)));

    return button;
  };

  const paintAll = () => {
    const hits = filterModels(models, search.value);
    rail.replaceChildren();
    jumped = undefined;
    search.removeAttribute("aria-activedescendant");

    if (!hits.length) {
      const empty = `没有叫“${search.value.trim()}”的模型`;
      list.replaceChildren();
      list.hidden = true;
      none.textContent = empty;
      none.hidden = false;
      search.setAttribute("aria-expanded", "false");
      if (isOpen() && view === "all") status.textContent = empty;

      return;
    }

    list.hidden = false;
    none.hidden = true;
    status.textContent = "";
    search.setAttribute("aria-expanded", String(isOpen() && view === "all"));

    if (search.value.trim()) return list.replaceChildren(...hits.map((m, i) => listRow(m, i)));
    const groups = groupModelsByProvider(hits);
    const featured = hits.filter((m) => m.featured === true);
    let optionIndex = 0;
    let groupIndex = 0;
    const top = featured.some((m) => m.id !== current) ? [section("推荐", featured, groupIndex++, optionIndex)] : [];
    if (top.length) optionIndex += featured.length;
    const sections = groups.map((group) => {
      const built = section(providerLabel(group.provider), group.models, groupIndex++, optionIndex, group.provider);
      optionIndex += group.models.length;
      return built;
    });
    list.replaceChildren(...top, ...sections);

    if (groups.length > 1) rail.replaceChildren(...groups.map((group) => railButton(group.provider)));
  };

  const rows = () => [...(view === "main" ? main : list).querySelectorAll<HTMLButtonElement>(".mm-row")];

  const highlight = (index: number | null, scroll = true, focus = false) => {
    const items = rows();
    const at = index === null || !items.length ? -1 : ((index % items.length) + items.length) % items.length;
    items.forEach((el, i) => {
      el.classList.toggle("mm-nav", i === at);
      if (view === "main") el.tabIndex = i === at ? 0 : -1;
    });
    const active = items[at];
    if (view === "all") {
      if (active?.id) search.setAttribute("aria-activedescendant", active.id);
      else search.removeAttribute("aria-activedescendant");
    } else if (focus && active) {
      active.focus({ preventScroll: true });
    }
    if (scroll && active) active.scrollIntoView({ block: "nearest" });
  };

  const highlighted = () => rows().findIndex((el) => el.classList.contains("mm-nav"));

  const isOpen = () => menu.classList.contains("open");

  const syncRail = () => {
    const sections = [...list.querySelectorAll<HTMLElement>(".mm-section[data-provider]")];
    const at = jumped ?? sections.filter((el) => el.offsetTop <= list.scrollTop + 2).at(-1)?.dataset.provider;
    rail.classList.toggle("show", isOpen() && view === "all" && railFits && list.scrollTop > 0 && rail.childElementCount > 0);

    for (const button of rail.querySelectorAll("button")) button.setAttribute("aria-current", String(button.dataset.provider === at));
  };

  const fit = () => {
    menu.style.height = `${(view === "main" ? main : all).offsetHeight}px`;
    rail.style.height = menu.style.height;
    syncRail();
  };

  const place = () => {
    const box = options.composer.getBoundingClientRect();
    const left = Math.max(MENU_INSET, Math.min(chip.getBoundingClientRect().left - box.left, box.width - MENU_WIDTH - MENU_INSET));
    options.composer.style.setProperty("--mm-left", `${left}px`);
    railFits = box.left + left >= RAIL_ROOM;
  };

  const show = (next: "main" | "all", seed?: string) => {
    view = next;
    menu.classList.toggle("mm-in-all", next === "all");
    main.inert = next !== "main";
    all.inert = next !== "all";
    search.setAttribute("aria-expanded", String(isOpen() && next === "all" && !list.hidden));

    if (next === "all") {
      if (seed !== undefined) search.value = seed;
      paintAll();
      search.focus({ preventScroll: true });
    } else {
      status.textContent = "";
      search.removeAttribute("aria-activedescendant");
      paintMain();
      menu.focus({ preventScroll: true });
    }

    fit();
    highlight(next === "all" && search.value.trim() ? 0 : null);
  };

  const open = (on: boolean, viaKeyboard = false) => {
    if (on === isOpen()) return;

    const hadFocus = menu.contains(document.activeElement);
    menu.inert = !on;

    if (on) {
      place();
      search.value = "";
      paintAll();
      list.scrollTop = 0;
      menu.classList.add("mm-instant");
      show("main");
      requestAnimationFrame(() => menu.classList.remove("mm-instant"));
    }

    menu.classList.toggle("open", on);
    chip.setAttribute("aria-expanded", String(on));
    search.setAttribute("aria-expanded", String(on && view === "all" && !list.hidden));

    if (on) showPop(false);

    if (on && viaKeyboard) {
      const sliderInput = main.querySelector<HTMLInputElement>(".mm-power-slider input");
      if (sliderInput) {
        sliderInput.focus({ preventScroll: true });
      } else {
        const items = rows();
        if (items.length) {
          const checked = items.findIndex((el) => el.getAttribute("aria-checked") === "true");
          highlight(checked >= 0 ? checked : 0, true, true);
        }
      }
    }

    if (!on) {
      status.textContent = "";
      search.removeAttribute("aria-activedescendant");
      syncRail();
    }

    if (!on && hadFocus) chip.focus({ preventScroll: true });
  };

  const pick = (id: string) => {
    rows().forEach((el) => el.setAttribute(el.getAttribute("role") === "option" ? "aria-selected" : "aria-checked", String(el.dataset.model === id)));
    open(false);

    if (id === current) return;
    recent = [id, current, ...recent].filter((other, i, all): other is string => Boolean(other) && all.indexOf(other) === i).slice(0, FIRST_LEVEL_MAX - 1);

    try { localStorage.setItem(RECENT_KEY, JSON.stringify(recent)); } catch {  }
    options.setModel(id);
  };

  const setLevel = (level: ThinkingLevel | null) => {
    if (!current || level !== null && !currentOption()?.thinking?.levels.includes(level)) return;
    if (level === null) chosen = Object.fromEntries(Object.entries(chosen).filter(([id]) => servedModelKey(id) !== current));
    else chosen[current] = level;
    saveChoices();
    options.sendThinking(current,level);
  };

  chip.onclick = (event) => { open(!isOpen(), event.detail === 0); };
  chip.addEventListener("pointerenter", () => showPop(true));
  chip.addEventListener("pointerleave", () => showPop(false));
  chip.addEventListener("focus", () => { if (chip.matches(":focus-visible")) showPop(true); });
  chip.addEventListener("blur", () => showPop(false));
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !pop.classList.contains("show")) return;
    event.preventDefault();
    event.stopPropagation();
    showPop(false);
  }, true);

  menu.addEventListener("click", (event) => {
    const target = event.target as Element;
    if (target.closest(".mm-power-reset")) return setLevel(null);
    if (target.closest(".mm-model-link")) return show("all");

    if (target.closest(".mm-back")) return show("main");
    const hit = target.closest<HTMLButtonElement>(".mm-row");

    if (!hit) return;

    if (hit.dataset.model && models.length) pick(hit.dataset.model);
  });

  menu.addEventListener("pointermove", (event) => {
    const hit = (event.target as Element).closest(".mm-row");

    if (hit) highlight(rows().indexOf(hit as HTMLButtonElement), false, false);
  });
  menu.addEventListener("pointerleave", () => highlight(null, false, false));

  search.addEventListener("input", () => { paintAll(); list.scrollTop = 0; fit(); highlight(search.value.trim() ? 0 : null); });

  list.addEventListener("scroll", syncRail, { passive: true });
  for (const type of ["wheel", "pointerdown", "keydown"]) menu.addEventListener(type, () => { jumped = undefined; }, { passive: true });
  rail.addEventListener("mousedown", (event) => event.preventDefault());
  rail.addEventListener("click", (event) => {
    const provider = (event.target as Element).closest<HTMLButtonElement>("button")?.dataset.provider;
    const target = [...list.querySelectorAll<HTMLElement>(".mm-section")].find((el) => el.dataset.provider === provider);

    jumped = provider;
    syncRail();

    if (target) list.scrollTo({ top: target.offsetTop, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  });

  menu.addEventListener("keydown", (event) => {
    const key = event.key;

    if (key === "Escape") {
      event.preventDefault();
      event.stopPropagation();

      if (view === "all") show("main");
      else open(false);

      return;
    }

    if (key === "ArrowDown" || key === "ArrowUp") {
      const items = rows();
      if (!items.length) return;
      event.preventDefault();
      const at = highlighted();
      highlight(at < 0 ? (key === "ArrowDown" ? 0 : -1) : at + (key === "ArrowDown" ? 1 : -1), true, view === "main");

      return;
    }

    if ((key === "Home" || key === "End") && view === "main" && rows().length) {
      event.preventDefault();
      highlight(key === "Home" ? 0 : -1, true, true);

      return;
    }

    if (key === "Enter" && !event.isComposing && (document.activeElement === menu || document.activeElement === search) && highlighted() >= 0) {
      event.preventDefault();
      rows()[highlighted()]!.click();

      return;
    }

    if (key === "ArrowRight" && view === "main" && rows()[highlighted()]?.classList.contains("mm-more")) return show("all");

    if (key === "ArrowLeft" && view === "all" && !search.value) return show("main");

    if (view === "main" && key.length === 1 && key !== " " && !event.metaKey && !event.ctrlKey && !event.altKey && models.length > firstLevel().length) {
      event.preventDefault();
      show("all", key);
    }
  });

  document.addEventListener("click", (event) => {
    const path = event.composedPath();

    if (isOpen() && !path.includes(menu) && !path.includes(chip) && !path.includes(rail)) open(false);
  });

  const repaint = () => {
    const focusSlider = document.activeElement?.matches('.mm-power-slider input') ?? false;
    paintChip();

    if (!current && !models.length) return open(false);

    if (!isOpen()) return;

    if (view === "all") paintAll();
    else paintMain();
    fit();
    if (focusSlider) main.querySelector<HTMLInputElement>('.mm-power-slider input')?.focus({preventScroll:true});
  };

  window.addEventListener('storage', event => {
    if (event.key !== KEY) return;
    chosen = readEffortChoices(event.newValue);
    repaint();
  });

  return {
    update(model, next) {
      const renamed = model !== undefined && model !== current && current !== undefined;
      current = model ?? current;
      models = (next ?? models).map(option => {
        const thinking = option.thinking;
        if (!thinking || !Array.isArray(thinking.levels) || !thinking.levels.every(isThinkingLevel) || !isThinkingLevel(thinking.default) || !thinking.levels.includes(thinking.default)) {
          const {thinking: _invalid, ...rest} = option;
          return rest;
        }
        return option;
      });
      if (legacy !== undefined && models.length) {
        for (const option of models) if (option.thinking && !chosen[option.id]) {
          const levels = option.thinking.levels;
          const ceiling = legacy ? 'high' : 'low';
          const order = Object.keys(LEVEL);
          chosen[option.id] = levels.filter(level => order.indexOf(level) <= order.indexOf(ceiling)).at(-1) ?? levels[0]!;
        }
        legacy = undefined; saveChoices();
        try { localStorage.removeItem(LEGACY_KEY); } catch {  }
      }
      repaint();

      if (renamed) paintChip("name");
    },
    reset() {
      current = undefined;
      models = [];
      actual = null;
      repaint();
    },
    connected() {
      for (const [model,level] of Object.entries(chosen)) options.sendThinking(model,level,true);
    },
    thinking(value) {
      if (typeof value.model !== 'string' || !isThinkingLevel(value.base) || !isThinkingLevel(value.actual)) return;
      actual = value;
      repaint();
    },
    usage(value) {
      usage = value;
      paintChip();
    },
  };
}
