import { rowsToGrid } from "../shared/data-grid.js";
import type { Columns } from "../shared/draft-scope.js";
import { activeTargetTab } from "./target-window.js";
import { createElement as icon, X } from "lucide";
import { MISSING_CELL, TabCollectorController, type CollectedRow, type CollectorSession } from "../../../shared/tab-collector.js";

export interface CollectorCardHandle {
  open: () => void;
}

interface CollectorCardOptions {
  composerEl: HTMLElement;
  inputEl: HTMLTextAreaElement;
  explore?: (data:Columns|null,open?:boolean)=>void;
}

function defaultFields(raw: string): string[] {
  const list = raw.split(/[，,、\s]+/).map((s) => s.trim()).filter(Boolean);
  return list.length > 0 ? list.slice(0, 6) : ["标题", "价格", "亮点"];
}

const COLUMN_ROLES = {
  title: new Set(["名称", "标题", "名字", "商品", "产品", "品名", "书名", "酒店", "房源", "餐厅", "店铺", "name", "title", "product"]),
  price: new Set(["价格", "售价", "价钱", "price"]),
  note: new Set(["亮点", "简介", "描述", "卖点", "highlight", "description"]),
};

async function readTabSnapshot(tabId: number, fields: string[]): Promise<CollectedRow | null> {
  try {
    const tab = await activeTargetTab();
    if (tab?.id !== tabId || !tab.url || !/^https?:\/\//i.test(tab.url)) return null;

    const extracted = await chrome.tabs.sendMessage(tabId, {
      type: "bys_selector_extract",
      fields: [
        { name: "__h1", selector: "h1" },
        { name: "__price", selector: "[class*='price'], [id*='price'], .prod-price" },
        { name: "__note", selector: ".prod-note, main p:not([class*='price']), article p:not([class*='price']), p:not([class*='price'])" },
      ],
      labels: fields,
    }).catch(() => null) as { ok?: boolean; data?: Record<string, string>; labeled?: Record<string, string> } | null;

    const raw = extracted?.data ?? {};
    const tabHead = (tab.title ?? "").split(/\s[-–—|_·]\s/)[0]?.trim() ?? "";
    const heading = raw.__h1 ?? "";
    const title = (tabHead && heading.startsWith(tabHead) && heading.length - tabHead.length <= 6 ? tabHead : heading) || tab.title || tab.url;
    const price = raw.__price || "";
    const note = (raw.__note || "").slice(0, 48);

    const cells: CollectedRow["cells"] = {};
    for (const field of fields) {
      const name = field.toLowerCase();
      const guess = COLUMN_ROLES.title.has(name) ? title : COLUMN_ROLES.price.has(name) ? price : COLUMN_ROLES.note.has(name) ? note : "";
      const value = COLUMN_ROLES.title.has(name) ? title : extracted?.labeled?.[field] || guess;
      cells[field] = { value: value || MISSING_CELL, quote: value || title };
    }

    return { tabId, url: tab.url, title, cells };
  } catch {
    return null;
  }
}

export function collectionGrid(session:CollectorSession):Columns|null {
  const fields=session.fields;
  const rows=session.rows.map(row=>[row.title,...fields.map(f=>row.cells[f]?.value??MISSING_CELL)]);
  const grid=rowsToGrid(["网页",...fields],rows,"收集表");
  if(!grid)return null;
  grid.table.origins=grid.rows.map(i=>{
    const {url,tabId,title}=session.rows[i]!;
    return {url,tabId,title};
  });
  return grid.table;
}

export function mountCollectorCard({ composerEl, inputEl, explore }: CollectorCardOptions): CollectorCardHandle {
  const root = document.createElement("section");
  root.id = "collector-card";
  root.className = "bys-tray-card";
  root.hidden = true;
  composerEl.parentElement!.insertBefore(root, composerEl);

  const header = document.createElement("div");
  header.className = "bys-tray-head";
  const titleEl = document.createElement("span");
  titleEl.className = "bys-tray-title";
  titleEl.textContent = "边逛边吸收集表";
  const actionsEl = document.createElement("div");
  actionsEl.className = "bys-tray-actions";

  const toggleBtn = document.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.className = "bys-tray-btn primary";
  toggleBtn.textContent = "开始收集";

  const sendBtn = document.createElement("button");
  sendBtn.type = "button";
  sendBtn.className = "bys-tray-btn";
  sendBtn.textContent = "发给助手对比";
  sendBtn.hidden = true;

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "bys-tray-close";
  closeBtn.title = "收起";
  closeBtn.setAttribute("aria-label", "收起");
  closeBtn.append(icon(X, { width: 16, height: 16, "aria-hidden": "true" }));

  const chartBtn=document.createElement("button");
  chartBtn.type="button";
  chartBtn.textContent="看图表";
  chartBtn.className="bys-tray-btn";
  chartBtn.addEventListener("click",()=>{const grid=collectionGrid(controller.snapshot);if(grid)explore?.(grid,true);});
  actionsEl.append(toggleBtn,chartBtn,sendBtn);
  header.append(titleEl, closeBtn);

  const fieldsInput = document.createElement("input");
  fieldsInput.type = "text";
  fieldsInput.className = "bys-tray-input";
  fieldsInput.value = "名称, 价格, 亮点";
  fieldsInput.placeholder = "列名，如：名称, 价格, 亮点";

  const tableWrap = document.createElement("div");
  tableWrap.className = "bys-tray-table-wrap";

  root.append(header, fieldsInput, tableWrap, actionsEl);

  const render = (session: CollectorSession): void => {
    const grid=explore?collectionGrid(session):null;
    chartBtn.hidden=!grid;
    explore?.(grid);
    toggleBtn.textContent = session.active ? "结束收集" : "开始收集";
    fieldsInput.disabled = session.active;
    fieldsInput.hidden = session.active;
    sendBtn.hidden = session.rows.length < 2;
    toggleBtn.classList.toggle("primary", sendBtn.hidden && !session.active);
    sendBtn.classList.toggle("primary", !sendBtn.hidden);

    if (session.rows.length === 0) {
      const hint = document.createElement("p");
      hint.className = "bys-tray-hint";
      hint.textContent = session.active ? "切到任意网页标签页，这里会自动收进一行。" : "点「开始收集」后，浏览不同标签页会自动汇总成表。";
      tableWrap.replaceChildren(hint);
      return;
    }

    const table = document.createElement("table");
    table.className = "bys-tray-table";
    const thead = document.createElement("thead");
    const headRow = document.createElement("tr");
    for (const field of session.fields) {
      const th = document.createElement("th");
      th.textContent = field;
      headRow.append(th);
    }
    thead.append(headRow);

    const tbody = document.createElement("tbody");
    for (const row of session.rows) {
      const tr = document.createElement("tr");
      tr.className = "bys-tray-row";
      tr.title = "点击跳回原标签页";
      for (const field of session.fields) {
        const td = document.createElement("td");
        td.textContent = row.cells[field]?.value ?? "—";
        if (/^[¥￥$€£+\-−]?[\d,]+(?:\.\d+)?(?:元|㎡|%)?$/.test(td.textContent)) td.dataset.numeric="";
        td.dataset.field=field;
        td.addEventListener("click", () => {
          void controller.inspectCell(row, field);
        });
        tr.append(td);
      }
      tbody.append(tr);
    }

    table.append(thead, tbody);
    tableWrap.replaceChildren(table);
  };

  const controller = new TabCollectorController(
    (tabId, fields) => readTabSnapshot(tabId, fields),
    async (tabId) => {
      try {
        await chrome.tabs.update(tabId, { active: true });
      } catch {
      }
    },
    render,
  );

  const captureActive = async (tabId?: number): Promise<void> => {
    if (!controller.snapshot.active) return;
    try {
      const tab = await activeTargetTab();
      if (tab?.id == null || (tabId != null && tab.id !== tabId)) return;
      if (tab.url) await controller.onTabVisited(tab.id, tab.url, tab.status === "loading");
    } catch {
    }
  };

  toggleBtn.addEventListener("click", () => {
    if (controller.snapshot.active) {
      controller.stop();
      return;
    }
    controller.start(defaultFields(fieldsInput.value));
    void captureActive();
  });

  sendBtn.addEventListener("click", () => {
    const { fields, rows } = controller.snapshot;
    explore?.(null);
    const lines = rows.map((row) => fields.map((f) => `${f}: ${row.cells[f]?.value ?? "—"}`).join(" | "));
    inputEl.value = `这是我刚跨标签页收集到的 ${rows.length} 条记录，请帮我做对比并给出建议：\n${lines.join("\n")}`;
    inputEl.dispatchEvent(new Event("input", { bubbles: true }));
    inputEl.focus();
  });

  closeBtn.addEventListener("click", () => {
    controller.stop();
    explore?.(null);
    root.hidden = true;
  });

  chrome.tabs.onActivated?.addListener((info) => {
    void captureActive(info.tabId);
  });
  chrome.tabs.onUpdated?.addListener((tabId, changeInfo) => {
    if (changeInfo.status === "complete") void captureActive(tabId);
  });

  render(controller.snapshot);

  return {
    open: () => { root.hidden = false; },
  };
}
