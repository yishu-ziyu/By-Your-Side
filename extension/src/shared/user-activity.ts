import { isFieldSlot, type PageActivityInput } from "../../../shared/tab-activity.js";

export const TAB_USER_ACTIVITY = "sideagent:tab_user_activity";
export const WRITE_TRACK_ATTR = "data-bys-write-id";
export const WRITE_SLOT_ATTR = "data-bys-write-slot";

export interface TabUserActivityMessage {
  type: typeof TAB_USER_ACTIVITY;
  event: PageActivityInput;
}

const VALID_SUBMIT_VIA = new Set(["enter", "click", "form"]);
const VALID_NAV_TYPE = new Set(["push", "replace", "traverse", "reload"]);

function isFiniteNum(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isOptStr(value: unknown, max: number): boolean {
  return value === undefined || (typeof value === "string" && value.length <= max);
}

function isOptBool(value: unknown): boolean {
  return value === undefined || typeof value === "boolean";
}

function isOptSlot(value: unknown): boolean {
  return value === undefined || isFieldSlot(value);
}

function isFieldBase(e: Record<string, unknown>): boolean {
  return isOptStr(e.writeId, 64) && isOptSlot(e.fieldSlot) && isOptStr(e.label, 80) && isOptBool(e.sensitive);
}

function isSubmitIntentInput(e: Record<string, unknown>): boolean {
  return typeof e.via === "string" && VALID_SUBMIT_VIA.has(e.via)
    && (e.x === undefined || isFiniteNum(e.x)) && (e.y === undefined || isFiniteNum(e.y))
    && isOptStr(e.buttonLabel, 80) && isOptStr(e.writeId, 64) && isOptSlot(e.fieldSlot)
    && isOptStr(e.fieldLabel, 80) && isOptBool(e.sensitive) && isOptBool(e.hadContent);
}

export function isPageActivityInput(value: unknown): value is PageActivityInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const e = value as Record<string, unknown>;

  if (!isFiniteNum(e.wallTime) || e.wallTime < 0) return false;

  if (e.kind === "pointerdown") return isFiniteNum(e.x) && isFiniteNum(e.y);

  if (e.kind === "click") return isFiniteNum(e.x) && isFiniteNum(e.y) && isOptStr(e.label, 80) && isOptStr(e.role, 32) && isOptBool(e.isSendLike);

  if (e.kind === "keydown") return typeof e.key === "string" && e.key.length <= 32 && isOptBool(e.isSubmitKey) && isFieldBase(e) && isOptBool(e.nonEmpty);

  if (e.kind === "input") return isFieldBase(e) && (e.x === undefined || isFiniteNum(e.x)) && (e.y === undefined || isFiniteNum(e.y)) && isOptStr(e.digest, 64) && isOptBool(e.isEmpty) && (e.fromChange === undefined || e.fromChange === true);

  if (e.kind === "submit_intent") return isSubmitIntentInput(e);

  if (e.kind === "field_state") return isFieldBase(e) && isOptStr(e.digest, 64) && isOptBool(e.isEmpty) && isOptBool(e.detached) && isOptBool(e.afterSubmit);

  if (e.kind === "compose") return typeof e.active === "boolean";

  if (e.kind === "spa_nav") return typeof e.navType === "string" && VALID_NAV_TYPE.has(e.navType) && typeof e.url === "string" && e.url.length <= 2048;

  return false;
}

export function isTabUserActivityMessage(value: unknown): value is TabUserActivityMessage {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const msg = value as Record<string, unknown>;

  return msg.type === TAB_USER_ACTIVITY && isPageActivityInput(msg.event);
}
