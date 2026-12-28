import { PICK_MAX, PICK_TEXT_MAX, isPagePick } from "../../../../shared/page-pick.js";
import type { PageContext, PickAttachment } from "../../../../shared/protocol.js";
import { hasSecretText } from "../../../../shared/cursor-ask.js";
import { inFilter, type Source, type Scope } from "../../shared/draft-scope.js";

export function dataRows(source: Source, scope: Scope) {
  if (source.kind === "table" && scope.kind === "table") {
    const col = source.columns[scope.column]!;
    const title = `${col.name}${col.unit ? `（${col.unit}）` : ""} · ${scope.last - scope.first + 1} 行`;
    const descriptor = `${source.title ?? ""} / ${source.label || "项目"} / ${col.name} ${col.unit}`;
    const rows = source.rows.slice(scope.first, scope.last + 1).map((label, offset) => {
      const i = scope.first + offset;
      const cell = col.data[i] == null ? null : (col.cells?.[i] ?? col.data[i]);
      const origin = source.origins?.[i];
      return JSON.stringify(origin ? [label, cell, origin.url] : [label, cell]);
    });
    return { title, descriptor, rows };
  }
  if (source.kind === "homes" && scope.kind === "homes") {
    const matches = source.items.filter((item) => inFilter(item, scope));
    return {
      title: `符合筛选的房源 · ${matches.length} 套`,
      descriptor: `月租上限 ${scope.budget} 元，至少 ${scope.area} 平方米。共核对 ${source.items.length} 套，匹配 ${matches.length} 套。名称 / 月租 / 面积 / 近地铁标记`,
      rows: matches.map((r) => JSON.stringify([r.name, r.price, r.area, r.near ? "有标记" : "未标记"])),
    };
  }
  if (source.kind === "video" && scope.kind === "video" && scope.target === "article" && source.article)
    return { title: "原帖正文", descriptor: "在视频旁选中的文字", rows: [source.article] };
  return null;
}

export function asPicks(source: Source, scope: Scope, page: PageContext): PickAttachment[] {
  const data = dataRows(source, scope);
  if (!data || hasSecretText(page.url + page.title + data.descriptor + data.rows.join("\n"))) return [];
  const parts = [data.descriptor];
  for (const row of data.rows) {
    if (parts.at(-1)!.length + row.length + 1 > PICK_TEXT_MAX) parts.push(data.descriptor);
    parts[parts.length - 1] += "\n" + row;
  }
  if (parts.length > PICK_MAX) return [];
  const title = data.title.slice(0, 78);
  const picks = parts.map((text) => ({
    id: crypto.randomUUID(),
    tabId: page.tabId,
    url: page.url,
    pageTitle: page.title.slice(0, 300),
    title,
    text,
  }));
  return picks.every(isPagePick) ? picks.map((pick) => ({ id: pick.id, type: "pick", pick, name: title })) : [];
}
