import { plainError } from "../../../shared/user-facing.js";
import { confirmAction } from "../shared/confirm-action.js";
import { el } from "../shared/display.js";
import { loadOwnPlugins, OWN_PLUGIN_KEYS, removeOwnPlugin, setPlugin, type OwnPlugin } from "../shared/own-plugins.js";
import { notifySettings } from "./feedback.js";

type BindToggle = (input: HTMLInputElement, save: (on: boolean) => Promise<void>) => void;

export function mountOwnPlugins(list: HTMLElement, bindToggle: BindToggle): void {
  let shown = "";
  let latest = 0;

  async function remove(item: OwnPlugin): Promise<void> {
    if (!await confirmAction({ title: `删除「${item.name}」？`, description: "删除后不能恢复。只是暂时不用，关掉就可以。", confirmLabel: "删除" })) return;

    try {
      await removeOwnPlugin(item.id);
      notifySettings(`已删除「${item.name}」。`);
    } catch (error) {
      notifySettings(`没删成：${plainError(error, "请再试一次")}`, "err");
    }
    await render();
  }

  function row(item: OwnPlugin): HTMLElement {
    const node = el("div", "row");
    const main = el("span", "row-main");
    const detail = el("span", "row-desc own-plugin-detail", item.detail);
    detail.title = item.detail;
    main.append(el("span", "row-title", item.name), detail);
    const del = el("button", "btn btn-quiet own-plugin-delete", "删除");
    del.type = "button";
    del.setAttribute("aria-label", `删除${item.name}`);
    del.addEventListener("click", () => void remove(item));
    const input = el("input", "sw");
    input.type = "checkbox";
    input.setAttribute("role", "switch");
    input.setAttribute("aria-label", item.name);
    input.dataset.ownPlugin = item.id;
    bindToggle(input, on => setPlugin(item.id, on));
    const controls = el("span", "row-ctl");
    controls.append(del, input);
    node.append(main, controls);

    return node;
  }

  async function render(): Promise<void> {
    const turn = ++latest;
    const loaded = await loadOwnPlugins().catch(() => null);

    if (turn !== latest) return;
    const items = loaded?.items ?? [];
    const signature = JSON.stringify([loaded === null, loaded?.unreadable, items.map(({ id, name, detail }) => [id, name, detail])]);

    if (signature !== shown) {
      shown = signature;
      const problem = loaded === null || loaded.unreadable ? [el("p", "empty", "有些网站做法暂时读不出来，内容没有改动。请稍后重开设置。")] : [];
      const isExperience = (item: OwnPlugin) => item.id.startsWith("experience:");
      const rows = (members: OwnPlugin[]) => { const box = el("div", "surface rows"); box.append(...members.map(row)); return box; };
      const group = (title: string, note: string, members: OwnPlugin[]) => members.length ? [el("h3", "own-plugin-group", title), el("p", "sx-sub", note), rows(members)] : [];
      list.replaceChildren(
        ...problem,
        ...group("经验", "助手绕过弯、你留下的提醒。到了同一个网站会先看一眼。", items.filter(isExperience)),
        ...group("技能", "能直接用的做法。新建和编辑在侧栏：输入 /，选「管理技能」。", items.filter(item => !isExperience(item))),
      );
      if (!list.children.length) list.append(el("p", "empty", "还没有。让助手做成一件事后，可以把它存下来。"));
    }

    for (const item of items) {
      const input = list.querySelector<HTMLInputElement>(`[data-own-plugin="${CSS.escape(item.id)}"]`)!;
      if (input.getAttribute("aria-busy") === "true") continue;
      input.checked = item.on && !item.blocked;
      input.disabled = item.blocked;
    }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && OWN_PLUGIN_KEYS.some(key => key in changes)) void render();
  });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) void render(); });
  void render();
}
