export type CommitKind = "submit" | "delete";

export interface ButtonPlace { submits: boolean; search: boolean; dialog: boolean; link: boolean }

const DELETE = [
  /^(?:确认|确定|永久|彻底|立即|全部|批量|一键)*(?:删除(?!线|格式)|删掉|销毁)/, // WHY: hardcode-ok button label on the page, not user words
  /^(?:确认|确定|永久|立即|申请)*注销(?:账号|账户|帐号|帐户|用户)/, // WHY: hardcode-ok button label on the page, not user words
  /^(?:确认|确定|永久|立即)+注销$/, // WHY: hardcode-ok button label on the page, not user words
  /^清空(?:回收站|废纸篓)/, // WHY: hardcode-ok button label on the page, not user words
  /^(?:(?:yes|confirm|permanently),?\s+)*(?:delete|erase|destroy)\b/i, // WHY: hardcode-ok button label on the page, not user words
  /^(?:(?:yes|confirm|permanently),?\s+)*(?:close|deactivate|terminate) (?:my |your |this )?account\b/i, // WHY: hardcode-ok button label on the page, not user words
];

const SUBMIT = [
  /^(?:确认|确定|立即|马上|保存并|完成并)*提交(?!记录|历史|时间|次数|中|人|者|于)/, // WHY: hardcode-ok button label on the page, not user words
  /^(?:confirm (?:and|&) )?submit\b/i, // WHY: hardcode-ok button label on the page, not user words
];

const APPLY = [
  /^(?:确认|确定|立即|马上|我要|完成)*(?:预订|预定|预约|报名|申请|注册|投递|下单|登记)/, // WHY: hardcode-ok button label on the page, not user words
  /^(?:confirm |complete |finish )?(?:your |my )?(?:apply|register|sign up|enroll|rsvp|reserve|book|booking|reservation|registration)\b/i, // WHY: hardcode-ok button label on the page, not user words
];

export const DELETE_LABELS: readonly RegExp[] = DELETE;

export const COMMIT_LABELS: readonly RegExp[] = [...DELETE, ...SUBMIT, ...APPLY];

// WHY: only irreversible steps ask first. A search box, or a link that merely opens a form, can always be undone by going back.
export function commitOf(names: readonly string[], place?: ButtonPlace): { kind: CommitKind; label: string } | null {
  for (const raw of names) {
    const label = raw.trim().replace(/\s+/g, " ");
    if (DELETE.some(rule => rule.test(label))) return { kind: "delete", label };
    if (place?.search) continue;
    if (!place?.link && SUBMIT.some(rule => rule.test(label))) return { kind: "submit", label };
    if (place?.submits && APPLY.some(rule => rule.test(label))) return { kind: "submit", label };
  }

  return null;
}

export function buttonPlaceInPage(el: Element): ButtonPlace {
  const owner = el.closest('button,[role="button"],input[type="submit"],input[type="button"],input[type="image"],a') ?? el;
  const form = ("form" in owner && owner.form instanceof HTMLFormElement ? owner.form : null) ?? owner.closest("form");
  const fields = form ? [...form.querySelectorAll<HTMLInputElement>("input,textarea,select")].filter(field => !/^(hidden|submit|button|image|reset)$/.test(field.type) && field.getClientRects().length > 0) : [];
  const only = fields.length === 1 ? fields[0]! : null;
  const search = !!owner.closest('[role="search"],search') || (!!only && (only.type === "search" || /search|query|keyword|^(q|wd|kw)$|搜|查找|查询/i.test([only.name, only.id, only.placeholder, only.getAttribute("aria-label")].filter(Boolean).join(" ")))); // WHY: hardcode-ok field names on the page, not user words
  const href = owner.tagName === "A" ? owner.getAttribute("href") ?? "" : "";

  return {
    submits: !!form && "type" in owner && (owner.type === "submit" || owner.type === "image"),
    search,
    dialog: !!owner.closest('dialog,[role="dialog"],[role="alertdialog"],[aria-modal="true"]'),
    link: !!href && !/^(#|javascript:)/i.test(href),
  };
}
