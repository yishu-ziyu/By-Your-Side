import { digestFieldValue, type PageActivityInput } from "../../../shared/tab-activity.js";
import { SENSITIVE_FIELD_NAME } from "../../../shared/trace-sanitize.js";
import { isSendLabel } from "../shared/mark-actions.js";
import { OVERLAY_ATTR } from "../shared/overlay.js";
import { TAB_USER_ACTIVITY, WRITE_SLOT_ATTR, WRITE_TRACK_ATTR } from "../shared/user-activity.js";
import { extensionAlive } from "./alive.js";

const CLICKABLE = "a,button,summary,label,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[role=checkbox],[role=switch],[role=radio],input[type=submit],input[type=button]";

const RECHECK_DELAYS_MS = [150, 600] as const;

interface UserActivityHandle {
  stop(): void;
}

interface GlobalWithActivity {
  __sideagentUserActivity?: UserActivityHandle;
}

function squash(text: string | null | undefined, max: number): string {
  return (text ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function wallTimeOf(event: Event): number {
  const ts = typeof event.timeStamp === "number" && Number.isFinite(event.timeStamp) ? event.timeStamp : 0;

  return ts > 0 ? Math.round(performance.timeOrigin + ts) : Date.now();
}

function inOwnOverlay(event: Event): boolean {
  const path = typeof event.composedPath === "function" ? event.composedPath() : [event.target];

  for (const node of path) {
    if (node instanceof Element && (node.hasAttribute(OVERLAY_ATTR) || node.closest(`[${OVERLAY_ATTR}]`))) return true;
  }

  return false;
}

function editableElementOf(node: EventTarget | null): HTMLElement | null {
  if (!(node instanceof Element)) return null;
  const direct = node.closest<HTMLElement>("input,textarea,select,[contenteditable]");

  if (!direct) return null;

  if (direct.isContentEditable) {
    let host = direct;

    while (host.parentElement?.isContentEditable) host = host.parentElement;

    return host;
  }

  return direct;
}

function fieldLabelOf(el: HTMLElement): string {
  const by = el.getAttribute("aria-labelledby");
  const labelledBy = by ? by.split(/\s+/).map(id => el.ownerDocument.getElementById(id)?.textContent ?? "").join(" ") : "";
  const labels = "labels" in el ? (el as HTMLInputElement).labels : null;
  const placeholder = "placeholder" in el ? (el as HTMLInputElement).placeholder : "";

  return squash(el.getAttribute("aria-label") || labelledBy || labels?.[0]?.textContent || placeholder || el.getAttribute("title") || el.getAttribute("name"), 40);
}

function looksLikeCard(value: string): boolean {
  const digits = value.replace(/[\s-]/g, "");

  if (!/^\d{13,19}$/.test(digits)) return false;
  let sum = 0;

  for (let i = 0; i < digits.length; i++) {
    let digit = Number(digits[digits.length - 1 - i]);

    if (i % 2 === 1) digit = digit * 2 > 9 ? digit * 2 - 9 : digit * 2;
    sum += digit;
  }

  return sum % 10 === 0;
}

function readEditableRawValue(el: HTMLElement): string {
  const tag = el.tagName.toLowerCase();

  if (tag === "select") return [...(el as HTMLSelectElement).selectedOptions].map(opt => opt.text.trim()).join(", ");

  if (tag === "input" || tag === "textarea") return String((el as HTMLInputElement).value ?? "");

  if (el.isContentEditable) return (el.innerText ?? "").replace(/\n$/, "");

  return "";
}

function isSensitiveField(el: HTMLElement, rawValue: string): boolean {
  const tag = el.tagName.toLowerCase();

  if (tag === "input") {
    const input = el as HTMLInputElement;

    if (input.type === "password" || input.hasAttribute("data-bys-was-password")) return true;
  }

  const auto = String(el.getAttribute("autocomplete") ?? "");

  if (/one-time-code|cc-(number|csc|exp)/i.test(auto)) return true;

  if (rawValue && looksLikeCard(rawValue)) return true;
  const combined = [el.getAttribute("name"), el.id, fieldLabelOf(el), el.getAttribute("placeholder"), el.getAttribute("aria-label"), el.getAttribute("title")]
    .map(part => String(part ?? "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_\-.]+/g, " ").toLowerCase())
    .join(" ");

  return SENSITIVE_FIELD_NAME.test(combined);
}

function trackedElements(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(`[${WRITE_TRACK_ATTR}]`)];
}

function fieldSnapshot(el: HTMLElement): { writeId?: string; fieldSlot?: string; label?: string; sensitive: boolean; digest: string; isEmpty: boolean } {
  const raw = readEditableRawValue(el);
  const sensitive = isSensitiveField(el, raw);
  const writeId = el.getAttribute(WRITE_TRACK_ATTR) || undefined;
  const fieldSlot = el.getAttribute(WRITE_SLOT_ATTR) || undefined;
  const label = sensitive ? undefined : fieldLabelOf(el) || undefined;

  return {
    writeId,
    fieldSlot,
    label,
    sensitive,
    digest: digestFieldValue(raw),
    isEmpty: raw.trim().length === 0,
  };
}

export function installUserActivity(): UserActivityHandle | null {
  if (window.top !== window || !/^https?:/i.test(location.href)) return null;
  const global = globalThis as GlobalWithActivity;

  global.__sideagentUserActivity?.stop();

  const controller = new AbortController();
  const timers = new Set<number>();
  let stopped = false;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    controller.abort();

    for (const timer of timers) clearTimeout(timer);
    timers.clear();

    if (global.__sideagentUserActivity === handle) delete global.__sideagentUserActivity;
  };

  const emit = (event: PageActivityInput) => {
    if (stopped) return;

    if (!extensionAlive()) { stop(); return; }

    try {
      void chrome.runtime.sendMessage({ type: TAB_USER_ACTIVITY, event }).catch(() => {
        if (!extensionAlive()) stop();
      });
    } catch {
      stop();
    }
  };

  const scheduleTrackedRecheck = (targets: Array<{ el: HTMLElement; writeId?: string; fieldSlot?: string; label?: string; sensitive: boolean }>, afterSubmit: boolean) => {
    if (!targets.length) return;

    for (const delay of RECHECK_DELAYS_MS) {
      const id = window.setTimeout(() => {
        timers.delete(id);

        if (stopped || !extensionAlive()) { stop(); return; }
        const now = Date.now();

        for (const item of targets) {
          if (!item.el.isConnected) {
            emit({
              kind: "field_state",
              wallTime: now,
              writeId: item.writeId,
              fieldSlot: item.fieldSlot,
              label: item.label,
              sensitive: item.sensitive,
              isEmpty: true,
              detached: true,
              afterSubmit,
            });
            continue;
          }

          const snap = fieldSnapshot(item.el);

          emit({
            kind: "field_state",
            wallTime: now,
            writeId: snap.writeId ?? item.writeId,
            fieldSlot: snap.fieldSlot ?? item.fieldSlot,
            label: snap.label ?? item.label,
            sensitive: snap.sensitive || item.sensitive,
            digest: snap.digest,
            isEmpty: snap.isEmpty,
            detached: false,
            afterSubmit,
          });
        }
      }, delay);

      timers.add(id);
    }
  };

  const trackedDescriptors = (primary?: HTMLElement | null) => {
    const elements = new Set<HTMLElement>(trackedElements());

    if (primary && (primary.hasAttribute(WRITE_TRACK_ATTR) || primary.hasAttribute(WRITE_SLOT_ATTR))) elements.add(primary);

    return [...elements].map(el => {
      const snap = fieldSnapshot(el);

      return { el, writeId: snap.writeId, fieldSlot: snap.fieldSlot, label: snap.label, sensitive: snap.sensitive, isEmpty: snap.isEmpty };
    });
  };

  const onPointerDown = (event: PointerEvent) => {
    if (!event.isTrusted || inOwnOverlay(event)) return;
    emit({ kind: "pointerdown", x: Math.round(event.clientX), y: Math.round(event.clientY), wallTime: wallTimeOf(event) });
  };

  const onClick = (event: MouseEvent) => {
    if (!event.isTrusted || inOwnOverlay(event) || !(event.target instanceof Element)) return;
    const wall = wallTimeOf(event);
    const control = event.target.closest<HTMLElement>(CLICKABLE);
    const label = control
      ? squash(control.getAttribute("aria-label") || control.innerText || (control as HTMLInputElement).value || control.title, 40)
      : "";
    const role = control ? (control.getAttribute("role") || control.tagName.toLowerCase()).slice(0, 32) : undefined;
    const isSend = Boolean(label && isSendLabel(label)) || (control instanceof HTMLInputElement && control.type === "submit") || (control instanceof HTMLButtonElement && control.type === "submit");

    emit({ kind: "click", x: Math.round(event.clientX), y: Math.round(event.clientY), wallTime: wall, ...(label ? { label } : {}), ...(role ? { role } : {}), ...(isSend ? { isSendLike: true } : {}) });

    if (isSend) {
      const tracked = trackedDescriptors();
      const nonEmpty = tracked.find(item => !item.isEmpty) ?? tracked[0];

      emit({
        kind: "submit_intent",
        via: "click",
        wallTime: wall,
        x: Math.round(event.clientX),
        y: Math.round(event.clientY),
        ...(label ? { buttonLabel: label } : {}),
        ...(nonEmpty?.writeId ? { writeId: nonEmpty.writeId } : {}),
        ...(nonEmpty?.fieldSlot ? { fieldSlot: nonEmpty.fieldSlot } : {}),
        ...(nonEmpty?.label ? { fieldLabel: nonEmpty.label } : {}),
        ...(nonEmpty?.sensitive ? { sensitive: true } : {}),
        hadContent: nonEmpty ? !nonEmpty.isEmpty : true,
      });
      scheduleTrackedRecheck(tracked, true);
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (!event.isTrusted || event.isComposing || inOwnOverlay(event)) return;
    const wall = wallTimeOf(event);
    const editable = editableElementOf(event.target);
    const isSubmitKey = event.key === "Enter" && (!event.shiftKey || event.metaKey || event.ctrlKey);
    const snap = editable ? fieldSnapshot(editable) : null;

    emit({
      kind: "keydown",
      key: event.key.slice(0, 32),
      wallTime: wall,
      ...(isSubmitKey ? { isSubmitKey: true } : {}),
      ...(snap?.writeId ? { writeId: snap.writeId } : {}),
      ...(snap?.fieldSlot ? { fieldSlot: snap.fieldSlot } : {}),
      ...(snap?.label ? { label: snap.label } : {}),
      ...(snap?.sensitive ? { sensitive: true } : {}),
      ...(snap ? { nonEmpty: !snap.isEmpty } : {}),
    });

    if (isSubmitKey && editable) {
      const tracked = trackedDescriptors(editable);

      if (snap?.writeId || snap?.fieldSlot || tracked.length > 0) {
        emit({
          kind: "submit_intent",
          via: "enter",
          wallTime: wall,
          ...(snap?.writeId ? { writeId: snap.writeId } : {}),
          ...(snap?.fieldSlot ? { fieldSlot: snap.fieldSlot } : {}),
          ...(snap?.label ? { fieldLabel: snap.label } : {}),
          ...(snap?.sensitive ? { sensitive: true } : {}),
          hadContent: snap ? !snap.isEmpty : true,
        });
        scheduleTrackedRecheck(tracked, true);
      }
    }
  };

  const onInputOrChange = (event: Event) => {
    if (!event.isTrusted || inOwnOverlay(event)) return;
    const editable = editableElementOf(event.target);

    if (!editable) return;
    const snap = fieldSnapshot(editable);

    if (!snap.writeId && !snap.fieldSlot) return;
    emit({
      kind: "input",
      wallTime: wallTimeOf(event),
      writeId: snap.writeId,
      fieldSlot: snap.fieldSlot,
      label: snap.label,
      sensitive: snap.sensitive,
      digest: snap.digest,
      isEmpty: snap.isEmpty,
    });
  };

  const onSubmit = (event: SubmitEvent) => {
    if (!event.isTrusted || inOwnOverlay(event)) return;
    const wall = wallTimeOf(event);
    const tracked = trackedDescriptors();
    const nonEmpty = tracked.find(item => !item.isEmpty) ?? tracked[0];

    emit({
      kind: "submit_intent",
      via: "form",
      wallTime: wall,
      ...(nonEmpty?.writeId ? { writeId: nonEmpty.writeId } : {}),
      ...(nonEmpty?.fieldSlot ? { fieldSlot: nonEmpty.fieldSlot } : {}),
      ...(nonEmpty?.label ? { fieldLabel: nonEmpty.label } : {}),
      ...(nonEmpty?.sensitive ? { sensitive: true } : {}),
      hadContent: nonEmpty ? !nonEmpty.isEmpty : true,
    });
    scheduleTrackedRecheck(tracked, true);
  };

  const onPopState = () => {
    emit({ kind: "spa_nav", wallTime: Date.now(), navType: "traverse", url: location.href.slice(0, 2048) });
  };

  const opts = { capture: true, signal: controller.signal };

  document.addEventListener("pointerdown", onPointerDown, opts);
  document.addEventListener("click", onClick, opts);
  document.addEventListener("keydown", onKeyDown, opts);
  document.addEventListener("input", onInputOrChange, opts);
  document.addEventListener("change", onInputOrChange, opts);
  document.addEventListener("submit", onSubmit, opts);
  window.addEventListener("popstate", onPopState, { signal: controller.signal });

  const nav = (window as unknown as { navigation?: EventTarget }).navigation;

  nav?.addEventListener?.("navigate", ((event: Event) => {
    const ne = event as Event & { navigationType?: unknown; destination?: { url?: unknown } };
    const navType = ne.navigationType;

    if (navType !== "push" && navType !== "replace" && navType !== "traverse" && navType !== "reload") return;
    const url = typeof ne.destination?.url === "string" ? ne.destination.url : location.href;

    emit({ kind: "spa_nav", wallTime: wallTimeOf(event), navType, url: url.slice(0, 2048) });
  }) as EventListener, { signal: controller.signal });

  const handle: UserActivityHandle = { stop };

  global.__sideagentUserActivity = handle;

  return handle;
}
