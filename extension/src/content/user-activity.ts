import { digestFieldValue, type PageActivityInput } from "../../../shared/tab-activity.js";
import { SENSITIVE_FIELD_NAME } from "../../../shared/trace-sanitize.js";
import { looksLikeCard, readFieldInPage } from "../shared/field-read-in-page.js";
import { isSendLabel } from "../shared/mark-actions.js";
import { OVERLAY_ATTR } from "../shared/overlay.js";
import { TAB_USER_ACTIVITY, WRITE_SLOT_ATTR, WRITE_TRACK_ATTR } from "../shared/user-activity.js";
import { extensionAlive, tell } from "./alive.js";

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
  if (typeof event.composedPath === "function") {
    const path = event.composedPath();
    let reachedDoc = false;

    for (const node of path) {
      if (node === document) reachedDoc = true;
      if (node instanceof Element && node.hasAttribute(OVERLAY_ATTR)) return true;
    }

    // WHY: composedPath() already traverses all ancestors across shadow roots when connected to document; only fall back to closest() for synthetic events with truncated paths.
    if (reachedDoc) return false;
  }

  return event.target instanceof Element && Boolean(event.target.closest(`[${OVERLAY_ATTR}]`));
}

// WHY: a checked box carries no field content, and no user can flip one without a pointer, key or click event of their own.
function isToggle(el: HTMLElement): boolean {
  return el.tagName === "INPUT" && ["checkbox", "radio"].includes((el as HTMLInputElement).type);
}

function isFileChooser(node: EventTarget | null): boolean {
  return node instanceof Element && node.tagName === "INPUT" && (node as HTMLInputElement).type === "file";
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

function readEditableRawValue(el: HTMLElement): string {
  const tag = el.tagName.toLowerCase();

  if (tag === "select") return [...(el as HTMLSelectElement).selectedOptions].map(opt => opt.text.trim()).join(", ");

  if (tag === "input" || tag === "textarea") return String((el as HTMLInputElement).value ?? "");

  if (el.isContentEditable) return (el.innerText ?? "").replace(/\n$/, "");

  return "";
}

function isTrackedField(el: HTMLElement): boolean {
  return Boolean(el.getAttribute(WRITE_TRACK_ATTR) || el.getAttribute(WRITE_SLOT_ATTR));
}

function trackedElements(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(`[${WRITE_TRACK_ATTR}]`)];
}

function fieldMeta(el: HTMLElement): { writeId?: string; fieldSlot?: string; label?: string; sensitive: boolean; isEmpty: boolean; raw: string } {
  const raw = readEditableRawValue(el);
  const sensitive = looksLikeCard(raw) || !!readFieldInPage.call(el, null, 0, SENSITIVE_FIELD_NAME.source)?.sensitive;
  const writeId = el.getAttribute(WRITE_TRACK_ATTR) || undefined;
  const fieldSlot = el.getAttribute(WRITE_SLOT_ATTR) || undefined;
  const label = sensitive ? undefined : fieldLabelOf(el) || undefined;

  return {
    writeId,
    fieldSlot,
    label,
    sensitive,
    isEmpty: raw.trim().length === 0,
    raw,
  };
}

function fieldSnapshot(el: HTMLElement): { writeId?: string; fieldSlot?: string; label?: string; sensitive: boolean; digest: string; isEmpty: boolean } {
  const meta = fieldMeta(el);

  return {
    writeId: meta.writeId,
    fieldSlot: meta.fieldSlot,
    label: meta.label,
    sensitive: meta.sensitive,
    digest: digestFieldValue(meta.raw),
    isEmpty: meta.isEmpty,
  };
}

const submitIntent = (via: "click" | "enter" | "form", wallTime: number, field?: { writeId?: string; fieldSlot?: string; label?: string; sensitive: boolean; isEmpty: boolean } | null) =>
  ({ kind: "submit_intent" as const, via, wallTime, writeId: field?.writeId, fieldSlot: field?.fieldSlot, fieldLabel: field?.label, sensitive: field?.sensitive || undefined, hadContent: !field?.isEmpty });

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
    clearTimeout(causeTimer);

    for (const timer of timers) clearTimeout(timer);
    timers.clear();

    if (global.__sideagentUserActivity === handle) delete global.__sideagentUserActivity;
  };

  // WHY: the browser and page handlers fire input and submit on their own while carrying out an activation; only the listener in the page can tell which activation, because it is the same task.
  let cause: { x: number; y: number } | "key" | "script" | "upload" | null = null;
  let causeTimer: number | undefined;

  const beginCause = (next: NonNullable<typeof cause>) => {
    cause = next;
    clearTimeout(causeTimer);
    causeTimer = window.setTimeout(() => { cause = null; }, 0);
  };

  // WHY: a script event inside a user's or the assistant's own gesture belongs to that gesture.
  const beginScriptCause = (next: "script" | "upload") => {
    if (!cause) beginCause(next);
  };

  const emit = (event: PageActivityInput) => {
    if (stopped) return;

    if (extensionAlive()) void tell({ type: TAB_USER_ACTIVITY, event });
    else stop();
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

  const trackedDescriptors = (
    primary?: HTMLElement | null,
    primaryMeta?: { writeId?: string; fieldSlot?: string; label?: string; sensitive: boolean; isEmpty: boolean } | null,
  ) => {
    const elements = new Set<HTMLElement>(trackedElements());

    if (primary && isTrackedField(primary)) elements.add(primary);

    return [...elements].map(el => {
      const snap = el === primary && primaryMeta ? primaryMeta : fieldMeta(el);

      return { el, writeId: snap.writeId, fieldSlot: snap.fieldSlot, label: snap.label, sensitive: snap.sensitive, isEmpty: snap.isEmpty };
    });
  };

  const pointOf = (event: MouseEvent) => ({ x: Math.round(event.clientX), y: Math.round(event.clientY) });

  const onPointerDown = (event: PointerEvent) => {
    if (inOwnOverlay(event)) return;

    if (!event.isTrusted) {
      beginScriptCause("script");
      return;
    }

    const at = pointOf(event);

    beginCause(at);
    emit({ kind: "pointerdown", ...at, wallTime: wallTimeOf(event) });
  };

  // WHY: the browser delivers the release of a button or key in a later task than the press, and controls that act on pointerup, mouseup or keyup run in that one.
  const onPointerUp = (event: PointerEvent) => {
    if (event.isTrusted && !inOwnOverlay(event)) beginCause(pointOf(event));
  };

  const onKeyUp = (event: KeyboardEvent) => {
    if (event.isTrusted && !inOwnOverlay(event)) beginCause("key");
  };

  const onClick = (event: MouseEvent) => {
    if (inOwnOverlay(event) || !(event.target instanceof Element)) return;

    if (!event.isTrusted) {
      beginScriptCause("script");
      return;
    }

    const at = pointOf(event);

    // WHY: a click at 0,0 comes from a key or an assistive tool and must not replace the pointer position of the gesture that led to it.
    if (at.x || at.y) beginCause(at);
    else if (!cause) beginCause("key");
    const wall = wallTimeOf(event);
    const control = event.target.closest<HTMLElement>(CLICKABLE);
    const label = control
      ? squash(control.getAttribute("aria-label") || control.innerText || (control as HTMLInputElement).value || control.title, 40)
      : "";
    const role = control ? (control.getAttribute("role") || control.tagName.toLowerCase()).slice(0, 32) : undefined;
    const isSend = Boolean(label && isSendLabel(label)) || (control instanceof HTMLInputElement || control instanceof HTMLButtonElement) && control.type === "submit" && !!control.form;

    emit({ kind: "click", x: Math.round(event.clientX), y: Math.round(event.clientY), wallTime: wall, ...(label ? { label } : {}), ...(role ? { role } : {}), ...(isSend ? { isSendLike: true } : {}) });

    if (isSend) {
      const tracked = trackedDescriptors();
      const nonEmpty = tracked.find(item => !item.isEmpty) ?? tracked[0];

      emit({ ...submitIntent("click", wall, nonEmpty), x: Math.round(event.clientX), y: Math.round(event.clientY), buttonLabel: label || undefined });
      scheduleTrackedRecheck(tracked, true);
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (!event.isTrusted || inOwnOverlay(event)) return;
    beginCause("key");

    if (event.isComposing) return;
    const wall = wallTimeOf(event);
    const editable = editableElementOf(event.target);
    const isSubmitKey = event.key === "Enter" && (!event.shiftKey || event.metaKey || event.ctrlKey);
    // WHY: untracked editors never have assistant write metadata, so avoid full-text innerText/card/digest work per keystroke while still emitting lightweight keydown activity for soft-yield and route attribution.
    const snap = editable && isTrackedField(editable) ? fieldMeta(editable) : null;

    emit({
      kind: "keydown",
      // WHY: when the browser fills in a saved login it fires a key event that has no key.
      key: (event.key ?? "").slice(0, 32),
      wallTime: wall,
      ...(isSubmitKey ? { isSubmitKey: true } : {}),
      ...(snap?.writeId ? { writeId: snap.writeId } : {}),
      ...(snap?.fieldSlot ? { fieldSlot: snap.fieldSlot } : {}),
      ...(snap?.label ? { label: snap.label } : {}),
      ...(snap?.sensitive ? { sensitive: true } : {}),
      ...(snap ? { nonEmpty: !snap.isEmpty } : {}),
    });

    if (isSubmitKey && editable) {
      const tracked = trackedDescriptors(editable, snap);

      if (snap || tracked.length > 0) {
        emit(submitIntent("enter", wall, snap ?? fieldMeta(editable)));
        scheduleTrackedRecheck(tracked, true);
      }
    }
  };

  const onInputOrChange = (event: Event) => {
    if (inOwnOverlay(event)) return;

    if (!event.isTrusted) {
      // WHY: only a script can fill a file chooser with an untrusted event, so whatever the page rewrites in response is not the user's.
      if (isFileChooser(event.target)) beginScriptCause("upload");
      return;
    }

    const editable = editableElementOf(event.target);

    if (!editable || isToggle(editable) || cause === "script" || cause === "upload") return;
    const fromChange = event.type === "change" ? true : undefined;
    // WHY: a change reports text typed before this activation blurred the field, so the activation did not produce it.
    const at = !fromChange && typeof cause === "object" ? cause : null;

    // WHY: untracked editors discard snapshot fields anyway; gating before fieldSnapshot eliminates innerText layout, card scanning, and hashing on every user keystroke.
    if (!isTrackedField(editable)) {
      emit({ kind: "input", wallTime: wallTimeOf(event), ...(fromChange ? { fromChange } : {}), ...at });
      return;
    }

    const snap = fieldSnapshot(editable);
    emit({
      kind: "input",
      wallTime: wallTimeOf(event),
      ...(fromChange ? { fromChange } : {}),
      ...at,
      writeId: snap.writeId,
      fieldSlot: snap.fieldSlot,
      label: snap.label,
      sensitive: snap.sensitive,
      digest: snap.digest,
      isEmpty: snap.isEmpty,
    });
  };

  const onSubmit = (event: SubmitEvent) => {
    // WHY: a page may finish the user's own submission with a later script click, so only the engine, which knows who last touched the page, can say whose it is.
    if (!event.isTrusted || inOwnOverlay(event) || cause === "upload") return;
    const wall = wallTimeOf(event);
    const tracked = trackedDescriptors();
    const nonEmpty = tracked.find(item => !item.isEmpty) ?? tracked[0];

    emit({ ...submitIntent("form", wall, nonEmpty), ...(typeof cause === "object" ? cause : null) });
    scheduleTrackedRecheck(tracked, true);
  };

  const onCompositionStart = (event: CompositionEvent) => {
    if (!event.isTrusted || inOwnOverlay(event)) return;
    beginCause("key");
    emit({ kind: "compose", active: true, wallTime: wallTimeOf(event) });
  };

  const onCompositionEnd = (event: CompositionEvent) => {
    if (!event.isTrusted || inOwnOverlay(event)) return;
    emit({ kind: "compose", active: false, wallTime: wallTimeOf(event) });
  };

  const onPopState = () => {
    emit({ kind: "spa_nav", wallTime: Date.now(), navType: "traverse", url: location.href.slice(0, 2048) });
  };

  const opts = { capture: true, signal: controller.signal };

  document.addEventListener("pointerdown", onPointerDown, opts);
  document.addEventListener("pointerup", onPointerUp, opts);
  document.addEventListener("keyup", onKeyUp, opts);
  document.addEventListener("click", onClick, opts);
  document.addEventListener("keydown", onKeyDown, opts);
  document.addEventListener("input", onInputOrChange, opts);
  document.addEventListener("change", onInputOrChange, opts);
  document.addEventListener("compositionstart", onCompositionStart, opts);
  document.addEventListener("compositionend", onCompositionEnd, opts);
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
