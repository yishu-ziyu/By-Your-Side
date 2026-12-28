import { el } from "../shared/display.js";
import { openDemonstration } from "./demonstration.js";
import { ChartColumn, FileText, MessageCircle, Settings2, Zap, createElement as icon } from "lucide";
import type { SkillOperationSummary } from "../../../shared/protocol.js";
import { deleteSkillOperation, knownSkillOperations, onSkillOperationsChange, refreshSkillOperations, renameSkillOperation, skillOperationsFor } from "./skill-operations.js";
import { targetWindowId } from "./target-window.js";
import { onSkillPackagesChange, removeSkillPackageConfig, saveSkillPackageConfig, skillPackageConfig } from "./skill-packages.js";
import type { OwnPluginId } from "../../../shared/plugins.js";
import { schemaMatches, type JsonObject, type JsonSchema } from "../../../shared/learned-operations.js";
import { describeSavedToolCapabilities, type SavedTool } from "../../../shared/saved-tools.js";
import { allSavedTools, onSavedToolsChange, removeTool, savedToolsFor } from "./saved-tools.js";
import { plainError } from "../../../shared/user-facing.js";
import { suggestList } from "./suggest-list.js";
import { DEFAULT_PROMPT_SKILLS, PROMPT_SKILLS_KEY, storedPromptSkills, type PromptSkill } from "../shared/prompt-skills.js";
import { onPluginsChange, pluginOn } from "./plugin-switch.js";

const DEFAULT_GLYPHS: Record<string, { icon: typeof Zap; emoji: string }> = {
  "default-summary": { icon: FileText, emoji: "📝" },
  "default-key-data": { icon: ChartColumn, emoji: "📊" },
  "default-plain": { icon: MessageCircle, emoji: "💬" },
};

function glyph(shape: typeof Zap = Zap): HTMLElement {
  const box = el("span", "pskill-emoji");
  box.append(icon(shape));

  return box;
}

function skillGlyph(skill: PromptSkill): HTMLElement {
  const own = DEFAULT_GLYPHS[skill.id];

  return skill.emoji && skill.emoji !== own?.emoji ? el("span", "pskill-emoji", skill.emoji) : glyph(own?.icon);
}

function button(text: string, kind = "", onClick?: () => void): HTMLButtonElement {
  const node = el("button", `pskill-btn${kind && ` ${kind}`}`, text);
  node.type = "button";
  if (onClick) node.addEventListener("click", onClick);

  return node;
}

function deleteButton(remove: (button: HTMLButtonElement) => void): HTMLButtonElement {
  const node = button("删除", "danger", () => {
    if (node.dataset.armed === "1") return remove(node);
    node.dataset.armed = "1";
    node.textContent = "确认删除";
  });

  return node;
}

function errorLine(): { line: HTMLElement; show: (text: string) => void } {
  const line = el("p", "pskill-error");
  line.hidden = true;

  return { line, show: text => { line.textContent = text; line.hidden = false; } };
}

function fillSkillBody(skill: PromptSkill, answers: string[]): string {
  let body = skill.body;
  const extra: string[] = [];

  (skill.questions ?? []).forEach((question, i) => {
    const answer = answers[i]?.trim() || "不限";
    const slot = `{${i + 1}}`;

    if (body.includes(slot)) body = body.split(slot).join(answer);
    else extra.push(`${question.replace(/[（(].*?[)）]\s*$/, "").trim()}：${answer}`);
  });

  return extra.length ? `${body.trim()}\n${extra.join("\n")}` : body.trim();
}

function siteLabel(site: string): string {
  try { return new URL(site).host.replace(/^www\./, ""); } catch { return site; }
}

interface OperationField {
  name: string;
  read: () => unknown;
}

function appendOperationFields(form: HTMLElement, schema: JsonSchema, values: JsonObject, inputs: SkillOperationSummary["inputs"] = []): OperationField[] {
  const properties = schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties)
    ? Object.entries(schema.properties as Record<string, JsonSchema>) : [];
  return properties.map(([name, fieldSchema]) => {
    const wrap = el("label", "pskill-field");
    wrap.append(el("span", undefined, inputs.find(field => field.key === name)?.label ?? name));
    const initial = values[name];
    const type = Array.isArray(fieldSchema.type) ? "json" : fieldSchema.type;
    let input: HTMLInputElement | HTMLTextAreaElement;
    if (type === "boolean") {
      input = el("input");
      input.type = "checkbox";
      input.checked = initial === true;
    } else if (type === "string" || type === "number" || type === "integer") {
      input = el("input");
      input.type = type === "string" ? "text" : "number";
      if (type === "integer") input.step = "1";
      input.value = initial == null ? "" : String(initial);
    } else {
      input = el("textarea");
      input.rows = 2;
      input.value = initial === undefined ? "" : JSON.stringify(initial);
      input.placeholder = "JSON";
    }
    input.name = name;
    wrap.append(input);
    form.append(wrap);
    return { name, read: () => {
      if (type === "boolean") return (input as HTMLInputElement).checked;
      if (type === "number" || type === "integer") return input.value === "" ? undefined : Number(input.value);
      if (type === "string") return input.value;
      if (!input.value.trim()) return undefined;
      return JSON.parse(input.value) as unknown;
    } };
  });
}

interface SlashSkillsOptions {
  composerEl: HTMLElement;
  inputEl: HTMLTextAreaElement;
  run: (text: string) => void;
  runOperation: (operation: SkillOperationSummary, input: JsonObject) => void;
  openTool: (tool: SavedTool) => void;
  verifiedRequest: (bubble: HTMLElement) => boolean;
}

export interface PageAction { key: string; label: string; note: string; run: () => void }

interface SlashSkills {
  pageActions: (url: string | null) => PageAction[];
  handleKeydown: (event: KeyboardEvent) => boolean;
  decorateUserMessage: (bubble: HTMLElement, text: string) => void;
  saveFromText: (text: string) => void;
  repairOperation: (id: string, index: number) => void;
}

export function mountSlashSkills({ composerEl, inputEl, run, runOperation, openTool, verifiedRequest }: SlashSkillsOptions): SlashSkills {
  let skills: PromptSkill[] = [];
  let pageUrl: string | null = null;
  let loaded = false;
  let dismissedFor: string | null = null;
  let clarify: HTMLElement | null = null;
  let closeIfDisabled: (() => void) | null = null;

  const host = composerEl.parentElement ?? composerEl;

  const menu = el("div", "pskill-menu");
  menu.id = "pskill-menu";
  menu.setAttribute("aria-label", "我的技能");
  host.insertBefore(menu, composerEl);
  inputEl.setAttribute("aria-controls", menu.id);
  const choices = suggestList({ menu, field: inputEl, id: "pskill-opt", pick, leave: () => { dismissedFor = inputEl.value; choices.hide(); }, tabPicks: true });

  const save = (next: PromptSkill[]): void => {
    skills = next;
    void chrome.storage?.local?.set({ [PROMPT_SKILLS_KEY]: next });
  };

  void chrome.storage?.local?.get(PROMPT_SKILLS_KEY).then((stored) => {
    const parsed = storedPromptSkills(stored[PROMPT_SKILLS_KEY]);
    loaded = true;

    if (parsed) skills = parsed;
    else save(DEFAULT_PROMPT_SKILLS.map((s) => ({ ...s })));
    refresh();
  }).catch(() => { loaded = true; skills = DEFAULT_PROMPT_SKILLS.map((s) => ({ ...s })); });

  chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area !== "local" || !(PROMPT_SKILLS_KEY in changes)) return;
    skills = storedPromptSkills(changes[PROMPT_SKILLS_KEY].newValue) ?? [];
    refresh();

    if (!manage.hidden && !editing) renderManageList();
  });

  onSavedToolsChange(() => { refresh(); });
  onPluginsChange(() => {
    closeIfDisabled?.();
    refresh();
    if (!manage.hidden && !editing) renderManageList();
  });

  type Row = { kind: "skill"; skill: PromptSkill } | { kind: "operation"; operation: SkillOperationSummary } | { kind: "tool"; tool: SavedTool } | { kind: "manage" };

  async function syncPage(): Promise<void> {
    const windowId = await targetWindowId().catch(() => undefined);
    const [tab] = await chrome.tabs.query({ active: true, windowId: windowId ?? chrome.windows.WINDOW_ID_CURRENT }).catch(() => []);
    const next = tab?.url ?? null;

    if (next !== pageUrl) { pageUrl = next; refresh(); }
  }

  chrome.tabs?.onActivated?.addListener(() => { if (choices.isOpen()) void syncPage(); });
  chrome.tabs?.onUpdated?.addListener((_id, change) => { if (change.url && choices.isOpen()) void syncPage(); });

  onSkillOperationsChange(() => {
    refresh();

    if (!manage.hidden && !editing) renderManageList();
  });

  onSkillPackagesChange(() => {
    refresh();
    if (!manage.hidden && !editing) renderManageList();
  });

  let rows: Row[] = [];

  function query(): string | null {
    const value = inputEl.value;

    if (!value.startsWith("/") || value.includes("\n")) return null;

    return value.slice(1).trim().toLowerCase();
  }

  function refresh(): void {
    const q = query();

    if (q == null || !loaded || clarify || dismissedFor === inputEl.value) { choices.hide(); return; }

    if (dismissedFor !== null) dismissedFor = null;
    const usable = skills.filter((s) => pluginOn(`skill:${s.id}`));
    const matched = usable.filter((s) => !q || s.name.toLowerCase().includes(q) || s.body.toLowerCase().includes(q));
    const operations = skillOperationsFor(pageUrl).filter((o) => !q || o.name.toLowerCase().includes(q) || o.purpose.toLowerCase().includes(q));
    const savedTools = savedToolsFor(pageUrl).filter((tool) => !q || tool.name.toLowerCase().includes(q));
    rows = [...savedTools.map((tool): Row => ({ kind: "tool", tool })), ...operations.map((operation): Row => ({ kind: "operation", operation })), ...matched.map((skill): Row => ({ kind: "skill", skill })), { kind: "manage" }];
    // WHY: when typing narrows the list, the highlight must not come to rest on the last row, which only opens the manager.
    if (rows.length > 1 && choices.active() >= rows.length - 1) choices.first();

    choices.show(rows.map((row) => {
      const item = el("div", row.kind === "manage" ? "pskill-item pskill-manage-entry" : row.kind === "operation" ? "pskill-item pskill-op" : "pskill-item");

      if (row.kind === "tool") {
        item.dataset.savedTool = "";
        item.append(glyph(), el("span", "pskill-name", row.tool.name), el("span", "pskill-hint", describeSavedToolCapabilities(row.tool, "menu")));
      } else if (row.kind === "operation") item.append(glyph(), el("span", "pskill-name", row.operation.name), el("span", "pskill-badge", "直接运行"), el("span", "pskill-hint", row.operation.purpose));
      else if (row.kind === "skill") item.append(skillGlyph(row.skill), el("span", "pskill-name", row.skill.name), el("span", "pskill-hint", row.skill.body.replace(/\{\d\}/g, "…").replace(/\s+/g, " ")));
      else item.append(glyph(Settings2), el("span", "pskill-name", "管理技能"));

      return item;
    }), rows.length > 1 ? undefined : el("div", "pskill-empty", usable.length ? "没有匹配的技能" : "还没有技能"));
  }

  function pick(index: number): void {
    const row = rows[index];
    choices.hide();

    if (!row) return;

    if (row.kind === "manage") openManage();
    else if (row.kind === "operation") startOperation(row.operation);
    else if (row.kind === "tool") { setInput(""); openTool(row.tool); }
    else start(row.skill);
  }

  function setInput(value: string): void {
    inputEl.value = value;
    inputEl.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function startOperation(operation: SkillOperationSummary): void {
    if (!pluginOn(`operation:${operation.id}`)) return;
    const configured = skillPackageConfig(operation.id)?.input ?? {};
    if (schemaMatches(operation.inputSchema, configured)) {
      setInput("");
      runOperation(operation, configured);
      inputEl.focus({ preventScroll: true });
      return;
    }

    const title = el("div", "pskill-clarify-title");
    title.append(icon(Zap), document.createTextNode(` ${operation.name}`));
    let fields: OperationField[] = [];
    const card = askFirst(`operation:${operation.id}`, `运行「${operation.name}」`, title, "运行", (form) => { fields = appendOperationFields(form, operation.inputSchema, configured, operation.inputs); }, () => {
      const input = Object.fromEntries(fields.map(field => [field.name, field.read()]));
      return () => runOperation(operation, input);
    });
    card.dataset.operationForm = "";
  }

  // WHY: submit reads the fields first and only then returns what to run, so a field that cannot be read keeps the card open with the reason.
  function askFirst(plugin: OwnPluginId, label: string, title: HTMLElement, go: string, build: (form: HTMLElement) => void, submit: () => () => void): HTMLElement {
    setInput("");
    clarify?.remove();
    const card = el("form", "pskill-clarify");
    card.setAttribute("aria-label", label);
    card.append(title);
    build(card);
    const error = errorLine();
    const actions = el("div", "pskill-actions");
    const confirm = el("button", "pskill-btn primary", go);
    confirm.type = "submit";
    const finish = (run?: () => void): void => {
      if (clarify !== card) return;
      card.remove();
      clarify = null;
      closeIfDisabled = null;
      run?.();
      inputEl.focus({ preventScroll: true });
    };
    actions.append(button("取消", "", () => finish()), confirm);
    card.append(error.line, actions);
    card.addEventListener("submit", (event) => {
      event.preventDefault();
      if (clarify !== card || !pluginOn(plugin)) return finish();
      let start: () => void;
      try { start = submit(); } catch { return error.show("参数里的 JSON 格式不正确。"); }
      finish(start);
    });
    card.addEventListener("keydown", (event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); finish(); } });
    clarify = card;
    closeIfDisabled = () => { if (!pluginOn(plugin)) finish(); };
    host.insertBefore(card, composerEl);
    card.querySelector<HTMLElement>("input, textarea")?.focus({ preventScroll: true });

    return card;
  }

  function start(skill: PromptSkill): void {
    const questions = skill.questions ?? [];

    if (!questions.length) {
      setInput(fillSkillBody(skill, []));
      inputEl.focus({ preventScroll: true });

      return;
    }

    const fields = questions.map((_, i) => Object.assign(el("input"), { type: "text", name: `q${i + 1}` }));
    askFirst(`skill:${skill.id}`, `运行「${skill.name}」前先确认`, el("div", "pskill-clarify-title", skill.name), "开始", (form) => {
      fields.forEach((field, i) => {
        const label = el("label", "pskill-field");
        label.append(el("span", undefined, questions[i]), field);
        form.append(label);
      });
    }, () => () => run(fillSkillBody(skill, fields.map(field => field.value))));
  }

  const shade = el("button", "pskill-shade");
  shade.type = "button";
  shade.setAttribute("aria-label", "关闭技能管理");
  shade.hidden = true;
  const manage = el("section", "pskill-sheet");
  manage.setAttribute("role", "dialog");
  manage.setAttribute("aria-label", "我的技能");
  manage.hidden = true;
  (document.getElementById("app") ?? document.body).append(shade, manage);
  let editing = false;

  let closeDemonstration: (() => void) | undefined;

  function closeManage(): void {
    closeDemonstration?.();
    closeDemonstration = undefined;
    manage.hidden = true;
    shade.hidden = true;
    editing = false;
    inputEl.focus({ preventScroll: true });
  }

  shade.addEventListener("click", closeManage);
  manage.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeManage(); }
  });

  function sheetHead(title: string): HTMLElement {
    const head = el("div", "pskill-sheet-head");
    head.append(el("h2", undefined, title));
    head.append(button("关闭", "", closeManage));

    return head;
  }

  function openManage(): void {
    setInput("");
    refreshSkillOperations();
    manage.hidden = false;
    shade.hidden = false;
    renderManageList();
  }

  function renderManageList(): void {
    editing = false;
    manage.replaceChildren(sheetHead("我的技能"));
    const note = el("p", "pskill-note", "在输入框开头输入 /，就能用这些技能。技能只存在这个浏览器里。暂时不用的，");
    note.append(button("去设置里关掉", "link", () => { void chrome.tabs.create({ url: chrome.runtime.getURL("settings.html#plugins") }); }));
    manage.append(note);
    const list = el("div", "pskill-list");

    const row = (cls: string, ...parts: HTMLElement[]) => { const node = el("div", cls); node.append(...parts); list.append(node); };

    const name = (id: OwnPluginId, text: string): HTMLElement => {
      const node = el("span", "pskill-name", text);
      if (!pluginOn(id)) node.append(el("span", "pskill-badge", " 已关闭"));

      return node;
    };

    for (const skill of skills) row("pskill-row", skillGlyph(skill), name(`skill:${skill.id}`, skill.name), button("编辑", "", () => renderEditor(skill)), deleteButton(() => {
      save(skills.filter((s) => s.id !== skill.id));
      renderManageList();
    }));

    for (const operation of knownSkillOperations()) {
      const config = button("配置", "", () => renderOperationConfig(operation));
      config.dataset.packageConfig = "";
      row("pskill-row pskill-op-row", glyph(), name(`operation:${operation.id}`, operation.name), el("span", "pskill-badge", siteLabel(operation.site)), config, deleteButton((del) => {
        const failed = (text: string) => { del.disabled = false; del.textContent = text; };
        del.disabled = true;

        if (!deleteSkillOperation(operation.id, ok => { if (ok) void removeSkillPackageConfig(operation.id); else failed("没删成，再试"); })) failed("没连上，再试");
      }));
    }

    for (const tool of allSavedTools()) {
      const del = deleteButton(() => { void removeTool(tool.html).then(renderManageList); });
      del.dataset.toolDelete = "";
      row("pskill-row pskill-op-row", glyph(), name(`tool:${tool.id}`, tool.name), el("span", "pskill-badge", siteLabel(tool.site)), del);
    }

    if (!list.children.length) list.append(el("div", "pskill-empty", "还没有技能。也可以在发过的消息上点「存成技能」。"));
    manage.append(list);
    const add = button("新建技能", "", () => renderEditor(null));
    const actions = el("div", "pskill-actions");
    actions.append(button("示范操作", "primary", () => showDemonstration()), add);
    manage.append(actions);
    (manage.querySelector<HTMLButtonElement>(".pskill-row .pskill-btn") ?? add).focus({ preventScroll: true });
  }

  function showDemonstration(repair?: { id: string; index: number }): void {
    editing = true;
    manage.hidden = false;
    shade.hidden = false;
    closeDemonstration?.();
    closeDemonstration = openDemonstration(manage, sheetHead(repair ? "修正网页操作" : "示范操作"), () => {
      closeDemonstration?.();
      closeDemonstration = undefined;
      refreshSkillOperations();
      renderManageList();
    }, repair);
  }

  function renderOperationConfig(operation: SkillOperationSummary): void {
    editing = true;
    manage.replaceChildren(sheetHead(`配置「${operation.name}」`));
    manage.append(el("p", "pskill-note", operation.purpose));
    const form = el("form", "pskill-form");
    form.dataset.packageForm = "";
    const current = skillPackageConfig(operation.id);
    const nameLabel = el("label", "pskill-field", "技能名称");
    const name = el("input");
    name.value = operation.name;
    name.required = true;
    name.maxLength = 80;
    nameLabel.append(name);
    form.append(nameLabel);
    const toggle = (label: string, checked: boolean, attribute: string): HTMLInputElement => {
      const input = el("input");
      input.type = "checkbox";
      input.checked = checked;
      input.dataset[attribute] = "";
      const wrap = el("label", "pskill-check");
      wrap.append(input, el("span", undefined, label));
      form.append(wrap);
      return input;
    };
    const slash = toggle(`在 / 菜单显示「${operation.name}」`, current?.slash ?? true, "packageSlash");
    const page = toggle("在网页上显示按钮", current?.pageButton ?? false, "packagePage");
    form.append(el("p", "pskill-note", "默认参数"));
    const fields = appendOperationFields(form, operation.inputSchema, current?.input ?? {}, operation.inputs);
    const error = errorLine();
    form.append(error.line);
    const actions = el("div", "pskill-actions");
    const saveButton = el("button", "pskill-btn primary", "保存配置");
    saveButton.type = "submit";
    actions.append(button("返回", "", renderManageList), saveButton);
    form.append(actions);
    form.addEventListener("submit", event => {
      event.preventDefault();
      saveButton.disabled = true;
      try {
        const input = Object.fromEntries(fields.map(field => [field.name, field.read()]));
        const nameError = (cause: unknown) => {
          saveButton.disabled = false;
          error.show(plainError(cause, "没能保存技能，重试一次。"));
        };
        const next = name.value.trim();
        const saveConfig = (renameError?: string): void => {
          if (renameError) { nameError(renameError); return; }
          void saveSkillPackageConfig({ ...operation, name: next }, { slash: slash.checked, pageButton: page.checked, input }).then(renderManageList).catch(nameError);
        };
        if (!next) nameError("填写技能名称。");
        else if (next !== operation.name) renameSkillOperation(operation.id, next, saveConfig);
        else saveConfig();
      } catch {
        saveButton.disabled = false;
        error.show("参数里的 JSON 格式不正确。");
      }
    });
    manage.append(form);
    slash.focus({ preventScroll: true });
  }

  function renderEditor(skill: PromptSkill | null, prefill?: string, runnable = false): void {
    editing = true;
    manage.replaceChildren(sheetHead(skill ? "编辑技能" : "新建技能"));
    const form = el("form", "pskill-form");

    const field = (label: string, input: HTMLInputElement | HTMLTextAreaElement): HTMLInputElement | HTMLTextAreaElement => {
      const wrap = el("label", "pskill-field");
      wrap.append(el("span", undefined, label), input);
      form.append(wrap);

      return input;
    };

    const text = (value: string, placeholder = ""): HTMLInputElement => {
      const input = el("input");
      input.type = "text";
      input.value = value;
      input.placeholder = placeholder;

      return input;
    };

    const emoji = text(skill?.emoji ?? "", "⚡");
    field("图标（可选）", emoji);
    emoji.maxLength = 4;
    const seed = prefill?.trim() ?? "";
    const name = field("名字", text(skill?.name ?? seed.replace(/\s+/g, " ").slice(0, 12), "例如：对比价格"));
    const body = el("textarea");
    body.rows = 4;
    body.value = skill?.body ?? seed;
    body.placeholder = "要助手对当前页面做什么";
    field("提示词", body);
    const q1 = field("运行前先问（可选）", text(skill?.questions?.[0] ?? "", "例如：预算多少？"));
    const q2 = field("再问一个（可选）", text(skill?.questions?.[1] ?? ""));
    form.append(el("p", "pskill-note", "提示词里写 {1}、{2} 会换成对应回答；没写就把回答附在末尾。"));
    const direct = el("input");
    direct.type = "checkbox";
    direct.checked = runnable;

    if (runnable) {
      const updateFields = () => {
        for (const field of [emoji, body, q1, q2]) field.disabled = direct.checked;
      };
      direct.addEventListener("change", updateFields);
      updateFields();
      const wrap = el("label", "pskill-check");
      wrap.append(direct, el("span", undefined, "在这个网站上直接运行：助手先验证一次，以后换个词直接重新读页面"));
      form.append(wrap);
    }
    const error = errorLine();
    form.append(error.line);

    const actions = el("div", "pskill-actions");
    const ok = el("button", "pskill-btn primary", "保存");
    ok.type = "submit";
    actions.append(button("返回", "", renderManageList), ok);
    form.append(actions);

    form.addEventListener("submit", (e) => {
      e.preventDefault();

      if (!name.value.trim()) return error.show("请填写名字。");
      if (!direct.checked && !body.value.trim()) return error.show("请填写提示词。");

      if (runnable && direct.checked) {
        closeManage();
        run(`把刚才的做法存成技能，名字叫「${name.value.trim().slice(0, 40)}」`);

        return;
      }

      const questions = [q1.value.trim(), q2.value.trim()].filter(Boolean);

      const next: PromptSkill = {
        id: skill?.id ?? crypto.randomUUID(),
        name: name.value.trim(),
        emoji: emoji.value.trim() || undefined,
        body: body.value.trim(),
        questions: questions.length ? questions : undefined,
      };

      save(skill ? skills.map((s) => (s.id === skill.id ? next : s)) : [...skills, next]);
      renderManageList();
    });

    manage.append(form);
    name.focus({ preventScroll: true });
  }

  function saveFromMessage(text: string, bubble?: HTMLElement): void {
    manage.hidden = false;
    shade.hidden = false;
    renderEditor(null, text, !!bubble && verifiedRequest(bubble));
  }

  inputEl.addEventListener("input", () => {
    if (!inputEl.value.startsWith("/")) { dismissedFor = null; choices.first(); }
    else {
      void syncPage();

      if (inputEl.value === "/" || !choices.isOpen()) refreshSkillOperations();
    }

    refresh();
  });
  inputEl.addEventListener("blur", choices.hide);
  inputEl.addEventListener("focus", () => {
    if (inputEl.value.startsWith("/")) { void syncPage(); refreshSkillOperations(); }
    refresh();
  });

  function decorateUserMessage(bubble: HTMLElement, text: string): void {
    if (!text.trim() || bubble.querySelector(".pskill-save")) return;
    const btn = el("button", "pskill-save", "存成技能");
    btn.type = "button";
    btn.title = "把这句话存成技能。以后在输入框输入 /，就能对当前页面再用一次";
    btn.addEventListener("click", (e) => { e.stopPropagation(); saveFromMessage(text, bubble); });
    bubble.append(btn);
  }

  function pageActions(url: string | null): PageAction[] {
    return [
      ...savedToolsFor(url).map((tool): PageAction => ({ key: `tool:${tool.id}`, label: tool.name, note: "你存过", run: () => openTool(tool) })),
      ...skillOperationsFor(url).map((operation): PageAction => ({ key: `operation:${operation.id}`, label: operation.name, note: "直接运行", run: () => startOperation(operation) })),
    ];
  }

  return { repairOperation: (id, index) => showDemonstration({ id, index }), pageActions, handleKeydown: choices.handleKeydown, decorateUserMessage, saveFromText: saveFromMessage };
}
