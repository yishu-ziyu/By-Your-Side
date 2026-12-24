import type { InputRangeReadout } from "../../../shared/page-readout.js";
import { chooseOptions } from "./choose-options.js";
import { replaceEditableText } from "./editable-text.js";
import { readInputRange } from "./range-input.js";

export type Written = { refused: string } | { filled: true; range?: InputRangeReadout | null; select?: true };

export const WRITE_PARTS = { chooseOptions, replaceEditableText, readInputRange };

// WHY: runs inside the page, also as source text, so everything it calls comes in as an argument. A field is touched only once it is sure to take the value: browsers blank a date or number they cannot read, and a value written into a checkbox, a button or a read-only date shows up without the site ever getting it.
export function writeValue(node: Element, value: string, parts: typeof WRITE_PARTS): Written {
  // WHY: the parts of a native time field live inside it; only their own host is followed, never a neighbour.
  const host = (node.getRootNode?.() as Partial<ShadowRoot> | undefined)?.host;
  const el = (host?.tagName === "INPUT" && (host as HTMLInputElement).type === "time" ? host : node) as HTMLElement;

  if (el.tagName === "SELECT") {
    const chosen = parts.chooseOptions(el as HTMLSelectElement, value);

    return "refused" in chosen ? chosen : { filled: true, select: true };
  }

  if (el.tagName !== "INPUT" && el.tagName !== "TEXTAREA") {
    if (!el.isContentEditable) return { refused: "这里不是输入框，不能填写。没有改动。" };
    el.focus();
    parts.replaceEditableText(el, value);

    return { filled: true };
  }

  const field = el as HTMLInputElement, type = el.tagName === "INPUT" ? field.type : "textarea";

  if (type === "checkbox" || type === "radio") return { refused: "这是勾选框，要点它来勾选，不能填写。没有改动。" };

  if (type === "file") return { refused: "这里要的是文件，请用 upload_file。没有改动。" };

  if (["button", "submit", "reset", "image", "hidden"].includes(type)) return { refused: "这不是能填的框，是按钮就点它。没有改动。" };
  const { min = "", max = "", step = "" } = field;
  const format = ({
    time: "HH:mm 这样的时间（如 19:30）", date: "YYYY-MM-DD 这样的日期（如 2027-02-14）", month: "YYYY-MM 这样的月份（如 2027-02）", week: "YYYY-Www 这样的周（如 2027-W07）",
    "datetime-local": "YYYY-MM-DDTHH:mm 这样的日期时间（如 2027-02-14T19:30）", number: "数字（如 1200，不带逗号和单位）", color: "#rrggbb 这样的颜色（如 #7c3aed）",
    range: `${min || 0} 到 ${max || 100} 的数${step ? `，每格 ${step}` : ""}`,
  } as Record<string, string>)[type];

  if (format && value !== "") {
    const probe = field.cloneNode(false) as HTMLInputElement;
    probe.value = value;

    if (type === "range" ? Number(probe.value) !== Number(value) : type === "color" ? probe.value !== value.trim().toLowerCase() : !probe.value) return { refused: `这个框只收${format}，不认「${value.slice(0, 40)}」。原来的内容没动，没有填写。` };
  }

  field.focus();

  // WHY: checked after focus: some sites keep a field read-only only until the user enters it.
  if (field.readOnly) return { refused: "这个框是只读的：要点它，在弹出的日历或列表里选；直接写进去网站不会认。没有填写。" };

  if (field.matches(":disabled")) return { refused: "这个框现在不可用：先满足页面的条件（例如先选好前一项）。没有填写。" };
  const setter = Object.getOwnPropertyDescriptor(type === "textarea" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value")?.set;

  if (setter) setter.call(field, value);
  else field.value = value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  field.dispatchEvent(new Event("change", { bubbles: true }));

  return { filled: true, range: parts.readInputRange(field) };
}

export const WRITE_VALUE_JS = `function(v) { return (${writeValue.toString()})(this, v, { ${Object.entries(WRITE_PARTS).map(([name, part]) => `${name}: ${part.toString()}`).join(", ")} }); }`;
