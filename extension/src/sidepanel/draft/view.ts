import { clamp, inFilter, tenth, type Source, type Scope, type Clip, type Columns } from "../../shared/draft-scope.js";
import { readDraft, rewrite, type Field, type Mark, type Reading } from "./language.js";
import { exportRange, renderPlot } from "./plot.js";
import { axisOf, describeRows, metricName, recentRows } from "./table-intent.js";

type Changes = Partial<Record<Field, string>>;
interface Host {
  input: HTMLTextAreaElement;
  show(scope: Scope | null, origin: string): void;
  filmstrip?: string;
  choose?(index: number): void;
  selectCells?(enabled: boolean): void;
  tableTitles?(): string[];
  sourceIndex?(): number;
  reveal?(): void;
  pin?(): void;
  frozen?(): boolean;
  position?(): number;
}

const choice = (key: string, label: string) => `<button type="button" data-choice="${key}">${label}</button>`;
const rail = (name: string, title: string, min: number, max: number, step = 1) =>
  `<input type="range" data-rail="${name}" aria-label="${title}" min="${min}" max="${max}" step="${step}">`;
const span = (max: number, isVideo: boolean) =>
  `<div class="sd-band"><div class="sd-range"></div>${rail("first", isVideo ? "起始秒数" : "开始月份", 0, max, isVideo ? 0.1 : 1)}${rail("last", isVideo ? "结束秒数" : "结束月份", 0, max, isVideo ? 0.1 : 1)}</div>`;

function body(s: Source) {
  if (s.kind === "video")
    return `<div class="sd-options">${choice("film", "整段视频")}${choice("still", "当前画面")}${s.article ? choice("article", "原帖正文") : ""}</div><div class="sd-note"></div>
    <div class="sd-trimmer">${span(s.duration, true)}<div class="sd-legend"><span></span>${choice("reset", "恢复整段")}<span></span></div></div>`;
  if (s.kind === "homes") {
    const prices = s.items.map((r) => r.price),
      areas = s.items.map((r) => r.area);
    const lo = Math.max(0, Math.floor(Math.min(...prices) / 500) * 500 - 500),
      hi = Math.ceil(Math.max(...prices) / 500) * 500;
    return `<div class="sd-filters"><label>月租上限<output></output>${rail("cash", "月租上限", lo, hi, 50)}</label>
      <label>最小面积<output></output>${rail("size", "最小面积", 0, Math.ceil(Math.max(...areas) / 5) * 5)}</label>
      <label class="sd-check"><input type="checkbox" aria-label="只看近地铁">只看近地铁</label></div>`;
  }
  const axis = axisOf(s);
  const metric =
    s.columns.length <= 3
      ? `<div class="sd-options">${s.columns.map((_, i) => choice("col" + i, "")).join("")}</div>`
      : '<select class="sd-field" aria-label="选择指标"></select>';
  const n = s.rows.length;
  const presets = [3, 6, 12].filter((v) => v < n && recentRows(s, v)).slice(0, 2);
  const choices = [...presets, n]
    .map((v) => choice("months" + v, v === n ? "全部" : axis === "row" ? `前${v}行` : `近${v}${axis === "month" ? "月" : "年"}`))
    .join("");
  return `<div class="sd-sheet"><select aria-label="选择原表"></select>${choice("locate", "看原表")}</div>
    ${metric}<div class="sd-graph"></div>${span(n - 1, false)}
    <div class="sd-presets">${choices}<span></span>${choice("line", "折线")}${choice("bars", "柱状")}</div>
    <div class="sd-actions">${choice("cells", "在原表拖选")}${choice("pin", "固定表格")}<span></span>${choice("csv", "导出 CSV")}</div>`;
}

function paintTokens(root: HTMLElement, text: string, marks: Mark[], commit: boolean) {
  const was = new Set([...root.querySelectorAll("mark")].map((e) => e.dataset.field));
  const nodes: (string | HTMLElement)[] = [];
  let end = 0;
  for (const m of marks) {
    nodes.push(text.slice(end, m.from));
    const tag = document.createElement("mark");
    tag.dataset.field = m.field;
    if (!was.has(m.field)) tag.classList.add("sd-enter");
    if (commit && m.field === "target") tag.classList.add("sd-picked");
    tag.textContent = text.slice(m.from, m.to);
    nodes.push(tag);
    end = m.to;
  }
  nodes.push(text.slice(end) + "\u200b");
  root.replaceChildren(...nodes);
}

function options(select: HTMLSelectElement, names: string[], index: number) {
  select.replaceChildren(...names.map((name, i) => new Option(name, String(i))));
  select.selectedIndex = index;
}
function head(label: string) {
  return label.length < 12 ? label : label.slice(0, 10) + "…";
}
export function mountLiveDraft(host: Host) {
  const { input } = host;
  const pane = document.createElement("div");
  pane.className = "sd-drawer";
  pane.innerHTML = `<div><section aria-label="调整提问范围"><div class="sd-line"><strong role="status"></strong><small></small><button type="button" aria-label="收起预览" title="收起预览">×</button></div><div class="sd-body"></div></section></div>`;
  const mirror = document.createElement("div");
  mirror.className = "sd-mirror";
  mirror.setAttribute("aria-hidden", "true");
  input.before(pane, mirror);
  const take = <T extends HTMLElement = HTMLElement>(sel: string) => pane.querySelector<T>(sel)!;
  const railOf = (id: string) => take<HTMLInputElement>(`[data-rail="${id}"]`);
  const button = (id: string) => take<HTMLButtonElement>(`[data-choice="${id}"]`);
  const frame = take(".sd-body");
  let source: Source | null = null,
    current: Reading | null = null;
  let busy = false,
    closed = false,
    mode = "",
    picked = false,
    selecting = false;
  let selectedText = "";
  function setSelecting(value: boolean) {
    selecting = value;
    const btn = button("cells");
    if (!btn) return;
    btn.setAttribute("aria-pressed", String(value));
    btn.textContent = value ? "在网页同一列拖选 · 取消" : "在原表拖选";
  }
  function initTable(s: Columns) {
    const titles = host.tableTitles?.() ?? [];
    const select = take<HTMLSelectElement>(".sd-sheet select");
    options(select, titles, host.sourceIndex?.() ?? 0);
    select.hidden = titles.length < 2;
    const frozen = !!host.frozen?.();
    const pin = button("pin");
    pin.hidden = !host.pin || !!s.origins;
    pin.textContent = frozen ? "取消固定" : "固定表格";
    pin.title = frozen ? "恢复跟随当前网页" : "换页后保留这份数据，直到发送或清空";
    pin.setAttribute("aria-pressed", String(frozen));
    const label = document.createElement("span");
    label.className = "sd-source";
    label.textContent = (frozen ? "已固定 · " : "") + (s.title || "当前表格");
    label.title = label.textContent;
    label.hidden = !select.hidden;
    select.before(label);
    take(".sd-sheet").hidden = !host.reveal;
    button("cells").hidden = !host.selectCells || !!s.origins || !!s.list || frozen;
    button("locate").hidden = !!s.origins || frozen;
    if (s.list) button("locate").textContent = "看原页";
    railOf("first").setAttribute("aria-label", "选区起点");
    railOf("last").setAttribute("aria-label", "选区终点");
    if (s.columns.length > 3)
      options(
        take<HTMLSelectElement>(".sd-field"),
        s.columns.map((c) => c.name + (c.unit ? `（${c.unit}）` : "")),
        0,
      );
    else
      s.columns.forEach((c, i) => {
        button("col" + i).textContent = c.name;
        button("col" + i).title = c.name;
      });
  }
  function align() {
    for (const k of ["left", "top", "width", "height"] as const) {
      const value = { left: input.offsetLeft, top: input.offsetTop, width: input.clientWidth, height: input.clientHeight }[k];
      mirror.style[k] = value + "px";
    }
    mirror.scrollTop = input.scrollTop;
  }
  let motionFrame = 0;
  const track = () => {
    cancelAnimationFrame(motionFrame);
    const until = performance.now() + 490;
    const follow = () => {
      align();
      if (performance.now() < until) motionFrame = requestAnimationFrame(follow);
    };
    follow();
  };
  const observer = new ResizeObserver(align);
  observer.observe(input);
  observer.observe(pane);
  input.addEventListener("scroll", align, { passive: true });
  function setRail(key: string, v: number, label: string) {
    const el = railOf(key);
    el.value = String(v);
    el.setAttribute("aria-valuetext", label);
    el.style.setProperty("--ratio", (100 * (Number(el.value) - Number(el.min))) / (Number(el.max) - Number(el.min)) + "%");
  }
  function active(key: string, state: boolean) {
    button(key)?.setAttribute("aria-pressed", String(state));
  }
  function band(a: number, b: number, max: number, units: string[]) {
    const wrap = take(".sd-band");
    wrap.style.setProperty("--sd-from", (100 * a) / max + "%");
    wrap.style.setProperty("--sd-to", 100 - (100 * b) / max + "%");
    setRail("first", a, units[0]!);
    setRail("last", b, units[1]!);
  }
  function render(s: Source, v: Scope) {
    const heading = take(".sd-line strong"),
      sub = take(".sd-line small");
    if (s.kind === "video" && v.kind === "video") {
      for (const t of ["film", "still", "article"]) active(t, t === v.target && (t !== "film" || (v.start === 0 && v.end === s.duration)));
      const film = v.target === "film",
        entire = v.start === 0 && v.end === s.duration;
      heading.textContent = film ? (entire ? "视频范围" : "选中的片段") : v.target === "still" ? "画面时间" : "帖子文字";
      sub.textContent = film ? `${tenth(v.end - v.start)} 秒` : v.target === "still" ? `第 ${v.start} 秒` : "";
      take(".sd-trimmer").hidden = !film;
      const note = take(".sd-note");
      note.hidden = film;
      note.textContent = v.target === "article" ? s.article : "停在想看的那一帧，再点「当前画面」更新。";
      band(v.start, v.end, s.duration, [v.start + " 秒", v.end + " 秒"]);
      take(".sd-legend span").textContent = v.start.toFixed(1) + " s";
      take(".sd-legend span:last-child").textContent = v.end.toFixed(1) + " s";
      button("reset").textContent = entire ? "拖动两端截取片段" : "恢复整段";
      button("reset").disabled = entire;
    }
    if (s.kind === "homes" && v.kind === "homes") {
      const n = s.items.filter((r) => inFilter(r, v)).length;
      heading.textContent = n ? `符合条件的有 ${n} 套` : "没有匹配的房源";
      sub.textContent = `共 ${s.items.length} 套`;
      const cash = `${v.budget.toLocaleString("zh-CN")} 元`,
        area = v.area ? `${v.area} ㎡` : "不限";
      setRail("cash", v.budget, cash);
      setRail("size", v.area, area);
      take("label output").textContent = cash;
      take("label:nth-child(2) output").textContent = area;
      take<HTMLInputElement>(".sd-check input").checked = v.metro;
    }
    if (s.kind === "table" && v.kind === "table") {
      if (s.columns.length > 3) take<HTMLSelectElement>(".sd-field").selectedIndex = v.column;
      else s.columns.forEach((_, i) => active("col" + i, i === v.column));
      const a = s.rows[v.first]!,
        b = s.rows[v.last]!;
      heading.title = `${a} – ${b}`;
      heading.textContent = v.first === v.last ? head(a) : `${head(a)} – ${head(b)}`;
      sub.textContent = s.columns[v.column]!.unit;
      renderPlot(take(".sd-graph"), s, v);
      band(v.first, v.last, s.rows.length - 1, [s.rows[v.first]!, s.rows[v.last]!]);
      for (const k of new Set([3, 6, 12, s.rows.length])) {
        const r = k === s.rows.length ? [0, k - 1] : recentRows(s, k);
        active("months" + k, r?.[0] === v.first && r[1] === v.last);
      }
      active("bars", v.bars);
      active("line", !v.bars);
    }
  }
  function sync(reason = "typing") {
    if (busy) return;
    if (source?.kind === "video") source.position = host.position?.() ?? source.position;
    current = source && !closed ? readDraft(input.value, source) : null;
    const shown = !!current;
    if (
      current?.scope.kind === "table" &&
      source?.kind === "table" &&
      current.scope.first === current.scope.last &&
      source.rows.length > 1
    ) {
      pane.dataset.single = "true";
    } else delete pane.dataset.single;
    selectedText = shown ? input.value : "";
    if (!shown && selecting) {
      setSelecting(false);
      host.selectCells?.(false);
    }
    const changed = shown !== pane.classList.contains("sd-open");
    pane.classList.toggle("sd-open", shown);
    pane.inert = !shown;
    input.classList.toggle("sd-writing", !!current?.marks.length);
    if (current && source) {
      if (mode !== source.kind) {
        mode = source.kind;
        frame.innerHTML = body(source);
        if (source.kind === "table") initTable(source);
        if (source.kind === "video" && host.filmstrip) take(".sd-band").style.backgroundImage = `url("${host.filmstrip}")`;
      }
      render(source, current.scope);
      paintTokens(mirror, input.value, current.marks, picked);
    } else mirror.replaceChildren();
    if (changed) track();
    else align();
    host.show(current?.scope ?? null, reason);
  }
  function update(changes: Changes, reason = "choice") {
    if (!source) return;
    const before = input.value,
      old = input.selectionStart;
    const fallback = source.kind === "video" ? "看这段视频" : source.kind === "homes" ? "找房子" : "看看这张表";
    const base = before.trim() ? before : fallback;
    const marks = readDraft(base, source)?.marks ?? [];
    const next = rewrite(base, marks, changes);
    closed = false;
    if (changes.target) picked = true;
    if (before === next) return;
    input.value = next;
    const sameStart = before.slice(0, old) === next.slice(0, old);
    const cursor = old === before.length ? next.length : sameStart ? old : Math.max(0, old + next.length - before.length);
    input.setSelectionRange(cursor, cursor);
    busy = true;
    try {
      input.dispatchEvent(new Event("input", { bubbles: true }));
    } finally {
      busy = false;
    }
    sync(reason);
  }
  function selectClip(target: Clip["target"], start = 0, end = 0, reason = "choice") {
    if (source?.kind !== "video") return;
    const part = target === "film" && end > start && (start !== 0 || end !== source.duration);
    const stamp = tenth(clamp(host.position?.() ?? source.position, 0, source.duration - 0.1));
    update(
      {
        target: target === "article" ? "原帖正文" : target === "still" ? "当前画面" : part ? "这段视频" : "整段视频",
        span: target === "still" ? `的第${stamp}秒` : part ? `的第${tenth(start)}–${tenth(end)}秒` : "",
      },
      reason,
    );
  }
  function plot(first: number, last: number, column?: number) {
    if (source?.kind !== "table") return;
    const patch: Changes = { period: describeRows(source, first, last) };
    if (column !== undefined) patch.metric = metricName(source, column);
    update(patch, "table");
  }
  function adjust(id: string, value: number) {
    const v = current?.scope,
      s = source;
    if (!s || !v) return;
    if (v.kind === "video" && s.kind === "video") {
      const w = Math.min(0.5, s.duration);
      const a = id === "first" ? clamp(value, 0, v.end - w) : v.start;
      const b = id === "last" ? clamp(value, v.start + w, s.duration) : v.end;
      selectClip("film", a, b, id);
    }
    if (v.kind === "table" && s.kind === "table")
      plot(id === "first" ? Math.min(v.last, value) : v.first, id === "last" ? Math.max(v.first, value) : v.last);
    if (v.kind === "homes") {
      if (id === "cash") update({ cash: `月租不超过${value}元` }, "cash");
      if (id === "size") update({ size: value ? `至少${value}㎡` : "" }, "size");
    }
  }
  function dismiss() {
    closed = true;
    sync();
    input.focus({ preventScroll: true });
  }
  take(".sd-line button").onclick = dismiss;
  pane.addEventListener("click", (e) => {
    const id = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-choice]")?.dataset.choice;
    const s = source,
      v = current?.scope;
    if (!id || !s || !v) return;
    if (id === "film" || id === "still" || id === "article" || id === "reset") selectClip(id === "reset" ? "film" : id);
    if (s.kind === "table" && v.kind === "table") {
      if (id.startsWith("col")) update({ metric: metricName(s, Number(id.slice(3))) });
      if (id === "locate") host.reveal?.();
      if (id === "pin") host.pin?.();
      if (id === "cells") {
        setSelecting(!selecting);
        host.selectCells?.(selecting);
      }
      if (id === "csv") exportRange(s, v);
      if (id.startsWith("months")) {
        const k = Number(id.slice(6)),
          r = k === s.rows.length ? ([0, k - 1] as const) : recentRows(s, k);
        if (r) plot(r[0], r[1]);
      }
      if (id === "bars" || id === "line") update({ form: id === "line" ? "折线图" : "柱状图" });
    }
  });
  pane.addEventListener("change", (e) => {
    const sel = e.target;
    if (!(sel instanceof HTMLSelectElement) || source?.kind !== "table") return;
    if (sel.classList.contains("sd-field")) update({ metric: metricName(source, sel.selectedIndex) });
    else host.choose?.(sel.selectedIndex);
  });
  pane.addEventListener("input", (e) => {
    const el = e.target as HTMLInputElement;
    if (el.type === "checkbox") update({ metro: el.checked ? "近地铁" : "不限地铁" }, "metro");
    else if (el.dataset.rail) adjust(el.dataset.rail, Number(el.value));
  });
  let drag: string | null = null;
  function move(e: PointerEvent) {
    if (!drag) return;
    const rect = take(".sd-band").getBoundingClientRect();
    const t = clamp((e.clientX - rect.left - 8) / (rect.width - 16), 0, 1);
    const rail = railOf(drag);
    adjust(drag, Math.round((t * Number(rail.max)) / Number(rail.step)) * Number(rail.step));
  }
  pane.addEventListener("pointerdown", (e) => {
    const track = (e.target as HTMLElement).closest<HTMLElement>(".sd-band");
    if (!track || busy || e.button !== 0) return;
    const box = track.getBoundingClientRect(),
      p = (e.clientX - box.left - 8) / (box.width - 16);
    const l = Number(railOf("first").value),
      r = Number(railOf("last").value),
      n = p * Number(railOf("last").max);
    drag = n < (l + r) / 2 ? "first" : "last";
    e.preventDefault();
    track.setPointerCapture(e.pointerId);
    railOf(drag).focus({ preventScroll: true });
    if ((Math.min(Math.abs(n - l), Math.abs(n - r)) * (box.width - 16)) / Number(railOf("last").max) > 8) move(e);
  });
  pane.addEventListener("pointermove", move);
  pane.addEventListener("lostpointercapture", () => {
    drag = null;
  });
  pane.addEventListener("pointerup", () => {
    drag = null;
  });
  pane.addEventListener("keydown", (e) => {
    if (e.key === "Escape") dismiss();
  });
  input.addEventListener("compositionstart", () => {
    busy = true;
    input.classList.remove("sd-writing");
    mirror.hidden = true;
  });
  input.addEventListener("compositionend", () => {
    busy = false;
    mirror.hidden = false;
    closed = false;
    sync();
  });
  input.addEventListener("input", () => {
    if (busy) return;
    picked = false;
    if (!input.value.trim()) closed = false;
    sync();
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && current && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      dismiss();
    }
  });
  pane.inert = true;
  return {
    setSource(next: Source | null, restore = false) {
      if (source === next && !restore) return;
      source = next;
      mode = "";
      picked = false;
      selecting = false;
      if (restore || !input.value.trim()) closed = false;
      sync("source");
    },
    stopSelection: () => setSelecting(false),
    suppressed: () => closed,
    active: () => (!busy && current && selectedText === input.value ? current.scope : null),
    changeTable(next: Columns) {
      const original = current?.marks ?? [];
      const changes: Changes = { metric: metricName(next, 0), period: describeRows(next, 0, next.rows.length - 1) };
      const text = rewrite(input.value, original, changes);
      source = next;
      mode = "";
      selecting = false;
      closed = false;
      input.value = text;
      busy = true;
      try {
        input.dispatchEvent(new Event("input", { bubbles: true }));
      } finally {
        busy = false;
      }
      sync("table-switch");
    },
    current: () => current?.scope ?? null,
    refresh: () => sync(),
    open: () => {
      closed = false;
      sync();
    },
    selectClip,
    plot,
    update,
    dismiss,
  };
}
