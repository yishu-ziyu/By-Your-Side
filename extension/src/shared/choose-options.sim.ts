import assert from "node:assert/strict";
import test from "node:test";
import { chooseOptions, type OptionSpec } from "./choose-options.js";

function dropdown(names: Array<string | { text: string; value?: string; disabled?: true }>, { multiple = false, disabled = false, start = 0 } = {}) {
  const options = names.map((entry, index) => {
    const { text, value = text, disabled: off = undefined } = typeof entry === "string" ? { text: entry } : entry;

    return { text, value, label: text, selected: index === start, matches: () => !!off };
  });
  const events: string[] = [];
  const select = { tagName: "SELECT", options, multiple, matches: () => disabled, focus() {}, dispatchEvent: (event: Event) => events.push(event.type), get selectedOptions() { return options.filter(o => o.selected); } };
  // WHY: built from source text, the way it reaches the page, so a use of anything outside the function throws here; __name is only added by the test runner.
  const inPage = new Function("__name", `return (${chooseOptions.toString()})`)((fn: unknown) => fn) as typeof chooseOptions;

  return { events, choose: (values: OptionSpec | OptionSpec[]) => inPage(select as unknown as HTMLSelectElement, values), now: () => select.selectedOptions.map(o => o.text) };
}

const PEOPLE = ["请选择", "1", "2", "10", "12"];

test("the option asked for is chosen, by its text first, then its value, then a name that can only mean one", () => {
  for (const [asked, want] of [["10", "10"], ["10 人", "10"], ["2人", "2"], [{ index: 1 }, "1"], [{ value: "12" }, "12"], [{ label: "2" }, "2"]] as Array<[OptionSpec, string]>) {
    const box = dropdown(PEOPLE);
    box.choose(asked);
    assert.deepEqual([box.now(), box.events], [[want], ["input", "change"]], JSON.stringify(asked));
  }

  const swapped = dropdown([{ text: "0", value: "1" }, { text: "1", value: "2" }], { start: 0 });
  swapped.choose("1");
  assert.deepEqual(swapped.now(), ["1"]);

  const tags = dropdown(["红", "绿", "蓝"], { multiple: true });
  assert.deepEqual(tags.choose(["红", "蓝"]), { selected: ["红", "蓝"], labels: ["红", "蓝"] });
});

test("a refused choice leaves the page as it was and says what there is", () => {
  const cases: Array<[Parameters<typeof dropdown>, OptionSpec | OptionSpec[], RegExp]> = [
    [[["", "上海", "北京"], { start: 1 }], "广州", /没有 "广州" 这一项。可选：上海 \/ 北京/],
    [[["上海市区", "上海郊区", "北京"], { start: 2 }], "上海", /几项都像/],
    [[["经济舱", { text: "头等舱", disabled: true }]], "头等舱", /灰的/],
    [[["甲", "乙"], { disabled: true }], "乙", /不可用/],
    [[["甲", "乙", "丙"]], ["乙", "丙"], /一次只能选一项/],
    [[["红", "绿"], { multiple: true }], ["绿", "紫"], /没有 "紫"/],
  ];

  for (const [box, asked, why] of cases) {
    const list = dropdown(...box), before = list.now(), result = list.choose(asked);
    assert.match("refused" in result ? result.refused : "", why);
    assert.deepEqual([list.now(), list.events], [before, []]);
  }
});
