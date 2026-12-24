export type OptionSpec = string | { value?: string; label?: string; index?: number } | null;

// WHY: runs inside the page, also as source text, so it must not use anything outside itself. Nothing is touched until every wanted option is found, and an unclear name is refused: a wrong choice looks just like a right one.
export function chooseOptions(select: HTMLSelectElement, values: OptionSpec | OptionSpec[]): { selected: string[]; labels: string[] } | { refused: string } {
  const all = [...select.options ?? []], nameOf = (option: HTMLOptionElement) => option.text.trim();
  const refuse = (why: string) => ({ refused: `${why}可选：${all.filter(o => nameOf(o) && !o.matches(":disabled")).map(nameOf).join(" / ").slice(0, 2_000)}。没有改动；不要往网页里加选项，没有合适的就告诉用户。` });
  const wanted = (Array.isArray(values) ? values : [values]).filter(item => item !== null);

  if (select.tagName !== "SELECT") return { refused: "这不是网页自带的下拉框，不能这样选：点开它，再点要的那一项。没有改动。" };

  if (select.matches(":disabled")) return { refused: "这个下拉框现在不可用：先满足页面的条件（例如先选好前一项）。没有改动。" };

  if (!select.multiple && wanted.length > 1) return { refused: "这个下拉框一次只能选一项。没有改动。" };
  const chosen: HTMLOptionElement[] = [];

  for (const item of wanted) {
    const { value, index, label = "" } = typeof item === "string" ? { value: undefined, index: undefined, label: item } : item;
    const name = label.trim(), asked = JSON.stringify(item);
    let found = index !== undefined ? all.slice(index, index + 1) : value !== undefined ? all.filter(o => o.value === value).slice(0, 1) : all.filter(o => nameOf(o) === name || o.label.trim() === name).slice(0, 1);

    if (!found.length && index === undefined && value === undefined) {
      found = all.filter(o => o.value === name).slice(0, 1);

      if (!found.length && name) found = all.filter(o => nameOf(o).includes(name));

      if (!found.length) {
        const inside = all.filter(o => nameOf(o) && name.includes(nameOf(o))), longest = Math.max(...inside.map(o => nameOf(o).length));
        found = inside.filter(o => nameOf(o).length === longest);
      }
    }

    if (!found.length) return refuse(`下拉框没有 ${asked} 这一项。`);

    if (found.length > 1) return refuse(`下拉框里有几项都像 ${asked}，说清是哪一项。`);

    if (found[0]!.matches(":disabled")) return refuse(`${asked} 这一项是灰的，现在不能选。`);
    chosen.push(found[0]!);
  }

  select.focus();

  for (const option of all) option.selected = false;

  for (const option of chosen) option.selected = true;
  select.dispatchEvent(new Event("input", { bubbles: true }));
  select.dispatchEvent(new Event("change", { bubbles: true }));
  const now = [...select.selectedOptions];

  return { selected: now.map(o => o.value), labels: now.map(nameOf) };
}
