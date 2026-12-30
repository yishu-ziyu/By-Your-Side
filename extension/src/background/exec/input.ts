import { parseTarget } from "../../shared/target.js";
import { AIM_JS, STILL_AIMED_JS, type AimedRect } from "../../shared/aim.js";
import { recordCircled } from "../located-names.js";
import { activeTargetTabs } from "../target-window.js";
import { OVERLAY_ATTR } from "../../shared/overlay.js";
import {assertObservedDocument, assertSameDocument} from "../observation-document.js";
import { chooseOptions, type OptionSpec } from "../../shared/choose-options.js";
import { WRITE_VALUE_JS, type Written } from "../../shared/write-value.js";
import { rangeIssueOf, type InputRangeReadout } from "../../../../shared/page-readout.js";
import { SECRET_VALUE_FORMAT, SENSITIVE_FIELD_NAME } from "../../../../shared/trace-sanitize.js";
import { FIELD_READBACK_MAX, LEAD_SESSION_ID, type FieldReadback, type FillSource, type PageInteractionMessage, type ToolContract } from "../../../../shared/protocol.js";
import { textSha256 } from "../../../../shared/copied-field.js";
import { copyUnitCount, parseCopyTextRange, selectCopyText, type CopyTextRange } from "../../../../shared/copy-range.js";
import { copyTargetIdentity, readFillSource } from "./read-element.js";
import { readFieldInPage, type PageField } from "../../shared/field-read-in-page.js";
import { snapshotSendScopeInPage } from "./send-context.js";
import { documentPoint, pointsOnTab } from "../../shared/cursor-trail.js";
import { recordTrailPoint, trailForReplay } from "./trail.js";
import { childFrameSession, holdAttach, releaseAttachHold, sendChildCommand, sendCommand } from "../debugger.js";
import { bringForwardForUser, putBackUserTab } from "../foreground.js";
import { readCurrentDocument } from "./page-readiness.js";
import { assertTransferable } from "../../../../shared/page-transfer.js";
import { getWorkingTabId, resolveReadableTab, resolveWorkingTab } from "../state.js";
import { resolveKey } from "../../shared/keymap.js";
import { addAxRefs, axBackendNodeFor, isAxNode } from "../axstate.js";
import type { AxNodeLite } from "../axtree.js";
import { redactCredentialText, wrapPageContent } from "../../../../shared/untrusted.js";
import { observedNodeRange, OBSERVED_NODE_RECT_JS } from "../observed-node-rect.js";
import { refindDetachedRef } from "../ref-refind.js";
import { cursorContext } from "../cursor-context.js";
import { withIsolatedReadContext } from "../isolated-read-context.js";
import { oneLine } from "../util.js";
import { isPayLabel, isSendLabel, resolveImplicitMarkActions, sendLabelKind } from "../../shared/mark-actions.js";
import { confirmPageTransfer, confirmCommit, rememberDeleteDialog, takeDeleteAgreement, confirmSend, confirmSendIfNeeded, readRecipientInPage, recheckConfirmedSend, type SendDetails, type SendGuard } from "../send-confirm.js";
import { stopBeforePay } from "../pay-stop.js";
import { getMarkMotion } from "../mark-motion.js";
import { parseExecutionKey } from "../tab-bindings.js";
import { beginEffect, beginWatch, collectEffect, endWatch, pageChangesAfter, watchChangesAfter } from "./effect.js";
import { waitForQuietDom } from "./page-readiness.js";
import { buttonPlaceInPage, commitOf, type ButtonPlace, type CommitKind } from "../../shared/commit-label.js";
import { commitContextInPage } from "./commit-context.js";
import { enterSendButtonInPage, enterSendRectInPage } from "./enter-send-in-page.js";
import { keyEffectInPage, payNamesNearInPage, unmarkedControlInPage, type KeyEffect } from "./key-effect-in-page.js";
import { dispatchMouse, outsideZoomedView, readPointerView, type PointerView } from "./pointer-view.js";
import { grade, replaceInField, submitProbeInPage, typeIntoField, written, TypingInterrupted, type PageRun } from "./fill-typing.js";
import { watchDialog, type OpenedDialog } from "../page-events.js";
import { switchTab } from "./tabs.js";
import { beforeWrite, FieldDiffersError } from "../fill-undo.js";
import { hiddenFieldHint } from "./hidden-field-hint.js";
import { UNSAVED_FIELDS_ALERT, type EffectReport, type PageAppeared } from "../../../../shared/effect.js";
import {
  CdpObjectArg,
  callDom,
  callDomOp,
  ensureCursor,
  ensureDomOps,
  mutateOnBackendNode,
  notExecuted,
  readDom,
  readGuardOf,
  readOnBackendNode,
  readOnly,
  writeGuardOf,
  type DispatchGuard,
  type GuardPair,
} from "./page-call.js";
import {
  assertWriteAllowedByActivity,
  recordAssistantFieldWrite,
  withEffectLease,
  withKeyboardLease,
  withPointerLease,
} from "../live-tab-activity.js";
import {
  pointInElementRect,
  pressedButtonsMask,
  type ElementPosition,
  type MouseButton,
} from "../../../../shared/pointer-input.js";

class FillRefused extends Error {
  readonly executionFact = "not_executed" as const;
  readonly confirmedNotExecuted = true as const;
}

async function trackWrite(...args: Parameters<typeof beforeWrite>): ReturnType<typeof beforeWrite> {
  try {
    return await beforeWrite(...args);
  } catch (error) {
    if (error instanceof FieldDiffersError) throw Object.assign(new FillRefused(error.message), { prePressRefused: true as const });
    throw error;
  }
}

function isDebuggerUnavailable(error: unknown): boolean {
  return !(error instanceof FillRefused) && /占用|DevTools|debugger|detach/i.test(oneLine(error)); // WHY: hardcode-ok 只认浏览器调试器自己的报错；拒写里引用了页面现值，不能当成它再改走另一条写法。
}

interface DomRect {
  fragmentKey?: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

function isTabId(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function readDomTargetRect(target: string): { ok: true; rect: DomRect } | { ok: false; error: string } {
  const dom = window.__sideagent?.dom;

  if (!dom) return { ok: false, error: "domops 未注入" };

  try {
    return { ok: true, rect: dom.rectOf(target) };
  } catch (error: any) {
    return { ok: false, error: error?.message ?? String(error) };
  }
}

function parseRef(target: string): number | null {
  if (!target.startsWith("@")) return null;
  const n = Number(target.slice(1));

  return Number.isInteger(n) && n > 0 ? n : null;
}

async function rectOfBackendNode(tabId: number, backendNodeId: number, contentOnly = false, beforeDispatch?: DispatchGuard | GuardPair, nativeTimeHost = false): Promise<DomRect> {
  const rect = await readOnBackendNode<DomRect | undefined>(
    tabId,
    backendNodeId,
    nativeTimeHost ? `function(contentOnly) {
      const host = this.getRootNode?.()?.host;
      const target = host?.tagName === "INPUT" && host.type === "time" ? host : this;
      return (${OBSERVED_NODE_RECT_JS}).call(target, contentOnly);
    }` : OBSERVED_NODE_RECT_JS,
    [contentOnly], undefined, undefined, beforeDispatch,
  );

  if (!rect) throw Object.assign(notExecuted(new Error("无法获取元素位置")), { staleNode: true as const });

  return rect;
}

function filledResult(range: InputRangeReadout | null | undefined, readback?: FieldReadback, select?: boolean): ToolContract["fill"]["data"] {
  const rangeIssue = rangeIssueOf(range);

  if (readback && select && readback.match === "unreadable" && !readback.sensitive) readback = { ...readback, select: true };

  return { filled: true, ...(rangeIssue ? { rangeIssue } : {}), ...(readback ? { readback } : {}) };
}

function findSendFieldInPage(px: number, py: number): Element | null {
  let el = document.elementFromPoint(px, py);

  while (el?.shadowRoot) {
    const inner = el.shadowRoot.elementFromPoint(px, py);

    if (!inner || inner === el) break;
    el = inner;
  }

  if (!el) return null;
  const owner = el.closest('button,[role="button"],input[type="submit"],input[type="button"],a') ?? el;
  const visible = (node: Element) => node.getClientRects().length > 0;
  const pick = (scope: Element): Element | null | undefined => {
    const multi: Element[] = [];
    const single: Element[] = [];

    for (const node of scope.querySelectorAll("textarea,input,[contenteditable]")) {
      if (!visible(node)) continue;

      if (node instanceof HTMLTextAreaElement) multi.push(node);
      else if (node instanceof HTMLInputElement) { if (/^(text|search|email|url|tel)?$/.test(node.getAttribute("type")?.toLowerCase() ?? "")) single.push(node); }
      else if (node instanceof HTMLElement && node.isContentEditable && !node.parentElement?.isContentEditable) multi.push(node);
    }

    if (multi.length + single.length === 0) return undefined;

    return multi.length === 1 ? multi[0]! : multi.length === 0 && single.length === 1 ? single[0]! : null;
  };
  const form = ("form" in owner && owner.form instanceof HTMLFormElement ? owner.form : null) ?? owner.closest("form");

  if (form) return pick(form) ?? null;

  for (let node = owner.parentElement; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
    const found = pick(node);

    if (found !== undefined) return found;

    // WHY: what is written behind a dialog is not what the dialog sends.
    if (node.matches("dialog,[role=dialog],[role=form]")) return null;
  }

  return null;
}

const SEND_CONTENT_MAX = 120;

async function readSendDetails(tabId: number, x: number, y: number): Promise<SendDetails> {
  const [draft, target] = await Promise.all([readSendContent(tabId, x, y), sendTargetIdentity(tabId, x, y)]);
  try {
    const expression = `(() => { const el = document.elementFromPoint(${x}, ${y}); const b = el?.closest("button,[role=button],input,a") ?? el; let r = b?.getBoundingClientRect(); if (b && r && (r.bottom < 0 || r.top > innerHeight)) { b.scrollIntoView({ block: "center" }); r = b.getBoundingClientRect(); } return { recipient: (${readRecipientInPage.toString()})(${x}, ${y}, 65536), rect: r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null }; })()`;
    const v = (await withIsolatedReadContext(tabId, contextId => sendCommand<{ result?: { value?: { recipient: string | null; rect: SendDetails["rect"] | null } } }>(tabId, "Runtime.evaluate", { expression, contextId, returnByValue: true }))).result?.value;
    if (!v || target === null || (v.recipient?.length ?? 0) > 65536) return { ...draft, binding: "unavailable", route: "click" };
    const binding = draft.binding === "unavailable" ? "unavailable" : await textSha256(`${target}\0${draft.binding}\0${v.recipient ?? ""}`);
    return { ...draft, binding, ...(v.recipient ? { recipient: v.recipient.length > 40 ? `${v.recipient.slice(0, 40)}…` : v.recipient } : {}), ...(v.rect ? { rect: v.rect } : {}), route: "click" };
  } catch { return { ...draft, binding: "unavailable", route: "click" }; }
}

const ANY_PLACE: ButtonPlace = { submits: true, search: false, dialog: false, link: false };

async function commitAt(tabId: number, x: number, y: number, buttons: readonly string[], frame?: boolean): Promise<{ kind: CommitKind; label: string; dialog: boolean } | null> {
  if (!commitOf(buttons, ANY_PLACE)) return null;
  if (frame) { const hit = commitOf(buttons); return hit && { ...hit, dialog: false }; }
  const expression = `(() => { let el = document.elementFromPoint(${x}, ${y}); while (el?.shadowRoot) { const inner = el.shadowRoot.elementFromPoint(${x}, ${y}); if (!inner || inner === el) break; el = inner; } return el ? (${buttonPlaceInPage.toString()})(el) : null; })()`;
  const place = await withIsolatedReadContext(tabId, contextId => sendCommand<{ result?: { value?: ButtonPlace | null } }>(tabId, "Runtime.evaluate", { expression, contextId, returnByValue: true })).then(read => read.result?.value ?? undefined, () => undefined);
  const hit = commitOf(buttons, place);

  return hit && { ...hit, dialog: place?.dialog === true };
}

export async function readCommitDetails(tabId: number, x: number, y: number, kind: CommitKind): Promise<SendDetails> {
  try {
    const expression = `(${commitContextInPage.toString()})(${x}, ${y}, ${JSON.stringify(kind)}, ${JSON.stringify(SENSITIVE_FIELD_NAME.source)}, ${readFieldInPage.toString()}, ${JSON.stringify(SECRET_VALUE_FORMAT.source)})`;
    const [read, target] = await Promise.all([
      withIsolatedReadContext(tabId, contextId => sendCommand<{ result?: { value?: ReturnType<typeof commitContextInPage> } }>(tabId, "Runtime.evaluate", { expression, contextId, returnByValue: true })),
      sendTargetIdentity(tabId, x, y),
    ]);
    const found = read.result?.value;
    if (!found || target === null) return { binding: "unavailable", route: "click", kind };

    return { binding: await textSha256(`${target}\0${found.values}\0${found.content}`), rect: found.rect, route: "click", kind, ...(found.content ? { content: found.content } : {}), ...(found.fields ? { fields: found.fields } : {}) };
  } catch { return { binding: "unavailable", route: "click", kind }; }
}

async function deleteDialogSnapshot(tabId: number) {
  return chrome.scripting.executeScript({target: {tabId}, world: "ISOLATED", func: () => {
    const visible = (node: Element) => node.getClientRects().length && Element.prototype.checkVisibility.call(node);
    const dialogs = [...document.querySelectorAll('dialog,[role="dialog"],[role="alertdialog"]')].filter(visible);
    const buttons = dialogs.length === 1 ? [...dialogs[0]!.querySelectorAll<HTMLElement>('button,[role="button"],input[type="button"],input[type="submit"]')].filter(visible) : [];
    return { count: dialogs.length, controls: buttons.map(el => {
      const r = el.getBoundingClientRect();
      const label = el.getAttribute("aria-label") || el.innerText || (el instanceof HTMLInputElement ? el.value : "");
      return {x:r.left + r.width / 2, y:r.top + r.height / 2, label};
    }) };
  }}).then(results => results[0], () => undefined);
}

async function bindNewDeleteDialog(tabId: number, guard: SendGuard, documentId: string) {
  const frame = await deleteDialogSnapshot(tabId);
  if (frame?.documentId !== documentId || !frame.result) return;
  const buttons = frame.result.controls.filter(button => commitOf([button.label], ANY_PLACE)?.kind === "delete");
  if (buttons.length !== 1) return;
  const {x,y,label} = buttons[0]!;
  if (!(await commitAt(tabId,x,y,[label]))?.dialog) return;
  const { binding } = await readCommitDetails(tabId,x,y,"delete");
  if (binding) await rememberDeleteDialog(tabId, guard, binding);
}

async function sendTargetIdentity(tabId: number, x: number, y: number): Promise<number | null> {
  try {
    const expression = `(() => { let el = document.elementFromPoint(${x}, ${y}); while (el?.shadowRoot) { const inner = el.shadowRoot.elementFromPoint(${x}, ${y}); if (!inner || inner === el) break; el = inner; } return el?.closest('button,[role="button"],input[type="submit"],input[type="button"],a') ?? el; })()`;
    return await withIsolatedReadContext(tabId, async contextId => {
      let objectId: string | undefined;
      try {
        const result = await sendCommand<{ result?: { objectId?: string } }>(tabId, "Runtime.evaluate", { expression, contextId });
        objectId = result.result?.objectId;
        if (!objectId) return null;
        const node = await sendCommand<{ node?: { backendNodeId?: number } }>(tabId, "DOM.describeNode", { objectId });
        return node.node?.backendNodeId ?? null;
      } finally {
        if (objectId) await sendCommand(tabId, "Runtime.releaseObject", { objectId }).catch(() => {});
      }
    });
  } catch { return null; }
}

async function readSendContent(tabId: number, x: number, y: number): Promise<Pick<SendDetails, "content" | "binding">> {
  try {
    const expression = `(() => {
      const primary = (${findSendFieldInPage.toString()})(${x}, ${y});
      const read = ${readFieldInPage.toString()};
      let target = document.elementFromPoint(${x}, ${y});
      while (target?.shadowRoot) { const inner = target.shadowRoot.elementFromPoint(${x}, ${y}); if (!inner || inner === target) break; target = inner; }
      return { primary: primary ? read.call(primary, null, 1000000, ${JSON.stringify(SENSITIVE_FIELD_NAME.source)}) : null, scope: (${snapshotSendScopeInPage.toString()})(target, read, ${JSON.stringify(SENSITIVE_FIELD_NAME.source)}) };
    })()`;
    const result = await withIsolatedReadContext(tabId, contextId => sendCommand<{ result?: { value?: { primary?: PageField | null; scope?: string | null } | null } }>(tabId, "Runtime.evaluate", { expression, contextId, returnByValue: true }));
    if (!result.result || !("value" in result.result)) return { binding: "unavailable" };
    const snapshot = result.result.value;
    if (!snapshot || typeof snapshot.scope !== "string") return { binding: "unavailable" };
    const binding = await textSha256(snapshot.scope);
    const field = snapshot.primary;
    if (!field) return { binding };
    if (field.sensitive || field.value === undefined || field.truncated) return { binding: "unavailable" };
    const text = field.value.replace(/\s+/g, " ").trim();

    if (!text) return { binding };

    return { binding, content: text.length > SEND_CONTENT_MAX ? `${text.slice(0, SEND_CONTENT_MAX)}…` : text };
  } catch { return { binding: "unavailable" }; }
}

function classifyReadback(field: PageField | null, requested: string, mode: "replace" | "insert"): FieldReadback {
  if (!field) return { name: "", match: "unreadable" };

  if (field.sensitive || field.value === undefined) return { name: field.name, match: "unreadable", sensitive: true, ...(field.slot ? { slot: field.slot } : {}) };
  const observed = field.value;
  const wanted = field.truncated ? requested.slice(0, observed.length) : requested;
  const norm = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();
  let match: FieldReadback["match"];

  if (observed === "" && requested !== "") match = "not_held";
  else if (mode === "insert") match = observed.includes(requested) ? "same" : norm(observed).includes(norm(requested)) ? "reformatted" : "different";
  else if (observed === wanted) match = "same";
  else if (field.select && norm(wanted) !== "" && (norm(wanted) === norm(observed) || norm(wanted) === norm(field.optionValue ?? ""))) match = "same";
  else if (norm(observed) === norm(wanted) || (field.select && wanted.trim() !== "" && (observed.includes(wanted.trim()) || wanted.includes(observed)))) match = "reformatted";
  else match = "different";

  return { name: field.name, match, requested: requested.slice(0, FIELD_READBACK_MAX), observed, ...(field.truncated ? { truncated: true as const } : {}), ...(field.select ? { select: true as const } : {}), ...(field.slot ? { slot: field.slot } : {}) };
}

async function readPageField(
  tabId: number,
  where: { backendNodeId: number } | { target: string | null },
  max = FIELD_READBACK_MAX,
  options?: { withSlot?: boolean; writeId?: string; guard?: DispatchGuard | GuardPair },
): Promise<PageField | null> {
  const withSlot = options?.withSlot === true;
  const writeId = options?.writeId ?? null;
  const readGuard = readGuardOf(options?.guard);

  try {
    return "backendNodeId" in where
      ? await readOnBackendNode<PageField | null>(
          tabId,
          where.backendNodeId,
          `function(max, sensitiveName, slotFlag, writeId) { return (${readFieldInPage.toString()}).call(this, null, max, sensitiveName, slotFlag, writeId ?? undefined); }`,
          [max, SENSITIVE_FIELD_NAME.source, withSlot, writeId],
          undefined,
          undefined,
          readGuard,
        )
      : await readDom(
          tabId,
          readFieldInPage,
          [where.target, max, SENSITIVE_FIELD_NAME.source, withSlot, writeId ?? undefined],
          undefined,
          readGuard,
        );
  } catch {
    return null;
  }
}

async function assertFieldCasAllowed(
  sessionId: string,
  tabId: number,
  url: string | undefined,
  where: { backendNodeId: number } | { target: string | null },
  guard?: DispatchGuard | GuardPair,
): Promise<void> {
  const field = await readPageField(tabId, where, FIELD_READBACK_MAX, { withSlot: true, guard });
  const live = field
    ? {
        value: field.value,
        isEmpty: field.sensitive ? undefined : (field.value ?? "").trim().length === 0,
        sensitive: field.sensitive === true,
      }
    : undefined;

  await assertWriteAllowedByActivity(sessionId, tabId, url, field?.slot, live);
}

async function finalizeFieldWrite(
  sessionId: string,
  tabId: number,
  url: string | undefined,
  where: { backendNodeId: number } | { target: string | null },
  requested: string,
  mode: "replace" | "insert",
  max = FIELD_READBACK_MAX,
): Promise<FieldReadback> {
  const writeId = crypto.randomUUID();
  const field = await readPageField(tabId, where, max, { withSlot: true, writeId });

  if (field?.slot) {
    const raw = field.sensitive ? requested : (field.value ?? requested);

    recordAssistantFieldWrite({
      sessionKey: sessionId,
      tabId,
      url: url ?? "",
      writeId,
      fieldSlot: field.slot,
      label: field.name,
      sensitive: field.sensitive === true,
      value: raw,
      isEmpty: raw.trim().length === 0,
    });
  }

  return classifyReadback(field, requested, mode);
}

async function fillBackendNode(tabId: number, backendNodeId: number, value: string, expectedDocumentId?:string, beforeDispatch?: DispatchGuard | GuardPair): Promise<{ range?: InputRangeReadout | null; select?: true }> {
  const outcome = await mutateOnBackendNode<Written>(
    tabId,
    backendNodeId,
    WRITE_VALUE_JS,
    [value],
    undefined,
    expectedDocumentId, beforeDispatch,
  );

  if (outcome && "refused" in outcome) throw new FillRefused(outcome.refused);

  return { range: outcome?.range, ...(outcome && "select" in outcome && outcome.select ? { select: true as const } : {}) };
}

function cursorId(sessionId: string): string {
  return parseExecutionKey(sessionId).sessionId;
}

async function cursorMove(tabId: number, x: number, y: number, id: string): Promise<void> {
  try {
    await ensureCursor(tabId);

    const ms = await callDom(
      tabId,
      (px: number, py: number, cid: string) => window.__sideagent?.cursor?.for(cid)?.move(px, py) ?? 0,
      [x, y, id],
    );

    if (ms > 0) await new Promise((r) => setTimeout(r, ms));
    await callDom(tabId, (x: number, y: number, cid: string) => {
      window.__sideagent?.cursor?.for(cid)?.arrive?.(x, y);
    }, [x, y, id]);
  } catch {
  }
}

async function beginCursorAction(
  tabId: number, cid: string, kind: "click" | "fill" | "hover", target?: string, label?: string,
): Promise<string> {
  const actionId = crypto.randomUUID();

  try {
    await ensureCursor(tabId);
    const ref = target ? parseRef(target) : null;
    const backendNodeId = axBackendNodeFor(tabId, ref);

    if (backendNodeId !== undefined) {
      const contextId = await cursorContext(tabId);
      await mutateOnBackendNode(tabId, backendNodeId, `function(cid, id, kind, label) {
        const r = this.getBoundingClientRect();
        window.__sideagent?.cursor?.for(cid)?.beginAction(id, kind,
          { x:r.x, y:r.y, width:r.width, height:r.height }, this, label);
      }`, [cid, actionId, kind, label ?? ""], contextId);
    } else {
      if (target) await ensureDomOps(tabId);
      await callDom(tabId, (cid: string, id: string, kind: "click" | "fill" | "hover", target: string | null, label: string) => {
        const anchor = target ? window.__sideagent?.dom?.resolve(target) ?? undefined : undefined;
        const r = anchor?.getBoundingClientRect();
        window.__sideagent?.cursor?.for(cid)?.beginAction(id, kind,
          r ? { x:r.x, y:r.y, width:r.width, height:r.height } : undefined, anchor, label);
      }, [cid, actionId, kind, target ?? null, label ?? ""]);
    }
  } catch {
  }

  return actionId;
}

type GazeRead =
  | { kind: "element"; target: string }
  | { kind: "elements"; selector: string }
  | { kind: "rest" }
  | { kind: "off" };

export async function cursorGaze(tabId: number, cid: string, read: GazeRead): Promise<void> {
  try {
    if (read.kind === "rest" || read.kind === "off") {
      await callDom(tabId, (c: string, mode: "rest" | "off") => {
        window.__sideagent?.cursor?.for(c)?.gaze?.({ mode });
      }, [cid, read.kind]);

      return;
    }

    await ensureCursor(tabId);

    if (read.kind === "element") {
      const backendNodeId = axBackendNodeFor(tabId, parseRef(read.target));

      if (backendNodeId !== undefined) {
        const contextId = await cursorContext(tabId);
        await mutateOnBackendNode(tabId, backendNodeId, `function(cid) {
          const cursor = window.__sideagent?.cursor?.for(cid);
          if (this === document.body || this === document.documentElement) return;
          const r = this.getBoundingClientRect();
          cursor?.gaze?.({ mode: "at", rects: [{ x:r.x, y:r.y, width:r.width, height:r.height }] });
        }`, [cid], contextId);

        return;
      }

      if (read.target.trim().startsWith("@")) return;
      await ensureDomOps(tabId);
      await callDom(tabId, (c: string, t: string) => {
        const cursor = window.__sideagent?.cursor?.for(c);
        const el = window.__sideagent?.dom?.resolve(t);

        if (!el || el === document.body || el === document.documentElement) return;
        const r = el.getBoundingClientRect();
        cursor?.gaze?.({ mode: "at", rects: [{ x: r.x, y: r.y, width: r.width, height: r.height }] });
      }, [cid, read.target]);

      return;
    }

    await callDom(tabId, (c: string, raw: string) => {
      const selector = raw.startsWith("loc=css:") ? raw.slice("loc=css:".length) : raw;
      let nodes: Element[] = [];

      try {
        nodes = Array.from(document.querySelectorAll(selector)).slice(0, 40);
      } catch {
        return;
      }
      const rects = nodes.map((n) => n.getBoundingClientRect()).map((r) => ({ x: r.x, y: r.y, width: r.width, height: r.height }));
      window.__sideagent?.cursor?.for(c)?.gaze?.({ mode: "at", rects });
    }, [cid, read.selector]);
  } catch {
  }
}

async function endCursorAction(
  tabId: number, cid: string, actionId: string, outcome: "done" | "failed" | "unknown", point?: [number, number],
): Promise<void> {
  try {
    await callDom(tabId, (cid: string, id: string, outcome: "done" | "failed" | "unknown", point: [number, number] | null) => {
      window.__sideagent?.cursor?.for(cid)?.endAction(id, outcome, point ?? undefined);
    }, [cid, actionId, outcome, point ?? null]);
  } catch {  }
}

async function recordCursorTrail(
  tabId: number,
  sessionId: string,
  vx: number,
  vy: number,
  click: boolean,
): Promise<void> {
  try {
    const scroll = await callDom(tabId, () => ({ x: window.scrollX, y: window.scrollY }), []);
    const doc = documentPoint(vx, vy, scroll.x, scroll.y);
    recordTrailPoint(sessionId, { tabId, x: doc.x, y: doc.y, click });
  } catch {
    recordTrailPoint(sessionId, { tabId, x: Math.round(vx), y: Math.round(vy), click });
  }
}

export async function playLastTrail(
  sessionId: string = LEAD_SESSION_ID,
): Promise<{ steps: number; reason?: string }> {
  const trail = trailForReplay();

  if (!trail) return { steps: 0, reason: "empty" };

  if (trail.sessionId !== sessionId) return { steps: 0, reason: "empty" };
  const pts = pointsOnTab(trail, trail.tabId);

  if (pts.length === 0) return { steps: 0, reason: "empty" };

  try {
    await chrome.tabs.get(trail.tabId);
  } catch {
    return { steps: 0, reason: "tab-gone" };
  }

  await bringForwardForUser(trail.tabId, { trailReplay: sessionId });

  await ensureCursor(trail.tabId);
  const cid = cursorId(trail.sessionId);
  await callDom(
    trail.tabId,
    (list: Array<{ x: number; y: number; click: boolean }>, id: string) => {
      window.__sideagent?.cursor?.for(id)?.replay?.(list);
    },
    [pts.map((p) => ({ x: p.x, y: p.y, click: p.click })), cid],
  );

  return { steps: pts.length };
}

export async function stopTrailReplay(sessionId?: string): Promise<void> {
  const trail = trailForReplay();

  if (!trail) return;

  if (sessionId != null && trail.sessionId !== sessionId) return;

  try {
    await callDom(
      trail.tabId,
      (id: string) => {
        window.__sideagent?.cursor?.for(id)?.stopReplay?.();
      },
      [cursorId(trail.sessionId)],
    );
  } catch {
  }
}

async function releaseHold(sessionId: string): Promise<void> {
  const tabId = await resolveOverlayTabId(sessionId);

  if (tabId == null) return;

  try {
    await ensureCursor(tabId);
    await callDom(
      tabId,
      (id: string) => {
        window.__sideagent?.cursor?.for(id)?.releaseHold?.();
      },
      [cursorId(sessionId)],
    );
  } catch {
  }
}

type ClickParams = {
  awaitPage?: boolean;
  tabId?: number;
  target?: string;
  point?: [number, number];
  position?: ElementPosition;
  button?: MouseButton;
  clickCount?: number;
  force?: boolean;
  label?: string;
};

type OpenedTab = { tabId: number; url?: string };

type KeyEventParams = {
  type: string;
  key: string;
  code: string;
  windowsVirtualKeyCode: number;
  modifiers: number;
  commands?: string[];
  text?: string;
};

type ClickResult = { clicked: true; effect?: EffectReport; appeared?: PageAppeared; newTab?: OpenedTab; untakenTab?: OpenedTab; dialog?: OpenedDialog; presses?: number; sendConfirmed?: true; timing?: Record<string, number> };

function phaseClock() {
  const phases: Record<string, number> = {};
  let last = Date.now();

  return {
    phases,
    mark(phase: string): void {
      const now = Date.now();

      phases[phase] = (phases[phase] ?? 0) + now - last;
      last = now;
    },
  };
}

async function resolveOverlayTabId(sessionId: string): Promise<number | null> {
  const claimed = await getWorkingTabId(sessionId);

  if (claimed != null) return claimed;

  try {
    const [active] = await activeTargetTabs();

    return active?.id ?? null;
  } catch {
    return null;
  }
}

type PageTarget = { target: string; label: string; tabId: number; url: string };

const MAX_ACTION_TARGETS = 64;
const actionTargets = new Map<string, PageTarget>();

export function recordActionTarget(callId: string | undefined, target: PageTarget): void {
  if (!callId) return;

  actionTargets.delete(callId);
  actionTargets.set(callId, target);

  while (actionTargets.size > MAX_ACTION_TARGETS) {
    const oldest = actionTargets.keys().next().value;
    if (oldest === undefined) break;
    actionTargets.delete(oldest);
  }
}

export function takeActionTarget(callId?: string): PageTarget | null {
  if (!callId) return null;

  const next = actionTargets.get(callId) ?? null;
  if (next) actionTargets.delete(callId);
  return next;
}

export function rememberActionTarget(tabId: number, target: string | undefined, label: string, callId: string | undefined, url: string | undefined): void {
  recordActionTarget(callId, {target: target ?? "", label, tabId, url: url ?? ""});
}

async function onCursor(sessionId: string, act: (id: string) => unknown): Promise<void> {
  const tabId = await resolveOverlayTabId(sessionId);

  if (tabId == null) return;

  try {
    await ensureCursor(tabId);
    await callDom(tabId, act, [cursorId(sessionId)]);
  } catch {
  }
}

const hideCursors = (sessionId: string = LEAD_SESSION_ID) => onCursor(sessionId, (id) => {
  window.__sideagent?.cursor?.for(id)?.hide();
  window.__sideagent?.cursor?.hide();
});

const leaveCursorsTowardPanel = (sessionId: string = LEAD_SESSION_ID) => onCursor(sessionId, (id) =>
  window.__sideagent?.cursor?.for(id)?.leaveTowardPanel?.() ?? window.__sideagent?.cursor?.leaveTowardPanel?.());

const returnCursorsFromPanel = (sessionId: string = LEAD_SESSION_ID) => onCursor(sessionId, (id) =>
  window.__sideagent?.cursor?.for(id)?.returnFromPanel?.() ?? window.__sideagent?.cursor?.returnFromPanel?.());

export async function inspectStepTarget(tabId: number, target: string, caption: string, expectedUrl?: string, current = () => true): Promise<boolean> {
  let url = "";

  try { url = (await chrome.tabs.get(tabId)).url ?? ""; } catch { return false; }

  if (!current()) return false;
  if (expectedUrl && url && stripHash(expectedUrl) !== stripHash(url)) {
    await clearStepInspect(tabId);

    return false;
  }

  try {
    await Promise.all([ensureCursor(tabId), ensureDomOps(tabId)]);
    if (!current()) return false;
    const found = await callDom(
      tabId,
      async (t: string, say: string): Promise<boolean> => {
        const dom = window.__sideagent?.dom;
        const cursor = window.__sideagent?.cursor;

        if (!dom || !cursor) return false;

        try {
          const el = dom.resolve(t);

          if (!el || el === document.body || el === document.documentElement) return false;
          const turns = window as unknown as { __sideagentInspectTurn?: number };
          const turn = turns.__sideagentInspectTurn = (turns.__sideagentInspectTurn ?? 0) + 1;
          let now = el.getBoundingClientRect();
          const meets = (r: { top: number; bottom: number; left: number; right: number }) => now.bottom > r.top && now.top < r.bottom && now.right > r.left && now.left < r.right;
          const inView = () => {
            for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
              if (getComputedStyle(p).overflow !== "visible" && !meets(p.getBoundingClientRect())) return false;
            }

            return meets({ top: 0, left: 0, bottom: innerHeight, right: innerWidth });
          };

          if (!inView()) {
            const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
            el.scrollIntoView({ block: "center", inline: "nearest", behavior: reduced ? "auto" : "smooth" });

            // WHY: the page and a panel inside it scroll separately, so being still is the only sign that both have arrived.
            for (let still = 0, i = 0; still < 3 && i < 30; i++) {
              await new Promise((done) => setTimeout(done, 50));
              const next = el.getBoundingClientRect();
              still = next.x === now.x && next.y === now.y ? still + 1 : 0;
              now = next;
            }
          }

          // WHY: while the page scrolled, the pointer may have moved on to another step or away.
          if (turns.__sideagentInspectTurn !== turn) return true;

          if (!now.width && !now.height || !inView()) return false;
          cursor.inspect?.({ x: now.x, y: now.y, width: now.width, height: now.height }, say);

          return true;
        } catch {
          return false;
        }
      },
      [target, caption],
    );

    if (!found && current()) await clearStepInspect(tabId);

    return found === true;
  } catch {
    if (current()) await clearStepInspect(tabId).catch(() => {});

    return false;
  }
}

export async function clearStepInspect(tabId: number): Promise<void> {
  try {
    await callDom(tabId, () => {
      const turns = window as unknown as { __sideagentInspectTurn?: number };
      turns.__sideagentInspectTurn = (turns.__sideagentInspectTurn ?? 0) + 1;

      return window.__sideagent?.cursor?.clearInspect?.() ?? Promise.resolve();
    }, []);
  } catch {  }
}

function stripHash(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = "";

    return parsed.href;
  } catch {
    return url;
  }
}

type ControlBannerView = {
  status?: string;
  sub?: string;
  ask?: string;
  action?: string;
  actionEnabled?: boolean;
  members?: Array<{ id: string; initial: string; color: string }>;
};

const controlBannerOwners = new Map<number, Map<string, ControlBannerView | null>>();

const controlBannerRevision = new Map<string, number>();

const controlBannerPaints = new Map<number, Promise<void>>();

const paintedControlBannerOwner = new Map<number, string>();

export function getControlBannerOwner(tabId: number): string | undefined {
  const owner = paintedControlBannerOwner.get(tabId);

  return owner && controlBannerOwners.get(tabId)?.has(owner) ? owner : undefined;
}

function beginBannerShow(owner: string): number {
  const revision = (controlBannerRevision.get(owner) ?? 0) + 1;
  controlBannerRevision.set(owner, revision);

  return revision;
}

function renderControlBanner(tabId: number): Promise<void> {
  const previous = controlBannerPaints.get(tabId) ?? Promise.resolve();

  const next = previous.then(async () => {
    try {
      await ensureCursor(tabId);
      const owners = controlBannerOwners.get(tabId);
      const show = !!owners?.size;
      const visible = owners ? [...owners.entries()].at(-1) : undefined;
      const view = visible?.[1] ?? null;
      await callDom(tabId, (on: boolean, banner: ControlBannerView | null) => {
        const cursor = window.__sideagent?.cursor;

        if (on) cursor?.showUserControl?.(banner ?? undefined);
        else cursor?.hideUserControl?.();
      }, [show, view]);

      if (visible) paintedControlBannerOwner.set(tabId, visible[0]);
      else paintedControlBannerOwner.delete(tabId);
    } catch {  }
  });

  controlBannerPaints.set(tabId, next);
  void next.finally(() => {
    if (controlBannerPaints.get(tabId) === next) controlBannerPaints.delete(tabId);
  });

  return next;
}

async function showControlBanners(ids: Set<number>, view: ControlBannerView | null | undefined, owner: string, revision: number): Promise<void> {
  if (controlBannerRevision.get(owner) !== revision) return;

  for (const id of ids) {
    const owners = controlBannerOwners.get(id) ?? new Map<string, ControlBannerView | null>();
    owners.delete(owner);
    owners.set(owner, view ?? null);
    controlBannerOwners.set(id, owners);
  }

  await Promise.all([...ids].map(renderControlBanner));
}

export async function showTeamControlBanners(tabIds: Iterable<number>, view: ControlBannerView | null | undefined, owner: string): Promise<void> {
  const revision = beginBannerShow(owner);
  const ids = new Set([...tabIds].filter(isTabId));

  try {
    const [active] = await activeTargetTabs();

    if (active?.id != null) ids.add(active.id);
  } catch {  }

  await showControlBanners(ids, view, owner, revision);
}

export async function repaintTeamControlBanner(tabId: number, view: ControlBannerView | null | undefined, owner: string): Promise<void> {
  const owners = controlBannerOwners.get(tabId) ?? new Map<string, ControlBannerView | null>();
  owners.set(owner, view ?? null);
  controlBannerOwners.set(tabId, owners);
  await renderControlBanner(tabId);
}

export async function hideCursorsForSessions(sessionIds: Iterable<string>): Promise<void> {
  await Promise.all([...sessionIds].map(id => hideCursors(id)));
}

export async function leaveCursorsForSessions(sessionIds: Iterable<string>): Promise<void> {
  await Promise.all([...sessionIds].map(id => leaveCursorsTowardPanel(id)));
}

export async function returnCursorsForSessions(sessionIds: Iterable<string>): Promise<void> {
  await Promise.all([...sessionIds].map(id => returnCursorsFromPanel(id)));
}

export async function hideControlBannersForOwner(owner: string, alsoHide: Iterable<number> = []): Promise<void> {
  beginBannerShow(owner);
  const ids = new Set<number>(alsoHide);

  for (const [id, owners] of controlBannerOwners) {
    if (!owners.delete(owner)) continue;
    ids.add(id);

    if (!owners.size) controlBannerOwners.delete(id);
  }

  await Promise.all([...ids].map(renderControlBanner));
}

export async function hideUserControlBanners(tabId?: number): Promise<void> {
  if (tabId == null) return hideControlBannersForOwner("default");
  controlBannerOwners.delete(tabId);
  await renderControlBanner(tabId);
}

export async function cancelMarkHold(sessionId: string = LEAD_SESSION_ID): Promise<void> {
  try {
    await clearMarks(sessionId);
  } catch {
  }

  await releaseHold(sessionId);
}

async function namesOfClickTarget(tabId: number, params: ClickParams, point: [number, number] | undefined): Promise<{ plate: string; buttons: string[]; frame?: boolean }> {
  const names = await pageNamesOfClickTarget(tabId, params, point);

  return { plate: names.plate || (params.label?.trim() ?? ""), buttons: names.buttons, frame: names.frame };
}

async function pageNamesOfClickTarget(
  tabId: number,
  params: ClickParams,
  point: [number, number] | undefined,
): Promise<{ plate: string; buttons: string[]; frame?: boolean }> {
  const target = params.target;
  const none = { plate: "", buttons: [] as string[] };

  const read = `function() {
    const el = this;
    const clean = s => String(s || "").trim().replace(/\\s+/g, " ").slice(0, 40);
    const text = n => clean((n.getAttribute && (n.getAttribute("aria-label") || n.getAttribute("title"))) || n.innerText || n.textContent);
    // 快照编号可能落在按钮里的文字节点上：按包住它的元素读名字。
    const base = el && el.nodeType === 3 ? el.parentElement : el;
    const owner = (base && base.closest && base.closest('button,[role="button"],input[type="submit"],input[type="button"],a')) || base;
    const buttons = owner && owner.getAttribute ? [owner.getAttribute("aria-label"), owner.getAttribute("title"), owner.innerText || owner.value || owner.textContent].map(clean).filter(Boolean) : [];
    // 表单里的提交按钮有自己的名字（「发送」「报名」）就写它；只有没名字时才写「提交表单」。
    if (el.form && (el.type === "submit" || el.type === "image")) return { plate: buttons[buttons.length - 1] || "提交表单", buttons };
    return { plate: text(el), buttons };
  }`;

  let fromTarget = none;

  try {
    if (target) {
      const backendNodeId = axBackendNodeFor(tabId, parseRef(target));

      if (backendNodeId !== undefined) fromTarget = (await mutateOnBackendNode<{ plate: string; buttons: string[] }>(tabId, backendNodeId, read)) ?? none;
      else {
        await ensureDomOps(tabId);
        fromTarget = await callDom(tabId, readNamesInPage, [target, 0, 0]);
      }
    }
  } catch {  }

  let atPoint: { plate: string; buttons: string[]; frame?: boolean; unverified?: boolean } = none;

  if (point) atPoint = await sendNamesAt(tabId, point[0], point[1]);

  if (atPoint.unverified) throw notExecuted(new Error("无法核对内嵌页面中的操作目标，未点击；请由用户自己操作。"));
  return { plate: target ? fromTarget.plate : atPoint.plate, buttons: [...(fromTarget.buttons ?? []), ...(atPoint.buttons ?? [])], frame: atPoint.frame };
}

function readNamesInPage(t: string | null, px: number, py: number): { plate: string; buttons: string[]; frame?: boolean } {
  let el: Element | null | undefined;

  if (t !== null) el = window.__sideagent?.dom?.resolve(t);
  else {
    el = document.elementFromPoint(px, py);

    while (el?.shadowRoot) {
      const inner = el.shadowRoot.elementFromPoint(px, py);

      if (!inner || inner === el) break;
      el = inner;
    }
  }

  if (!el) return { plate: "", buttons: [] };
  const clean = (s: unknown) => String(s ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
  const label = (n: Element) => clean(n.getAttribute("aria-label") || n.getAttribute("title") || (n as HTMLElement).innerText || n.textContent);
  const owner = el.closest('button,[role="button"],input[type="submit"],input[type="button"],a') ?? el;
  const buttons = [owner.getAttribute("aria-label"), owner.getAttribute("title"), (owner as HTMLElement).innerText || (owner as HTMLInputElement).value || owner.textContent].map(clean).filter(Boolean);

  if ("form" in el && el.form && "type" in el && (el.type === "submit" || el.type === "image")) return { plate: buttons[buttons.length - 1] || "提交表单", buttons };

  return { plate: t === null ? "" : label(el), buttons, frame: t === null && /^(IFRAME|FRAME)$/.test(el.tagName) };
}

async function sendNamesAt(tabId: number, x: number, y: number): Promise<{ plate: string; buttons: string[]; frame?: boolean; unverified?: boolean }> {
  try {
    const names = await callDom(tabId, readNamesInPage, [null, x, y]);
    return names.frame ? { ...await framePointNames(tabId, x, y), frame: true } : names;
  }
  catch { return { plate: "", buttons: [], unverified: true }; }
}

function prePressNotExecuted(message: string): Error {
  return Object.assign(notExecuted(new Error(message)), { prePressRefused: true as const });
}

async function assertPointerTargetsSafeBeforePress(
  tabId: number,
  x: number,
  y: number,
  options: {
    sessionId: string;
    wasFrame: boolean | undefined;
    view: PointerView;
    sendConfirmed: boolean;
    single: boolean;
    sendGuard?: SendGuard;
  },
): Promise<void> {
  if (options.sendConfirmed && options.sendGuard) {
    await recheckConfirmedSend(options.sendGuard);
  }

  const current = await sendNamesAt(tabId, x, y);
  if (current.unverified || Boolean(options.wasFrame) !== Boolean(current.frame)) {
    throw prePressNotExecuted(options.wasFrame || current.frame
      ? "内嵌页面的操作目标已变化，未点击；请重新查看页面。"
      : "无法核对操作目标的最新状态，未点击；请重新查看页面。");
  }

  // WHY: 放大后看不到的地方，最外层网页照样收得到点击，跨站框架收不到；与其报点过了没反应，不如直说没点。
  if (current.frame && outsideZoomedView(options.view, x, y)) {
    throw prePressNotExecuted("网页正被双指放大，内嵌页面里的这个位置在看得到的画面外，点不到，未点击；请让用户缩回原大小或挪过去再试。");
  }

  const pay = current.buttons.find(isPayLabel);
  if (pay) await stopBeforePay(tabId, pay, x, y, options.sessionId);

  if (!options.sendConfirmed && (options.sendGuard || !options.single) && await commitAt(tabId, x, y, current.buttons, current.frame)) {
    throw prePressNotExecuted("操作目标已变为提交或删除按钮，未点击；请重新查看页面。");
  }

  if (options.sendConfirmed || !current.buttons.some(isSendLabel)) return;

  if (!options.single) {
    throw prePressNotExecuted("操作目标已变为发送按钮，不能连点，未点击；请重新查看页面。");
  }

  if (current.frame) {
    throw prePressNotExecuted("内嵌页面的操作目标已变为发送按钮，未点击；请重新查看页面。");
  }

  const sendName = current.buttons.find(isSendLabel) ?? "";
  if (sendLabelKind(sendName) === "send") {
    throw prePressNotExecuted("操作目标已变为发送按钮，未点击；请重新查看页面。");
  }

  const details = await readSendDetails(tabId, x, y).catch((): SendDetails => ({ binding: "unavailable" }));
  if (details.content || details.binding === "unavailable") {
    throw prePressNotExecuted("回复内容或发送目标在点击前已变化，未点击；请重新查看页面。");
  }
}

function pointInFrame(q: number[] | undefined, width: number | undefined, height: number | undefined, x: number, y: number): [number, number] {
  if (!q || q.length !== 8 || !q.every(Number.isFinite) || typeof width !== "number" || !Number.isFinite(width) || width <= 0 || typeof height !== "number" || !Number.isFinite(height) || height <= 0) throw new Error("无法核对内嵌页面");
  const ax = q[2]! - q[0]!, ay = q[3]! - q[1]!, bx = q[6]! - q[0]!, by = q[7]! - q[1]!;
  const determinant = ax * by - ay * bx;
  if (!determinant || Math.abs(q[4]! - (q[2]! + q[6]! - q[0]!)) > 0.001 || Math.abs(q[5]! - (q[3]! + q[7]! - q[1]!)) > 0.001) throw new Error("无法核对内嵌页面");
  const dx = x - q[0]!, dy = y - q[1]!;
  const px = ((dx * by - dy * bx) / determinant) * width;
  const py = ((dy * ax - dx * ay) / determinant) * height;
  if (!Number.isFinite(px) || !Number.isFinite(py) || px < 0 || py < 0 || px >= width || py >= height) throw new Error("无法核对内嵌页面");
  return [px, py];
}

async function framePointNames(tabId: number, x: number, y: number): Promise<{ plate: string; buttons: string[] }> {
  holdAttach(tabId);
  try {
    const root = await sendCommand<{ frameTree?: { frame?: { id?: string } } }>(tabId, "Page.getFrameTree");
    const rootId = root.frameTree?.frame?.id;
    if (!rootId) throw new Error("无法核对内嵌页面");
    let sessionId: string | undefined;
    let sessionRootId = rootId;
    const { left, top } = await readPointerView(tabId);
    // WHY: 最外层网页的 getBoxModel 按双指放大后看得到的画面算，x、y 按整个视口算；跨站框架内部没有这层偏移。
    const inViewport = (quad: number[] | undefined) => sessionId ? quad : quad?.map((value, i) => value + (i % 2 ? top : left));
    const command = <T>(method: string, params: Record<string, unknown>) => sessionId
      ? sendChildCommand<T>(tabId, sessionId, method, params)
      : sendCommand<T>(tabId, method, params);
    for (let depth = 0; depth < 8; depth++) {
      const hit = await command<{ backendNodeId?: number; frameId?: string }>("DOM.getNodeForLocation", { x: Math.round(x), y: Math.round(y) });
      if (typeof hit.backendNodeId !== "number") throw new Error("无法核对内嵌页面");
      const desc = await command<{ node?: { nodeName?: string; frameId?: string } }>("DOM.describeNode", { backendNodeId: hit.backendNodeId });
      const node = desc.node;
      if (!node?.nodeName) throw new Error("无法核对内嵌页面");
      if (/^(IFRAME|FRAME)$/.test(node.nodeName)) {
        if (!node.frameId) throw new Error("无法核对内嵌页面");
        const box = await command<{ model?: { content?: number[] } }>("DOM.getBoxModel", { backendNodeId: hit.backendNodeId });
        const child = await childFrameSession(tabId, node.frameId);
        const viewport = await sendChildCommand<{ result?: { value?: { width?: number; height?: number } } }>(tabId, child, "Runtime.evaluate", { expression: "({width:innerWidth,height:innerHeight})", returnByValue: true });
        [x, y] = pointInFrame(inViewport(box.model?.content), viewport.result?.value?.width, viewport.result?.value?.height, x, y);
        sessionId = child;
        sessionRootId = node.frameId;
        continue;
      }
      if (!hit.frameId || (depth === 0 && hit.frameId === rootId)) throw new Error("无法核对内嵌页面");
      const world = await command<{ executionContextId?: number }>("Page.createIsolatedWorld", { frameId: hit.frameId, worldName: "sideagent-frame-safety" });
      if (typeof world.executionContextId !== "number") throw new Error("无法核对内嵌页面");
      let localX = x, localY = y;
      if (hit.frameId !== sessionRootId) {
        const owner = await command<{ backendNodeId?: number }>("DOM.getFrameOwner", { frameId: hit.frameId });
        if (typeof owner.backendNodeId !== "number") throw new Error("无法核对内嵌页面");
        const box = await command<{ model?: { content?: number[] } }>("DOM.getBoxModel", { backendNodeId: owner.backendNodeId });
        const viewport = await command<{ result?: { value?: { width?: number; height?: number } } }>("Runtime.evaluate", { contextId: world.executionContextId, expression: "({width:innerWidth,height:innerHeight})", returnByValue: true });
        [localX, localY] = pointInFrame(inViewport(box.model?.content), viewport.result?.value?.width, viewport.result?.value?.height, x, y);
      }
      const resolved = await command<{ object?: { objectId?: string } }>("DOM.resolveNode", { backendNodeId: hit.backendNodeId, executionContextId: world.executionContextId });
      if (!resolved.object?.objectId) throw new Error("无法核对内嵌页面");
      const value = await command<{ result?: { value?: { matched?: boolean; plate?: string; buttons?: string[] } } }>("Runtime.callFunctionOn", {
        objectId: resolved.object.objectId, returnByValue: true, arguments: [{ value: localX }, { value: localY }],
        functionDeclaration: `function(x,y) { const el = this.nodeType === 3 ? this.parentElement : this; let node = el; while (node) { const root = node.getRootNode(); const hit = root.elementFromPoint(x,y); if (!hit || (hit !== node && !node.contains(hit))) return {matched:false}; node = root.host || null; } const owner = el.closest('button,[role="button"],input[type="submit"],input[type="button"],a') || el; const clean = s => String(s || "").trim().replace(/\\s+/g, " ").slice(0, 40); const buttons = [owner.getAttribute("aria-label"), owner.getAttribute("title"), owner.innerText || owner.value || owner.textContent].map(clean).filter(Boolean); return {matched:true,plate:buttons.at(-1) || "",buttons}; }`,
      });
      const names = value.result?.value;
      if (!names || names.matched !== true || typeof names.plate !== "string" || !Array.isArray(names.buttons) || !names.buttons.every(button => typeof button === "string")) throw new Error("无法核对内嵌页面");
      return { plate: names.plate, buttons: names.buttons };
    }
    throw new Error("无法核对内嵌页面");
  } finally { releaseAttachHold(tabId); }
}

function isGuardStopError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const item = error as { executionFact?: unknown; staleNode?: unknown };

  return item.executionFact === "not_executed" && item.staleNode !== true;
}

async function resolvePointerTarget(
  tabId: number,
  params: ClickParams,
  beforeDispatch?: DispatchGuard | GuardPair,
): Promise<{ point: [number, number]; targetRect?: DomRect }> {
  try {
    return await locatePointerTarget(tabId, params, beforeDispatch);
  } catch (error) {
    throw notExecuted(error);
  }
}

async function locatePointerTarget(
  tabId: number,
  params: ClickParams,
  beforeDispatch?: DispatchGuard | GuardPair,
): Promise<{ point: [number, number]; targetRect?: DomRect }> {
  const target = params.target;
  let point = params.point;
  const readGuard = readGuardOf(beforeDispatch);

  if (!point && !target) throw new Error("需要 target 或 point 参数");

  let targetRect: DomRect | undefined;

  if (target) {
    const ref = parseRef(target);
    const backendNodeId = axBackendNodeFor(tabId, ref);
    let resolvedViaCdp = false;

    if (backendNodeId !== undefined) {
      try {
        targetRect = await rectOfBackendNode(tabId, backendNodeId, false, readGuard);

        if (!point) {
          point = pointInElementRect(targetRect, params.position);
        }

        resolvedViaCdp = true;
      } catch (e) {
        if (!isDebuggerUnavailable(e)) {
          if (isGuardStopError(e)) throw e;
          const reason = oneLine(e);
          const hint = await hiddenFieldHint(tabId, { backendNodeId }, "click");

          throw notExecuted(new Error(hint ? `ref @${ref} 点击失败（${reason}）${hint}` : `ref @${ref} 已失效，操作未执行。请重新 snapshot，确认当前目标并使用新的 ref，不要重试旧 ref（${reason}）`));
        }
      }
    }

    if (!resolvedViaCdp) {
      await ensureDomOps(tabId, readGuard);

      const res = await readDom(
        tabId,
        readDomTargetRect,
        [target], undefined, readGuard,
      );

      if (!res || !res.ok) {
        throw new Error(res?.ok === false ? res.error + await hiddenFieldHint(tabId, { target }, "click") : `未找到目标元素：${target}`);
      }

      targetRect = res.rect;
      if (!point) point = pointInElementRect(targetRect, params.position);
    }
  }

  if (!point || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) {
    throw new Error(`无法获取操作坐标：target=${target ?? "none"}`);
  }

  return { point, targetRect };
}

function isPrePressTargetError(e: unknown): boolean {
  if (e && typeof e === "object" && ("prePressRefused" in e || "heldReason" in e)) return true;

  return /覆盖|挡住|已失效|可命中|不可见|不可用|不稳定|未找到目标|视口|坐标|替换|TARGET_GONE/.test(oneLine(e));
}

const TARGET_CHECK_REFUSAL = /已失效|覆盖|可命中|不可见|不可用/;

const TOP_AT_JS = `function(point) {
  const el = this && this.nodeType === 3 ? this.parentElement : this;
  const r = el.getBoundingClientRect();
  const x = point ? point[0] : r.x + r.width / 2, y = point ? point[1] : r.y + r.height / 2;
  let top = document.elementFromPoint(x, y);
  while (top && top.shadowRoot) { const inner = top.shadowRoot.elementFromPoint(x, y); if (!inner || inner === top) break; top = inner; }
  return top;
}`;

export async function explainRefusal(tabId: number, backendNodeId: number, error: unknown, point?: [number, number]): Promise<string> {
  const message = oneLine(error).replace(/^Error:\s*/, "").split(/\s+at\s+\S+\s+\(/)[0]!.trim();

  if (!/覆盖/.test(message)) return message;
  const objectGroup = `bys-covered-${crypto.randomUUID()}`;

  try {
    const target = await sendCommand<{ object?: { objectId?: string } }>(tabId, "DOM.resolveNode", { backendNodeId, objectGroup });

    if (!target.object?.objectId) return message;
    const top = await sendCommand<{ result?: { objectId?: string } }>(tabId, "Runtime.callFunctionOn", { objectId: target.object.objectId, functionDeclaration: TOP_AT_JS, arguments: [{ value: point ?? null }], objectGroup });

    if (!top.result?.objectId) return message;
    const hit = (await sendCommand<{ node: { backendNodeId: number } }>(tabId, "DOM.describeNode", { objectId: top.result.objectId })).node.backendNodeId;
    const { nodes } = await sendCommand<{ nodes: AxNodeLite[] }>(tabId, "Accessibility.getPartialAXTree", { backendNodeId: hit, fetchRelatives: true });
    const byId = new Map(nodes.map(n => [n.nodeId, n]));
    const targetTree = await sendCommand<{ nodes: AxNodeLite[] }>(tabId, "Accessibility.getPartialAXTree", { backendNodeId, fetchRelatives: true });
    const relatives = new Map(targetTree.nodes.map(node => [node.nodeId, node]));
    const holdsTarget = new Set<string>();
    for (let node = targetTree.nodes.find(n => n.backendDOMNodeId === backendNodeId); node && !holdsTarget.has(node.nodeId); node = node.parentId ? relatives.get(node.parentId) : undefined) {
      holdsTarget.add(node.nodeId);
    }
    const first = nodes.find(n => n.backendDOMNodeId === hit);
    let named = first;

    while (named && named.role?.value !== "RootWebArea" && !holdsTarget.has(named.nodeId) && (named.ignored || !(String(named.name?.value ?? "").trim() || /dialog/.test(named.role?.value ?? "")))) {
      named = named.parentId ? byId.get(named.parentId) : undefined;
    }

    if (!named || named.role?.value === "RootWebArea" || holdsTarget.has(named.nodeId)) named = first;
    const id = named?.backendDOMNodeId;

    if (!named || id === undefined) return message;
    const ownText = named.childIds?.map(c => byId.get(c)).find(c => c?.role?.value === "StaticText")?.name?.value;
    const name = redactCredentialText(String(named.name?.value || ownText || "")).replace(/\s+/g, " ").trim().slice(0, 40);

    if (isAxNode(tabId, backendNodeId)) addAxRefs(tabId, [id]);

    return `目标被 @${id} ${named.ignored ? "元素" : named.role?.value ?? "元素"} 挡住，操作未执行，挡住它的元素也没有被点。${name ? `挡住的元素名字：${wrapPageContent(name)}` : ""}先处理挡住的元素（例如关掉弹层），再重新 snapshot 确认目标。`;
  } catch {
    return message;
  } finally {
    await sendCommand(tabId, "Runtime.releaseObjectGroup", { objectGroup }).catch(() => {});
  }
}

type FragmentProof = { href: string; backendNodeId: number } | { href: string; key: string };
type ConfirmedPoint = { point: [number, number]; targetRect: AimedRect; fragment?: FragmentProof };

async function confirmPointerTarget(
  tabId: number,
  target: string,
  beforeDispatch?: DispatchGuard | GuardPair,
  fragment?: { key?: string },
): Promise<ConfirmedPoint> {
  try {
    return await checkPointerTarget(tabId, target, beforeDispatch, fragment);
  } catch (error) {
    throw notExecuted(error);
  }
}

async function checkPointerTarget(
  tabId: number,
  target: string,
  beforeDispatch?: DispatchGuard | GuardPair,
  fragment?: { key?: string },
): Promise<ConfirmedPoint> {
  const ref = parseRef(target);
  const backendNodeId = axBackendNodeFor(tabId, ref);
  const readGuard = readGuardOf(beforeDispatch);

  if (backendNodeId !== undefined) {
    try {
      const rect = await readOnBackendNode<AimedRect | undefined>(tabId, backendNodeId, AIM_JS, [!!fragment], undefined, undefined, readGuard);

      if (!rect || typeof rect.x !== "number") throw Object.assign(notExecuted(new Error("无法确认目标位置")), { staleNode: true as const });

      return {
        targetRect: rect,
        point: rect.hitPoint ?? pointInElementRect(rect),
        ...(rect.fragmentHref && { fragment: { href: rect.fragmentHref, backendNodeId } }),
      };
    } catch (e) {
      if (!isDebuggerUnavailable(e)) {
        if (TARGET_CHECK_REFUSAL.test(oneLine(e))) throw notExecuted(new Error(await explainRefusal(tabId, backendNodeId, e)));

        if (isGuardStopError(e)) throw e;
        const msg = oneLine(e);
        throw notExecuted(new Error(
          `ref @${ref} 已失效，操作未执行。请重新 snapshot，确认当前目标并使用新的 ref，不要重试旧 ref（${msg}）`,
        ));
      }
    }
  }

  await ensureDomOps(tabId, readGuard);

  const rect = await callDomOp<AimedRect>(tabId, "confirmForClick", [target, fragment?.key ?? null], undefined, readGuard ?? readOnly);

  if (!rect || typeof rect.x !== "number") {
    throw new Error(`未找到目标元素：${target}`);
  }

  return {
    targetRect: rect,
    point: rect.hitPoint ?? pointInElementRect(rect),
    ...(fragment?.key && rect.fragmentHref && {fragment: {href: rect.fragmentHref, key: fragment.key}}),
  };
}

async function hitTestPointerTarget(tabId: number, target: string, x: number, y: number, fragment?: FragmentProof): Promise<void> {
  const ref = parseRef(target);
  const backendNodeId = axBackendNodeFor(tabId, ref);

  if (fragment && ("backendNodeId" in fragment ? fragment.backendNodeId !== backendNodeId : backendNodeId !== undefined)) {
    throw notExecuted(new Error("链接引用已失效，操作未执行。"));
  }
  if (backendNodeId !== undefined) {
    try {
      await readOnBackendNode<boolean>(tabId, backendNodeId, STILL_AIMED_JS, [x, y, fragment?.href ?? null]);

      return;
    } catch (e) {
      if (fragment || !isDebuggerUnavailable(e)) {
        if (TARGET_CHECK_REFUSAL.test(oneLine(e))) throw notExecuted(new Error(await explainRefusal(tabId, backendNodeId, e, [x, y])));

        if (isGuardStopError(e)) throw e;
        const msg = oneLine(e);
        throw notExecuted(new Error(
          `ref @${ref} 已失效，操作未执行。请重新 snapshot，确认当前目标并使用新的 ref，不要重试旧 ref（${msg}）`,
        ));
      }
    }
  }

  await ensureDomOps(tabId);

  await callDomOp(tabId, "hitTestAt", [target, x, y, fragment && "key" in fragment ? fragment.key : null, fragment?.href ?? null], undefined, readOnly);
}

type OpenWatch = { workingTabId: number; windowId: number; activeBefore?: number; windowOpens: number; stop: () => void };

async function watchOpenedTabs(tab: chrome.tabs.Tab & { id: number }): Promise<OpenWatch> {
  const watch: OpenWatch = { workingTabId: tab.id, windowId: tab.windowId, windowOpens: 0, stop: () => {} };

  try { watch.activeBefore = (await chrome.tabs.query({ active: true, windowId: tab.windowId }))[0]?.id; } catch {  }
  const onEvent = (source: chrome.debugger.Debuggee, method: string) => { if (source.tabId === tab.id && method === "Page.windowOpen") watch.windowOpens += 1; };
  const onCreated = (created: chrome.tabs.Tab) => { if (created.id !== undefined && openedByAssistant(created, watch)) void restoreForeground(created.id, watch); };

  try {
    chrome.debugger.onEvent.addListener(onEvent);
    chrome.tabs.onCreated.addListener(onCreated);
    watch.stop = () => { chrome.debugger.onEvent.removeListener(onEvent); chrome.tabs.onCreated.removeListener(onCreated); };
  } catch {  }

  return watch;
}

function openedByAssistant(tab: chrome.tabs.Tab, watch: OpenWatch): boolean {
  return tab.openerTabId === watch.workingTabId || watch.windowOpens > 0 && tab.openerTabId !== undefined && tab.openerTabId === watch.activeBefore && tab.windowId === watch.windowId;
}

async function restoreForeground(openedId: number, watch: OpenWatch): Promise<void> {
  if (watch.activeBefore === undefined || watch.activeBefore === openedId) return;

  try {
    const [active] = await chrome.tabs.query({ active: true, windowId: watch.windowId });

    if (active?.id !== openedId) return;
    await putBackUserTab(watch.activeBefore);
  } catch {  }
}

export async function followOpenedTab(before: ReadonlySet<number>, watch: OpenWatch, sessionId: string): Promise<{ newTab?: OpenedTab; untakenTab?: OpenedTab }> {
  try {
    const tabs = await chrome.tabs.query({});

    const fresh = tabs.filter((tab) => tab.id !== undefined && tab.id !== watch.workingTabId && !before.has(tab.id) && tab.id > (before.size ? Math.max(...before) : 0));
    const ours = fresh.find((tab) => openedByAssistant(tab, watch));
    const unclaimed = fresh.filter((tab) => tab.openerTabId === undefined && tab.windowId === watch.windowId);
    // WHY: a tab without an opener may be one the user just opened, so it counts only when the page itself opened a window and nothing else fits.
    const opened = ours ?? (watch.windowOpens > 0 && unclaimed.length === 1 ? unclaimed[0] : undefined);

    if (opened?.id === undefined) return {};
    const openedId = opened.id;

    if (ours) await restoreForeground(openedId, watch);

    const taken = await switchTab({ tabId: openedId }, sessionId).then(() => chrome.tabs.get(openedId)).then(() => true, () => false);

    const openedTab: OpenedTab = { tabId: openedId };

    if (opened.url) openedTab.url = opened.url;

    if (taken) return { newTab: openedTab };
    await switchTab({ tabId: watch.workingTabId }, sessionId).catch(() => {});

    return { untakenTab: openedTab };
  } catch {
    return {};
  }
}

async function assertNotOwnOverlay(tabId: number, x: number, y: number): Promise<void> {
  const hit = await callDom(
    tabId,
    (px: number, py: number, attr: string): boolean => !!document.elementFromPoint(px, py)?.closest(`[${attr}]`),
    [x, y, OVERLAY_ATTR],
  ).catch(() => false);

  if (hit === true) throw notExecuted(new Error("这里是助手自己在页面上画的确认按钮或状态条，只能由用户来点，操作未执行。请在回复里请用户确认，不要点它。"));
}

async function withUncoveredTarget<T>(params: ClickParams, sessionId: string, beforeDispatch: DispatchGuard | GuardPair | undefined, action: () => Promise<T>): Promise<T> {
  if (!params.target) return action();
  const tab = await resolveWorkingTab(params.tabId, sessionId);
  if (tab.id === undefined) return action();
  const tabId = tab.id;
  await assertObservedDocument(tabId, sessionId, [params.target]);
  await assertWriteAllowedByActivity(sessionId, tabId, tab.url);
  const { point: [x, y] } = await resolvePointerTarget(tabId, params, readGuardOf(beforeDispatch));
  const token = crypto.randomUUID();
  try {
    await ensureCursor(tabId);
    const backendNodeId = axBackendNodeFor(tabId, parseRef(params.target));
    if (backendNodeId !== undefined) {
      const contextId = await cursorContext(tabId);
      await mutateOnBackendNode(tabId, backendNodeId, `function(x, y, token) { return window.__sideagent?.uncoverPageTarget?.(this.nodeType === 3 ? this.parentElement : this, x, y, token) ?? false; }`, [x, y, token], contextId);
    } else {
      await ensureDomOps(tabId);
      await callDom(tabId, (target: string, px: number, py: number, id: string) => {
        const el = window.__sideagent?.dom?.resolve(target);
        return el ? window.__sideagent?.uncoverPageTarget?.(el, px, py, id) ?? false : false;
      }, [params.target, x, y, token]);
    }
  } catch {  }
  try {
    return await action();
  } finally {
    // WHY: not awaited: while the dialog this click opened is showing, no page script answers.
    void callDom(tabId, (id: string) => { window.__sideagent?.restorePageTarget?.(id); }, [token]).catch(() => {});
  }
}

async function callPointGuard(
  tabId: number,
  x: number,
  y: number,
  kind: "remember" | "confirm",
): Promise<void> {
  await ensureDomOps(tabId);

  await callDomOp(tabId, kind === "remember" ? "rememberPoint" : "confirmPoint", [x, y]);
}

export async function hover(
  params: ClickParams,
  sessionId: string,
  { read, write }: GuardPair,
  toolCallId: string,
): Promise<{ hovered: true }> {
  await read();
  const tab = await resolveWorkingTab(params.tabId, sessionId);

  if (tab.id == null) throw notExecuted(new Error("工作标签页无效"));
  const tabId = tab.id;
  await assertObservedDocument(tabId, sessionId, [params.target]);
  await assertWriteAllowedByActivity(sessionId, tabId, tab.url);
  const { point: [x, y] } = await resolvePointerTarget(tabId, params, read);

  await withPointerLease(tabId, x, y, async () => {
    await readDom(tabId, (px: number, py: number, id: string) => { window.__sideagent?.cursor?.for(id)?.expect?.(px, py); }, [x, y, cursorId(sessionId)], undefined, read).catch(() => {});
    await dispatchMouse(tabId, { type: "mouseMoved", x, y }, write);
  });
  rememberActionTarget(tabId, params.target, params.label?.trim() ?? "", toolCallId, tab.url);

  return { hovered: true };
}

const SEND_MULTI_CLICK = "「发送」按钮不能连点：一次确认只能发一条，连点可能发出好几次。这次没有点；要发送请用 click 工具单击（不带 clickCount），扩展会先在网页上问用户。";

type PointerDispatchGuard = DispatchGuard & { notePointerEffect?: () => void };

export async function click(
  params: ClickParams,
  sessionId: string = LEAD_SESSION_ID,
  beforeDispatch?: PointerDispatchGuard,
  sendGuard?: SendGuard,
  toolCallId?: string,
): Promise<ClickResult> {
  const clock = phaseClock();

  return withUncoveredTarget(params, sessionId, beforeDispatch, () => {
    clock.mark("uncover");

    return clickTarget(params, sessionId, clock, beforeDispatch, sendGuard, toolCallId);
  });
}

async function clickTarget(params: ClickParams, sessionId: string, clock: ReturnType<typeof phaseClock>, beforeDispatch?: PointerDispatchGuard, sendGuard?: SendGuard, toolCallId?: string): Promise<ClickResult> {
  const tab = await resolveWorkingTab(params.tabId, sessionId);

  if (tab.id == null) throw new Error("工作标签页无效");
  await assertObservedDocument(tab.id, sessionId, [params.target]);
  await assertWriteAllowedByActivity(sessionId, tab.id, tab.url);
  const tabId = tab.id;
  const cid = cursorId(sessionId);
  const target = params.target;
  const clickCount = Math.max(1, Math.floor(params.clickCount ?? 1));
  const pressGuard = beforeDispatch && Object.assign(async () => beforeDispatch(), { kind: "write" as const, checkNow: beforeDispatch.checkNow, noteEffect: beforeDispatch.notePointerEffect ?? beforeDispatch.noteEffect });

  const tabsBefore = new Set<number>(await (async () => {
    try {
      const tabs = await chrome.tabs.query({});

      return tabs.map((tab) => tab.id).filter((id): id is number => id !== undefined);
    } catch {
      return [];
    }
  })());

  const { point, targetRect } = await resolvePointerTarget(tabId, params, beforeDispatch);

  if (point) await assertNotOwnOverlay(tabId, point[0], point[1]);

  const { plate: name, buttons, frame } = await namesOfClickTarget(tabId, params, point);
  const payName = buttons.find(isPayLabel);

  if (payName) await stopBeforePay(tabId, payName, point[0], point[1], sessionId);
  const sendName = buttons.find(isSendLabel) ?? "";

  if (sendName && clickCount > 1) throw notExecuted(new Error(SEND_MULTI_CLICK));

  await beforeDispatch?.();
  clock.mark("locate");
  let [x, y] = point!;
  // WHY: 确认前会把后台页切到前台，侧栏把网页挤窄，旧坐标就指向别处。切完重新定位，并核对还是同一个按钮；对不上就按无法核对处理，不发。
  const confirmSendHere = async (label: string): Promise<boolean> => {
    if (!sendGuard || !isSendLabel(label)) return false;
    const pressed = await sendTargetIdentity(tabId, x, y);
    // WHY: 只在等用户确认期间重新定位；按下前最后那次核对用原位置，目标再动就拒发。
    let asking = true;
    return confirmSendIfNeeded(tabId, label, sendGuard, async () => {
      if (target && asking) [x, y] = (await resolvePointerTarget(tabId, params, beforeDispatch)).point;
      if (pressed === null || await sendTargetIdentity(tabId, x, y) !== pressed) return { binding: "unavailable", route: "click" };
      return readSendDetails(tabId, x, y);
    }).finally(() => { asking = false; });
  };
  let bindDialog: (() => Promise<void>) | undefined;
  const followsDelete = await takeDeleteAgreement(tabId, sendGuard);
  const confirmCommitHere = async (names: readonly string[]): Promise<boolean> => {
    const commit = sendGuard || clickCount > 1 ? await commitAt(tabId, x, y, names, frame) : null;

    if (!commit) return false;
    if (clickCount > 1 || !sendGuard) throw notExecuted(new Error(`「${commit.label}」不能连点：一次确认只能做一次。这次没有点；请用 click 工具单击（不带 clickCount）。`));
    const pressed = await sendTargetIdentity(tabId, x, y);
    let asking = true;

    const agreed = await confirmCommit(tabId, commit, followsDelete, sendGuard, async () => {
      if (target && asking) [x, y] = (await resolvePointerTarget(tabId, params, beforeDispatch)).point;
      if (pressed === null || await sendTargetIdentity(tabId, x, y) !== pressed) return { binding: "unavailable", route: "click", kind: commit.kind };

      return readCommitDetails(tabId, x, y, commit.kind);
    }).finally(() => { asking = false; });
    if (agreed && commit.kind === "delete" && !commit.dialog) {
      const frame = await deleteDialogSnapshot(tabId);
      if (frame?.result?.count === 0 && frame.documentId) bindDialog = () => bindNewDeleteDialog(tabId, sendGuard, frame.documentId!);
    }
    return agreed;
  };
  const confirmHere = async (label: string, names: readonly string[]) => await confirmSendHere(label) || await confirmCommitHere(names);
  let sendConfirmed = await confirmHere(sendName, buttons);
  clock.mark("sendConfirm");

  if (!target) {
    await callPointGuard(tabId, x, y, "remember");
  }

  const button: MouseButton = params.button ?? "left";
  const force = params.force === true;

  const defaultLinkPoint = !params.point && !params.position && button === "left" && clickCount === 1 ? { key: targetRect?.fragmentKey } : undefined;
  const actionId = await beginCursorAction(tabId, cid, "click", target, name);
  const opens = await watchOpenedTabs({ ...tab, id: tabId });
  clock.mark("prepare");

  try {
    await cursorMove(tabId, x, y, cid);
    clock.mark("cursor");

    let fragment: FragmentProof | undefined;
    if (target && !force) {
      const confirmed = await confirmPointerTarget(tabId, target, beforeDispatch, defaultLinkPoint);
      fragment = confirmed.fragment;

      if (params.position) {
        [x, y] = pointInElementRect(confirmed.targetRect, params.position);
      } else {
        x = confirmed.point[0];
        y = confirmed.point[1];
      }
      clock.mark("confirm");

      if (x !== point[0] || y !== point[1]) {
        await cursorMove(tabId, x, y, cid);
        clock.mark("cursor");
      }
    }

    const pointer: { phase: "untouched" | "moved" | "press_dispatched" } = { phase: "untouched" };
    let effect: EffectReport | undefined;
    let undo: Awaited<ReturnType<typeof beforeWrite>> | undefined;

    try {
      const finalNames = x !== point[0] || y !== point[1] ? await sendNamesAt(tabId, x, y).catch(() => ({ buttons: [] as string[] })) : { buttons: [] as string[] };
      if ("unverified" in finalNames && finalNames.unverified) throw notExecuted(new Error("无法核对内嵌页面中的操作目标，未点击；请由用户自己操作。"));
      const finalButtons = finalNames.buttons;
      const finalPay = finalButtons.find(isPayLabel);

      if (finalPay) await stopBeforePay(tabId, finalPay, x, y, sessionId);

      if (!sendConfirmed && (x !== point[0] || y !== point[1])) {
        const finalName = finalButtons.find(isSendLabel) ?? "";

        if (finalName && clickCount > 1) throw notExecuted(new Error(SEND_MULTI_CLICK));
        sendConfirmed = await confirmHere(finalName, finalButtons);
      }

      await beforeDispatch?.();
      await dispatchMouse(tabId, { type: "mouseMoved", x, y }, beforeDispatch);
      pointer.phase = "moved";
      const effectPending = beginEffect(tabId, { point: [x, y] });
      const undoPending = trackWrite(sessionId, tabId, { point: [x, y] });

      // WHY: a field refusal counts as told once thrown, so nothing may fail ahead of it and take its place.
      undo = await undoPending;

      const checkedView = await readPointerView(tabId);
      if (!force) {
        if (target) {
          await hitTestPointerTarget(tabId, target, x, y, fragment);
        } else {
          await callPointGuard(tabId, x, y, "confirm");
        }
      }

      const effectToken = await effectPending;
      await assertPointerTargetsSafeBeforePress(tabId, x, y, {
        sessionId,
        wasFrame: frame,
        view: checkedView,
        sendConfirmed,
        single: clickCount === 1,
        sendGuard,
      });
      const dialogWatch = watchDialog(tabId);
      clock.mark("preflight");

      const dispatch = fragment && target ? Object.assign(async () => {
        await pressGuard?.();
        await hitTestPointerTarget(tabId, target, x, y, fragment);
      }, { kind: "write" as const, checkNow: pressGuard?.checkNow, noteEffect: pressGuard?.noteEffect }) : pressGuard;
      let presses = 0, interrupted = false;
      const opened = dialogWatch.opened.then(dialog => {
        interrupted = true;

        return { dialog };
      });
      const checkOpen = () => { if (interrupted) throw new FillRefused("原生弹窗中断了输入序列，剩余输入未派发。"); };
      // WHY: input still queued when a dialog opens would reach the page after the user has answered it.
      const unlessDialog = (guard?: PointerDispatchGuard) => Object.assign(async () => { await guard?.(); checkOpen(); }, { kind: "write" as const, checkNow: () => { checkOpen(); guard?.checkNow?.(); }, noteEffect: () => { guard?.noteEffect?.(); } });
      const pressing = withEffectLease(tabId, async () => {
        await withPointerLease(tabId, x, y, async () => {
          for (let n = 1; n <= clickCount && !interrupted; n++) {
            await beforeDispatch?.();
            await dispatchMouse(tabId, {
              type: "mousePressed",
              x,
              y,
              button,
              buttons: pressedButtonsMask(button),
              clickCount: n,
            }, unlessDialog(dispatch), checkedView);
            pointer.phase = "press_dispatched";
            presses = n;
            await dispatchMouse(tabId, {
              type: "mouseReleased",
              x,
              y,
              button,
              buttons: 0,
              clickCount: n,
            }, unlessDialog(), checkedView);
          }
        });
        clock.mark("press");

        return interrupted ? undefined : await collectEffect(tabId, effectToken, clock.mark);
      });

      try {
        const settled = await Promise.race([pressing.then(report => ({ effect: report })), opened]);

        if ("dialog" in settled) {
          pressing.catch(() => {});
          void endCursorAction(tabId, cid, actionId, "done", [x, y]);

          rememberActionTarget(tabId, target, name, toolCallId, tab.url);

          return { clicked: true, dialog: settled.dialog, ...(presses < clickCount ? { presses } : {}), ...(sendConfirmed ? { sendConfirmed: true as const } : {}) };
        }

        effect = settled.effect;
        await bindDialog?.().catch(() => {});
      } finally {
        dialogWatch.stop();
      }
    } catch (e) {
      if (e && typeof e === "object" && "executionFact" in e && e.executionFact === "not_executed") {
        if (pointer.phase !== "untouched" && !isPrePressTargetError(e)) Object.assign(e,{executionFact:"unknown"});
        throw e;
      }
      if (pointer.phase === "press_dispatched") {
        throw new Error(
          `点击可能已送达，后续 CDP 返回异常（${oneLine(e)}）。请 snapshot 看当前页面：点击没生效就再点一次。`,
        );
      }

      if (pointer.phase !== "untouched") {
        if (isPrePressTargetError(e)) throw notExecuted(e);
        throw new Error(
          `点击是否送达无法确认，后续 CDP 返回异常（${oneLine(e)}）。请 snapshot 看当前页面：点击没生效就再点一次。`,
        );
      }

      if (target && button === "left" && clickCount === 1 && !force) {
        await ensureDomOps(tabId, beforeDispatch);
        let fallbackEffect: EffectReport | undefined;
        const fallbackToken = await beginEffect(tabId, { point: [x, y] });
        const fallbackWatch = watchDialog(tabId);

        try {
          await beforeDispatch?.();

          const fallbackClick = withEffectLease(tabId, async () => {
            await withPointerLease(tabId, x, y, () => callDomOp(tabId, "click", [target], undefined, pressGuard));

            clock.mark("press");

            return await collectEffect(tabId, fallbackToken, clock.mark);
          });

          const fallbackSettled = await Promise.race([
            fallbackClick.then(report => ({ effect: report })),
            fallbackWatch.opened.then(opened => ({ dialog: opened })),
          ]);

          if ("dialog" in fallbackSettled) {
            fallbackClick.catch(() => {});
            void endCursorAction(tabId, cid, actionId, "done", [x, y]);

            rememberActionTarget(tabId, target, name, toolCallId, tab.url);

            return { clicked: true, dialog: fallbackSettled.dialog, ...(sendConfirmed ? { sendConfirmed: true as const } : {}) };
          }

          fallbackEffect = fallbackSettled.effect;
        } finally {
          fallbackWatch.stop();
        }

        const clicked: Extract<ClickResult, { clicked: true }> = { clicked: true };

        if (fallbackEffect) clicked.effect = fallbackEffect;
        const fallbackAppeared = await pageChangesAfter(tabId, sessionId, fallbackEffect);
        clock.mark("appeared");

        if (fallbackAppeared) clicked.appeared = fallbackAppeared;

        if (sendConfirmed) clicked.sendConfirmed = true;
        rememberActionTarget(tabId, target, name, toolCallId, tab.url);
        clicked.timing = clock.phases;

        return clicked;
      }

      throw e;
    }

    await undo?.done();
    await endCursorAction(tabId, cid, actionId, "done", [x, y]);
    await recordCursorTrail(tabId, sessionId, x, y, true);
    const opened = tabsBefore.size ? await followOpenedTab(tabsBefore, opens, sessionId) : {};
    clock.mark("finish");

    const clicked: Extract<ClickResult, { clicked: true }> = { clicked: true };

    if (effect) clicked.effect = effect;
    const appeared = opened.newTab ? undefined : await pageChangesAfter(tabId, sessionId, effect);
    clock.mark("appeared");

    if (appeared) clicked.appeared = appeared;

    Object.assign(clicked, opened);

    if (sendConfirmed) clicked.sendConfirmed = true;
    // WHY: 脚本里的连续点击不读新页面，不多等；单独的点击工具马上要读新页面，页面画完才读得到内容。
    if (effect?.documentChanged && !opened.newTab) await noteFieldsNotSaved(tabId, sessionId, effect, !!params.awaitPage);
    clock.mark("pageQuiet");
    rememberActionTarget(tabId, target, name, toolCallId, tab.url);
    clicked.timing = clock.phases;

    return clicked;
  } catch (error) {
    const unknown = /可能已送达|是否送达无法确认/.test(oneLine(error));
    await endCursorAction(tabId, cid, actionId, unknown ? "unknown" : "failed");
    throw error;
  } finally {
    opens.stop();
  }
}

type DoubleClickResult =
  | { doubleClicked: true; effect?: EffectReport; appeared?: PageAppeared; newTab?: OpenedTab; untakenTab?: OpenedTab; dialog?: OpenedDialog }
  | { doubleClicked: false; dialog: OpenedDialog };

export async function doubleClick(params: ClickParams, sessionId: string = LEAD_SESSION_ID, beforeDispatch?: PointerDispatchGuard): Promise<DoubleClickResult> {
  const { clicked: _clicked, presses, ...result } = await click({ ...params, clickCount: 2 }, sessionId, beforeDispatch);

  return result.dialog && presses !== undefined ? { doubleClicked: false, dialog: result.dialog } : { doubleClicked: true, ...result };
}

async function markMemoryField(tabId: number, memory: NonNullable<ToolContract["fill"]["params"]["memory"]>, backendNodeId: number | undefined, target: string): Promise<void> {
  const token = crypto.randomUUID();

  try {
    if (backendNodeId !== undefined) await mutateOnBackendNode(tabId, backendNodeId, "function(t){ this.setAttribute('data-sideagent-memory-field', t); }", [token]);
    else await callDom(tabId, (t: string, k: string) => { window.__sideagent?.dom?.resolve(t)?.setAttribute("data-sideagent-memory-field", k); }, [target, token]);
    const message: PageInteractionMessage = { type: "MEMORY_FIELD_MARK", token, memory };
    await chrome.tabs.sendMessage(tabId, message);
  } catch {  }
}

async function writeField<T extends { range?: InputRangeReadout | null; select?: true }>(
  tabId: number,
  run: PageRun,
  legacy: () => Promise<T>,
  value: string,
  guard?: DispatchGuard | GuardPair,
  focusRect?: DomRect,
  part?: string,
): Promise<T & { typing?: "keyboard" | "fallback" | "failed" }> {
  const writeGuard = writeGuardOf(guard) ?? readGuardOf(guard);
  const execute = async (): Promise<T & { typing?: "keyboard" | "fallback" | "failed" }> => {
    if (part !== undefined) {
      const refused = await replaceInField(tabId, run, part, value, writeGuard);

      if (refused) throw new FillRefused(refused);

      return { typing: "keyboard" } as T & { typing: "keyboard" };
    }
    const started = Date.now();
    const typed = await typeIntoField(tabId, run, value, writeGuard).catch(error => {
      if (error instanceof TypingInterrupted) throw error;
      return { grade: null, fallback: { beforeLen: -1, beforeHash: 0 } };
    });
    const log = (typing: string) => console.info("[fill-typing]", JSON.stringify({ ms: Date.now() - started, typing }));

    if (typed === "skip") return await legacy();

    if (!typed.fallback) { log("keyboard"); return { typing: "keyboard" } as T & { typing: "keyboard" }; }
    const out = await legacy();
    const typing = written(await grade(run, value, typed.fallback.beforeLen, typed.fallback.beforeHash)) ? "fallback" as const : "failed" as const;
    log(typing);

    return { ...out, typing };
  };

  return withEffectLease(tabId, () => withKeyboardLease(tabId, () => focusRect
    ? withPointerLease(tabId, Math.round(focusRect.x + focusRect.width / 2), Math.round(focusRect.y + focusRect.height / 2), execute)
    : execute()));
}

async function readCopy({ from, copyRange, tabId }: { from?: FillSource; copyRange?: CopyTextRange; tabId?: number }, sessionId: string): Promise<{ text: string; ranges: { range?: CopyTextRange; requestedRange?: CopyTextRange }; early?: true } | undefined> {
  if (from !== undefined && (typeof from !== "object" || from === null || typeof from.target !== "string" || !from.target.trim() || (from.tabId !== undefined && !Number.isSafeInteger(from.tabId)))) {
    throw new Error("fill 的 from 要写成 {target, tabId?}：target 是文字所在元素的 @ref 或 CSS；填写未执行。");
  }

  const range = from?.range === undefined ? undefined : parseCopyTextRange(from.range);
  const requestedRange = copyRange === undefined ? undefined : parseCopyTextRange(copyRange);

  if (range === null || requestedRange === null) {
    throw new Error("复制范围无效：range 要写成 {unit: 'sentence' | 'paragraph', first, count}；first 是非零安全整数且绝对值不超过 10000，count 是 1–1000 的安全整数；填写未执行。");
  }

  if (!from) {
    if (requestedRange) throw new Error("本次需要按指定句或段原样复制，请用 from 指定页面文字来源和正确的 range；填写未执行。");

    return undefined;
  }

  const { text: source, early } = await readFillSource({ tabId: from.tabId ?? tabId, target: from.target }, sessionId);
  const text = range ? selectCopyText(source, range) : source;

  if (requestedRange) {
    const { unit, first, count } = requestedRange, unitName = unit === "sentence" ? "句" : "段", selected = copyUnitCount(text, unit);

    if (selected !== count) throw new Error(`用户要求复制 ${count} ${unitName}，当前来源选区有 ${selected} ${unitName}。请指定正确的 from.range；填写未执行。`);
    const total = copyUnitCount(source, unit), start = first > 0 ? first - 1 : total + first;

    if (start >= 0 && start + count <= total && text !== selectCopyText(source, requestedRange)) throw new Error("当前来源选区与用户指定的句或段不一致，请指定正确的 from.range；填写未执行。");
  }

  return { text, ranges: { ...(range ? { range } : {}), ...(requestedRange ? { requestedRange } : {}) }, ...(early ? { early } : {}) };
}

type CopyParams = { tabId?: number; expectedDocumentId?: string; target: string; from?: FillSource; copyRange?: CopyTextRange; submit?: boolean };

async function prepareTransfer(params: CopyParams, sessionId: string, voice?: SendGuard) {
  if (!params.from) return {params, copy: await readCopy(params,sessionId)};
  const dest = await resolveReadableTab(params.tabId, sessionId);
  if (dest.id == null) throw Error("无法确认填写页面，没有填写。");
  const destinationId = dest.id;
  const sourceId = params.from.tabId ?? destinationId;
  const fixed = {...params,tabId:destinationId};
  if (sourceId === destinationId) return {params:fixed,copy:await readCopy(fixed,sessionId)};
  const copy = await readCopy(fixed,sessionId);
  if (!copy) throw Error("没有读取到来源内容，未填写。");
  assertTransferable(copy.text);
  if (!voice) return {params:fixed,copy};

  const [originalSource, originalTarget] = await Promise.all([readCurrentDocument(sourceId),readCurrentDocument(destinationId)]);
  if (!originalSource || !originalTarget) throw Error("无法核实来源和目标，未填写。");
  const fromOrigin = new URL(originalSource.url).origin;
  if (fromOrigin !== "null" && fromOrigin === new URL(originalTarget.url).origin) {
    if (params.expectedDocumentId && params.expectedDocumentId !== originalTarget.documentId) throw Error("原页面已变化，未填写。");
    return {params:{...fixed,expectedDocumentId:originalTarget.documentId},copy};
  }

  const inspect = async () => {
    const [source, target, identity] = await Promise.all([
      readCurrentDocument(sourceId), readCurrentDocument(destinationId),
      copyTargetIdentity({tabId:destinationId,target:params.target},sessionId,true),
    ]);
    if (!source || !target || !identity || identity.documentId !== target.documentId) throw Error("无法确认跨页填写目标，未填写。");
    const origin = new URL(source.url), destination = new URL(target.url);
    if (!origin.host || !destination.host) throw Error("无法确认跨页站点，未填写。");
    return {source,target,identity,origin,destination};
  };

  const initial = await inspect();
  if (params.expectedDocumentId && params.expectedDocumentId !== initial.target.documentId) throw Error("原目标页面已变化，未填写。");
  if (originalSource.documentId !== initial.source.documentId || originalTarget.documentId !== initial.target.documentId) throw Error("确认前页面已变化，未填写。");
  const details = async () => {
    const {source,target,identity,origin,destination} = await inspect();
    const field = await readPageField(destinationId,{backendNodeId:identity.backendNodeId},0);
    const fresh = await readCopy(fixed,sessionId);
    if (!field || field.sensitive || !fresh || fresh.text !== copy.text || initial.source.documentId !== source.documentId ||
        initial.target.documentId !== target.documentId || initial.identity.backendNodeId !== identity.backendNodeId) {
      throw Error("来源或填写位置已变化，未填写。");
    }
    const label = redactCredentialText(field.name || "目标输入框").slice(0,80);
    return {
      label, host:destination.host, recipient:origin.host, content:[...copy.text].length + " 个字符",
      binding:await textSha256(JSON.stringify([identity,source.documentId,source.url,target.url,label,copy.text])),
    };
  };
  await confirmPageTransfer(destinationId,voice,details);
  // SAFETY: Consent is for a single, identified field. It does not also allow submitting the form.
  return { params:{...fixed,submit:false,expectedDocumentId:initial.target.documentId}, copy, approvedTarget:initial.identity, voice };
}

export async function fill(
  params: { target: string; value?: string; replace?: string; from?: FillSource; copyRange?: CopyTextRange; tabId?: number; expectedDocumentId?:string; expectedBackendNodeId?:number; memory?: ToolContract["fill"]["params"]["memory"]; submit?: boolean; blur?: boolean },
  sessionId: string = LEAD_SESSION_ID,
  beforeDispatch?: DispatchGuard | GuardPair,
  toolCallId?: string,
  voiceGuard?: SendGuard,
): Promise<ToolContract["fill"]["data"]> {
  const hasValue = typeof params.value === "string";

  if (hasValue === (params.from !== undefined)) {
    throw notExecuted(new Error(hasValue ? "fill 的 value 和 from 只能给一个：要写自己的文字给 value，要原样搬页面上已有的文字给 from；填写未执行。" : "fill 需要 value（要写的文字）或 from（文字所在的元素）其中一个；填写未执行。"));
  }

  if (params.replace !== undefined && (!params.replace || !hasValue)) throw notExecuted(new Error("fill 的 replace 是框里现有的一段原文，要和 value（换成的新字）一起给；填写未执行。"));

  const transfer = await prepareTransfer(params, sessionId, voiceGuard).catch((error: unknown) => { throw notExecuted(error); });
  params = { ...params, ...transfer.params };
  const {copy} = transfer;
  const value = copy?.text ?? params.value!;
  const { copiedTarget, ...written } = await withAppeared(params.tabId, sessionId, () => fillField({ ...params, value, ...(copy ? { readbackMax: value.length + 1 } : {}) }, sessionId, beforeDispatch, toolCallId, transfer.approvedTarget, transfer.voice));
  const copyProof = copy && copiedTarget ? { ...copiedTarget, sha256: await textSha256(value), chars: [...value].length, ...copy.ranges } : undefined;
  const data = copy ? { ...written, source: { ...sourceSummary(value), ...(copy.early ? { early: true as const } : {}) }, ...(copyProof ? { copyProof } : {}), ...(written.readback ? { readback: withoutText(written.readback) } : {}) } : written;

  const { id: filledTab } = await resolveWorkingTab(params.tabId, sessionId);
  if (filledTab !== undefined) rememberFilled(data.readback, sessionId, filledTab, params.replace === undefined ? value : data.readback?.observed ?? "", params.target);

  if (params.replace !== undefined && data.readback) data.readback = data.readback.match === "same" ? withoutText(data.readback) : { ...data.readback, observed: data.readback.observed?.slice(0, FIELD_READBACK_MAX) };
  const failed = data.typing === "failed" || data.readback?.match === "not_held" || data.readback?.match === "different";

  if (params.blur && !failed) {
    const blurTabId = params.tabId ?? (await resolveWorkingTab(undefined, sessionId)).id;
    if (blurTabId != null) {
      await sendCommand(blurTabId, "Runtime.evaluate", {
        expression: "(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); return true; })()",
      }).catch(() => {});
    }
  }

  if (!params.submit) return data;

  return { ...data, submit: failed ? { refused: "这一栏没写进去，没有回车。" } : copy?.early ? { refused: "来源网页还没加载完，复制到的可能是临时文字，所以没有回车。重新读一遍来源，确认内容对了再提交。" } : await submitAfterFill(params, sessionId, beforeDispatch) };
}

export function savedFieldId(target?: string) {
  const parsed = parseTarget(target);
  if (parsed?.kind !== "loc" && parsed?.kind !== "css") return undefined;
  return /^(?:css:)?#([\w-]+)$/.exec(parsed.sel)?.[1];
}

type SavedField = { tabId: number; name: string; value: string; fieldId?: string; slot?: string };
const filledFields = new Map<string, SavedField[]>();
type FieldKey = Pick<SavedField, "name" | "fieldId" | "slot">;

export function sameSavedField(first: FieldKey, second: FieldKey): boolean {
  if (first.fieldId && second.fieldId) return first.fieldId === second.fieldId;
  return first.name === second.name && first.slot === second.slot;
}

function rememberFilled(readback: FieldReadback | undefined, sessionId: string, tabId: number, value: string, target?: string): void {
  if (!readback?.name) return;
  const fieldId = savedFieldId(target);
  const slot = readback.slot;
  const filled = filledFields.get(sessionId) ?? [];
  const here = filled.filter(field => field.tabId === tabId && !sameSavedField(field, {name: readback.name, fieldId, slot}));
  if (!readback.sensitive && readback.match === "same" && value) here.push({ tabId, name: readback.name, value, fieldId, slot });
  filledFields.set(sessionId, [...filled.filter(field => field.tabId !== tabId), ...here.slice(-20)].slice(-200));
}

export function changedFieldsInPage(wanted: SavedField[]): string[] {
  const controls = [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input:not([type=password]):not([type=hidden]), textarea")];
  return wanted.flatMap(({ name, value, fieldId, slot }) => {
    const matching = controls.filter(el => (!fieldId || el.id === fieldId) &&
      [el.getAttribute("aria-label"), el.labels?.[0]?.innerText, el.placeholder].some(label => label?.trim() === name));
    if (fieldId || !slot) return matching.length === 1 && matching[0]!.value !== value ? [name] : [];
    // WHY: Slot ordinals restart in each form. Ambiguous matches cannot prove that a save failed.
    const positions = new Map<HTMLFormElement | null, number>();
    const exact = matching.filter(el => {
      const kind = el.tagName.toLowerCase();
      if (!slot.startsWith(kind + ":")) return false;
      const n = positions.get(el.form) ?? 0;
      positions.set(el.form,n+1);
      return slot === kind + ":" + name + "#" + n;
    });
    return exact.length === 1 && exact[0]!.value !== value ? [name] : [];
  });
}

async function noteFieldsNotSaved(tabId: number, sessionId: string, effect: EffectReport, awaitPage: boolean): Promise<void> {
  const filled = filledFields.get(sessionId) ?? [], fields = filled.filter(field => field.tabId === tabId);
  if ((awaitPage || fields.length) && effect.arrived?.readiness !== "timeout") await waitForQuietDom(tabId);
  if (!fields.length) return;
  filledFields.set(sessionId, filled.filter(field => field.tabId !== tabId));
  const changed = await callDom(tabId, changedFieldsInPage, [fields]).catch(() => [] as string[]);
  // WHY: 网站可能显示“保存成功”却没存上。新页面同名栏里不是刚填的值是确凿事实；不回显旧值，它可能是用户的隐私。
  if (changed.length) effect.alerts.push(`after this page change, the field(s) ${changed.map(name => JSON.stringify(name)).join(", ")} ${UNSAVED_FIELDS_ALERT}, so the change may not have been saved; do not report it as saved unless you confirm it where the result shows`);
}

const SOURCE_EDGE_CHARS = 20;

function sourceSummary(text: string): NonNullable<ToolContract["fill"]["data"]["source"]> {
  const chars = [...text];

  return { chars: chars.length, head: chars.slice(0, SOURCE_EDGE_CHARS).join(""), tail: chars.length > SOURCE_EDGE_CHARS * 2 ? chars.slice(-SOURCE_EDGE_CHARS).join("") : chars.slice(SOURCE_EDGE_CHARS).join("") };
}

function withoutText(readback: FieldReadback): FieldReadback {
  const { requested: _requested, observed: _observed, ...rest } = readback;

  return rest;
}

async function submitAfterFill(params: { target: string; tabId?: number }, sessionId: string, beforeDispatch?: DispatchGuard | GuardPair): Promise<NonNullable<ToolContract["fill"]["data"]["submit"]>> {
  try {
    const tab = await resolveWorkingTab(params.tabId, sessionId);
    const tabId = tab.id!;
    const backendNodeId = axBackendNodeFor(tabId, parseRef(params.target));
    const readProbe = async () => backendNodeId !== undefined
      ? await readOnBackendNode<ReturnType<typeof submitProbeInPage>>(tabId, backendNodeId, `function() { return (${submitProbeInPage.toString()}).call(this, null); }`)
      : await ensureDomOps(tabId).then(() => readDom(tabId, submitProbeInPage as (t: string) => ReturnType<typeof submitProbeInPage>, [params.target]));

    const probe = await readProbe();
    if (!probe) return { refused: "读不到这个框，没有回车。" };

    if ("refused" in probe) return probe;
    const risky = probe.labels.find(label => isSendLabel(label) || isPayLabel(label));

    if (risky) return { refused: `这个框旁边有「${risky.slice(0, 12)}」，回车可能直接发出去或付款：已填好，没有回车。要做这一步请点那个按钮，会先问用户。` };
    const found = await readKeyEffect(tabId, true, "").catch(() => undefined);

    if (!found) return { refused: "无法核对回车会触发什么：已填好，没有回车。要做这一步请点对应的按钮。" };
    if (found.effect.send || found.effect.pay.some(isPayLabel)) return { refused: "回车可能直接发出去或付款：已填好，没有回车。要做这一步请点对应的按钮，会先问用户。" };
    if (found.commit) return { refused: `回车会触发「${found.commit.label.slice(0, 12)}」：已填好，没有回车。要做这一步请点那个按钮，会先问用户。` };
    let pressed: Awaited<ReturnType<typeof pressKey>>;

    try {
      pressed = await pressKey({ key: "Enter", tabId }, sessionId, beforeDispatch, async () => {
        const last = await readProbe();
        if (!last || "refused" in last || last.labels.some(label => isSendLabel(label) || isPayLabel(label))) {
          throw new FillRefused("焦点或表单内容变了，已填好，没有回车。");
        }
      });
    } catch (error) {
      if (error && typeof error === "object" && "executionFact" in error && error.executionFact === "not_executed") throw error;
      return { uncertain: `回车可能已经送到页面，结果不确定（${oneLine(error)}）。先看页面，不要再按一次。` };
    }

    return pressed.pressed ? { pressed: true, ...(pressed.singleLineInput ? {singleLineInput:true} : {}), ...(pressed.effect ? { effect: pressed.effect } : {}), ...(pressed.appeared ? { appeared: pressed.appeared } : {}), ...(pressed.dialog ? { dialog: pressed.dialog } : {}) } : { pressed: false, dialog: pressed.dialog };
  } catch (error) {
    return { refused: `没能按回车（${oneLine(error)}）：已填好，没有回车。` };
  }
}

async function withAppeared<T extends object>(tabIdParam: number | undefined, sessionId: string, act: () => Promise<T>): Promise<T & { appeared?: PageAppeared }> {
  const started = Date.now();
  const tabId = (await resolveWorkingTab(tabIdParam, sessionId).catch(() => null))?.id;
  const token = tabId == null ? null : await beginWatch(tabId);
  const beginMs = Date.now() - started;
  let data: T;

  try {
    data = await act();
  } catch (error) {
    if (tabId != null && token) endWatch(tabId, token);
    throw error;
  }

  if (tabId == null || !token) return data;
  const appeared = await watchChangesAfter(tabId, sessionId, token, beginMs);

  return appeared ? { ...data, appeared } : data;
}

async function wholeAfter(tabId: number, where: { backendNodeId: number } | { target: string }, { value, replace }: { value: string; replace?: string }): Promise<string> {
  if (replace === undefined) return value;
  const now = (await readPageField(tabId, where, Number.MAX_SAFE_INTEGER))?.value ?? "", plain = (text: string) => text.replace(/\xa0/g, " "), at = plain(now).indexOf(plain(replace));

  return at < 0 ? now : now.slice(0, at) + value + now.slice(at + replace.length);
}

async function fillField(
  params: { target: string; value: string; replace?: string; tabId?: number; expectedDocumentId?:string; expectedBackendNodeId?:number; memory?: ToolContract["fill"]["params"]["memory"];  readbackMax?: number },
  sessionId: string,
  beforeDispatch?: DispatchGuard | GuardPair,
  toolCallId?: string,
  approvedTarget?: NonNullable<Awaited<ReturnType<typeof copyTargetIdentity>>>,
  voiceGuard?: SendGuard,
): Promise<ToolContract["fill"]["data"] & { copiedTarget?: Awaited<ReturnType<typeof copyTargetIdentity>> }> {
  const readGuard = readGuardOf(beforeDispatch);
  const writeGuard = writeGuardOf(beforeDispatch);
  const tab = await resolveWorkingTab(params.tabId, sessionId);

  if (tab.id == null) throw notExecuted(new Error("工作标签页无效"));

  if(params.expectedDocumentId) {
    try { await assertSameDocument(tab.id,params.expectedDocumentId); }
    catch(error) { throw notExecuted(error); }
  }

  await assertObservedDocument(tab.id, sessionId, [params.target]);
  await assertWriteAllowedByActivity(sessionId, tab.id, tab.url);
  const tabId = tab.id;
  const cid = cursorId(sessionId);
  await readGuard?.();

  const refound = params.expectedBackendNodeId === undefined && await refindDetachedRef(tabId, params.target);
  const ref = parseRef(params.target);
  const backendNodeId = approvedTarget?.backendNodeId ?? axBackendNodeFor(tabId, ref);

  if(params.expectedBackendNodeId!==undefined && backendNodeId!==params.expectedBackendNodeId) {
    throw notExecuted(new Error('原 AX 对象身份无法核对，填写未执行。'));
  }

  const copiedTarget = async () => {
    if (params.readbackMax === undefined) return undefined;
    const identity = await copyTargetIdentity({ tabId, target: params.target }, sessionId).catch(() => null);
    return identity && (backendNodeId === undefined || identity.backendNodeId === backendNodeId) ? identity : null;
  };

  let targetRect: DomRect | undefined;

  if (backendNodeId !== undefined) {
    try {
      targetRect = await rectOfBackendNode(tabId, backendNodeId, false, readGuard, true);
    } catch (e) {
      if (approvedTarget || params.expectedBackendNodeId!==undefined || !isDebuggerUnavailable(e)) {
        if (isGuardStopError(e)) throw e;
        throw notExecuted(new Error(`ref @${ref} 填充失败（${oneLine(e)}）${await hiddenFieldHint(tabId, { backendNodeId })}`));
      }
    }
  }

  if (!targetRect) {
    try {
      await ensureDomOps(tabId, readGuard);

      const res = await readDom(
        tabId,
        readDomTargetRect,
        [params.target], undefined, readGuard,
      );

      if (res?.ok && res.rect && typeof res.rect.x === "number") {
        targetRect = res.rect;
      } else if (backendNodeId === undefined) {
        throw notExecuted(new Error(res?.ok === false ? res.error + await hiddenFieldHint(tabId, { target: params.target }) : `未找到目标元素：${params.target}`));
      }
    } catch (e) {
      if (backendNodeId === undefined) {
        throw notExecuted(e);
      }
    }
  }

  const recordFieldTrail = async () => {
    if (targetRect) await recordCursorTrail(tabId, sessionId, Math.round(targetRect.x + targetRect.width / 2), Math.round(targetRect.y + targetRect.height / 2), false);
  };
  const actionId = await beginCursorAction(tabId, cid, "fill", params.target);

  try {
    if (targetRect) {
      await cursorMove(tabId, Math.round(targetRect.x + targetRect.width / 2), Math.round(targetRect.y + targetRect.height / 2), cid);
    }

    if (voiceGuard) await recheckConfirmedSend(voiceGuard);
    if(params.expectedDocumentId) {
      try { await assertSameDocument(tabId,params.expectedDocumentId); }
      catch(error) { throw notExecuted(error); }
    }

    if (backendNodeId !== undefined) {
      try {
        await readGuard?.();
        await assertFieldCasAllowed(sessionId, tabId, tab.url, { backendNodeId }, readGuard);
        const whole = await wholeAfter(tabId, { backendNodeId }, params);
        const undo = await trackWrite(sessionId, tabId, { backendNodeId }, true, { value: whole });
        const run: PageRun = (fn, args) => readOnBackendNode(tabId, backendNodeId, `function(...a) { return (${fn.toString()}).call(this, null, ...a); }`, args, undefined, params.expectedDocumentId, readGuard);
        const { range, select, typing } = await writeField(tabId, run, () => fillBackendNode(tabId, backendNodeId, params.value, params.expectedDocumentId, beforeDispatch), params.value, beforeDispatch, targetRect, params.replace);
        await undo.done();

        await recordFieldTrail();

        await endCursorAction(tabId, cid, actionId, "done");

        if (params.memory) await markMemoryField(tabId, params.memory, backendNodeId, params.target);

        const filled = { ...filledResult(range, await finalizeFieldWrite(sessionId, tabId, tab.url, { backendNodeId }, whole, "replace", params.replace === undefined ? params.readbackMax : whole.length + 1), select), ...(typing === "failed" ? { typing } : {}) };
        rememberActionTarget(tabId, params.target, filled.readback?.name || "输入框", toolCallId, tab.url);

        return { ...filled, ...(refound ? { refound } : {}), copiedTarget: await copiedTarget() };
      } catch (e) {
        if (approvedTarget || params.expectedBackendNodeId!==undefined || !isDebuggerUnavailable(e)) {
          if (e && typeof e === "object" && "executionFact" in e && (e as { executionFact?: unknown }).executionFact === "not_executed") throw e;
          const reason = `ref @${ref} 填充失败（${oneLine(e)}）`;

          throw e instanceof FillRefused ? new FillRefused(reason) : new Error(reason);
        }
      }
    }

    await ensureDomOps(tabId, readGuard);
    await assertFieldCasAllowed(sessionId, tabId, tab.url, { target: params.target }, readGuard);
    const whole = await wholeAfter(tabId, { target: params.target }, params);
    const undo = await trackWrite(sessionId, tabId, { target: params.target }, true, { value: whole });

    await readGuard?.();
    const run: PageRun = (fn, args) => readDom(tabId, fn as (...a: unknown[]) => unknown, [params.target, ...args], params.expectedDocumentId, readGuard) as never;
    const filled = await writeField(tabId, run, () => callDomOp<Written>(tabId, "fill", [params.target, params.value], params.expectedDocumentId, writeGuard ?? readGuard).then(out => {
      if ("refused" in out) throw new FillRefused(out.refused);

      return out;
    }), params.value, beforeDispatch, targetRect, params.replace);
    await undo.done();

    await recordFieldTrail();

    await endCursorAction(tabId, cid, actionId, "done");

    if (params.memory) await markMemoryField(tabId, params.memory, undefined, params.target);

    const readback = await finalizeFieldWrite(sessionId, tabId, tab.url, { target: params.target }, whole, "replace", params.replace === undefined ? params.readbackMax : whole.length + 1);
    rememberActionTarget(tabId, params.target, readback.name || "输入框", toolCallId, tab.url);

    return { ...filledResult(filled.range, readback, "select" in filled && filled.select === true), ...(filled.typing === "failed" ? { typing: filled.typing } : {}), copiedTarget: await copiedTarget() };
  } catch (error) {
    await endCursorAction(tabId, cid, actionId, error instanceof FillRefused || (error as { executionFact?: string })?.executionFact === "not_executed" ? "failed" : "unknown");
    throw error;
  }
}

export async function selectOption(
  params: Parameters<typeof selectOptions>[0],
  sessionId: string = LEAD_SESSION_ID,
  beforeDispatch?: DispatchGuard | GuardPair,
): Promise<{ selected: string[]; labels: string[]; refound?: true; appeared?: PageAppeared }> {
  return await withAppeared(params.tabId, sessionId, () => selectOptions(params, sessionId, beforeDispatch));
}

async function selectOptions(
  params: {
    target: string;
    values: OptionSpec | OptionSpec[];
    tabId?: number;
    expectedDocumentId?: string;
    expectedBackendNodeId?: number;
  },
  sessionId: string,
  beforeDispatch?: DispatchGuard | GuardPair,
): Promise<{ selected: string[]; labels: string[]; refound?: true }> {
  const readGuard = readGuardOf(beforeDispatch);
  const writeGuard = writeGuardOf(beforeDispatch);
  const tab = await resolveWorkingTab(params.tabId, sessionId);

  if (tab.id == null) throw notExecuted(new Error("工作标签页无效"));

  if (params.expectedDocumentId) {
    try {
      await assertSameDocument(tab.id, params.expectedDocumentId);
    } catch (error) {
      throw notExecuted(error);
    }
  }

  await assertObservedDocument(tab.id, sessionId, [params.target]);
  await assertWriteAllowedByActivity(sessionId, tab.id, tab.url);
  const tabId = tab.id;
  await readGuard?.();

  const refound = params.expectedBackendNodeId === undefined && await refindDetachedRef(tabId, params.target);
  const ref = parseRef(params.target);
  const backendNodeId = axBackendNodeFor(tabId, ref);

  if (params.expectedBackendNodeId !== undefined && backendNodeId !== params.expectedBackendNodeId) {
    throw notExecuted(new Error("原 AX 对象身份无法核对，选择未执行。"));
  }

  if (backendNodeId !== undefined) {
    try {
      await readGuard?.();
      await assertFieldCasAllowed(sessionId, tabId, tab.url, { backendNodeId }, readGuard);
      const undo = await trackWrite(sessionId, tabId, { backendNodeId }, true);
      const result = await withEffectLease(tabId, () => mutateOnBackendNode<ReturnType<typeof chooseOptions>>(
        tabId,
        backendNodeId,
        `function(values) { return (${chooseOptions.toString()})(this, values); }`,
        [params.values],
        undefined,
        params.expectedDocumentId, writeGuard ?? readGuard,
      ));

      if ("refused" in result) throw new FillRefused(result.refused);
      await undo.done();
      await finalizeFieldWrite(sessionId, tabId, tab.url, { backendNodeId }, result.labels.join(", "), "replace");

      return refound ? { ...result, refound } : result;
    } catch (e) {
      if (params.expectedBackendNodeId !== undefined || !isDebuggerUnavailable(e)) {
        if (e && typeof e === "object" && "executionFact" in e && (e as { executionFact?: unknown }).executionFact === "not_executed") throw e;
        throw new Error(`ref @${ref} selectOption 失败（${oneLine(e)}）`);
      }
    }
  }

  await ensureDomOps(tabId, readGuard);
  await assertFieldCasAllowed(sessionId, tabId, tab.url, { target: params.target }, readGuard);
  const undo = await trackWrite(sessionId, tabId, { target: params.target }, true);

  await readGuard?.();
  const selected = await withEffectLease(tabId, () => callDomOp<ReturnType<typeof chooseOptions>>(
    tabId,
    "selectOption",
    [params.target, params.values],
    params.expectedDocumentId,
    writeGuard ?? readGuard,
  ));
  if ("refused" in selected) throw new FillRefused(selected.refused);
  await undo.done();
  await finalizeFieldWrite(sessionId, tabId, tab.url, { target: params.target }, selected.labels.join(", "), "replace");

  return selected;
}

type UploadOutcome = ToolContract["upload_file"]["data"] | { refused: string };

function putFilesInPage(where: Element | string | null, files: ToolContract["upload_file"]["params"]["files"]): UploadOutcome {
  const isFileInput = (el: Element | null | undefined): el is HTMLInputElement => el?.tagName === "INPUT" && (el as HTMLInputElement).type === "file";

  const fileInputsIn = (root: ParentNode): HTMLInputElement[] => [...root.querySelectorAll("*")].flatMap(el =>
    [...(isFileInput(el) ? [el] : []), ...(el.shadowRoot ? fileInputsIn(el.shadowRoot) : [])]);

  let input: HTMLInputElement | undefined;

  if (where === null) {
    const found = fileInputsIn(document);
    const [only] = found;

    const locator = (el: HTMLInputElement) => el.id ? `#${CSS.escape(el.id)}` : el.name ? `input[type=file][name="${el.name}"]` : el.classList.length ? `input[type=file].${[...el.classList].map(c => CSS.escape(c)).join(".")}` : "input[type=file]（无 id/name/class）";

    if (found.length !== 1 || !only) return { refused: found.length === 0 ? "页面上没有文件选择框（input type=file），操作未执行。" : `页面上有 ${found.length} 个文件选择框，请用 target 指定其中一个，操作未执行。候选：${found.slice(0, 6).map(locator).join("、")}` };
    input = only;
  } else {
    const el = typeof where === "string" ? window.__sideagent?.dom?.resolve(where) ?? null : where;

    if (!el) return { refused: "找不到目标元素，操作未执行。请重新 snapshot 后再定位。" };
    const control = el.tagName === "LABEL" ? (el as HTMLLabelElement).control : null;
    const inside = fileInputsIn(el);
    input = isFileInput(el) ? el : isFileInput(control) ? control : inside.length === 1 ? inside[0] : undefined;

    if (!input) return { refused: inside.length > 1 ? `目标里有 ${inside.length} 个文件选择框，请指定其中一个，操作未执行。` : "目标不是文件选择框（input type=file），也不包含文件选择框，操作未执行。" };
  }

  if (input.disabled) return { refused: "文件选择框已禁用，操作未执行。" };

  if (files.length > 1 && !input.multiple) return { refused: `这个文件选择框一次只收一个文件，给了 ${files.length} 个，操作未执行。` };
  const transfer = new DataTransfer();

  for (const file of files) {
    const body = file.base64 !== undefined ? Uint8Array.from(atob(file.base64), c => c.charCodeAt(0)) : file.text ?? "";
    transfer.items.add(new File([body], file.name, { type: file.type }));
  }

  input.files = transfer.files;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));

  return { files: [...(input.files ?? [])].map(f => ({ name: f.name, size: f.size, type: f.type })) };
}

export async function uploadFile(
  params: ToolContract["upload_file"]["params"],
  sessionId: string = LEAD_SESSION_ID,
  beforeDispatch?: DispatchGuard | GuardPair,
): Promise<ToolContract["upload_file"]["data"]> {
  if (!Array.isArray(params.files) || params.files.length < 1 || params.files.length > 8 || params.files.some(file =>
    !file || typeof file !== "object" || typeof file.name !== "string" || !file.name.trim() || typeof file.type !== "string"
    || (typeof file.text === "string") === (typeof file.base64 === "string"))) {
    throw notExecuted(new Error("没有收到有效的文件原件，上传未执行。"));
  }
  const readGuard = readGuardOf(beforeDispatch);
  const writeGuard = writeGuardOf(beforeDispatch);
  const tab = await resolveWorkingTab(params.tabId, sessionId);

  if (tab.id == null) throw notExecuted(new Error("工作标签页无效"));
  const tabId = tab.id;
  await assertObservedDocument(tabId, sessionId, [params.target]);
  await assertWriteAllowedByActivity(sessionId, tabId, tab.url);
  await readGuard?.();

  const target = params.target ?? null;
  const backendNodeId = target === null ? undefined : axBackendNodeFor(tabId, parseRef(target));
  let outcome: UploadOutcome;

  if (backendNodeId !== undefined) {
    outcome = await withEffectLease(tabId, () => mutateOnBackendNode<UploadOutcome>(tabId, backendNodeId,
      `function(files) { return (${putFilesInPage.toString()})(this, files); }`, [params.files], undefined, undefined, writeGuard ?? readGuard));
  } else {
    if (target !== null) await ensureDomOps(tabId, readGuard);
    outcome = await withEffectLease(tabId, () => callDom(tabId, putFilesInPage, [target, params.files], undefined, writeGuard ?? readGuard));
  }

  if ("refused" in outcome) throw new FillRefused(outcome.refused);

  return outcome;
}

export async function typeText(
  params: { text: string; tabId?: number; },
  sessionId: string = LEAD_SESSION_ID,
  beforeDispatch?: DispatchGuard | GuardPair,
  toolCallId?: string,
): Promise<ToolContract["type_text"]["data"]> {
  const readGuard = readGuardOf(beforeDispatch);
  const writeGuard = writeGuardOf(beforeDispatch);
  const tab = await resolveWorkingTab(params.tabId, sessionId);

  if (tab.id == null) throw notExecuted(new Error("工作标签页无效"));
  await assertWriteAllowedByActivity(sessionId, tab.id, tab.url);
  await readGuard?.();
  await assertFieldCasAllowed(sessionId, tab.id, tab.url, { target: null }, readGuard);
  const undo = await trackWrite(sessionId, tab.id, { focused: true }, true);
  await readDom(tab.id, function prepareEditableCaret() {
    let active = document.activeElement as HTMLElement | null;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement as HTMLElement;
    if (!active || !active.isContentEditable) return null;
    const sel = active.ownerDocument.getSelection();
    if (!sel) return null;
    if (sel.rangeCount === 0 || (sel.isCollapsed && sel.anchorNode === active && sel.anchorOffset === 0 && (active.textContent?.length ?? 0) > 0)) {
      const range = active.ownerDocument.createRange();
      range.selectNodeContents(active);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    return (active.innerText ?? "").replace(/\n$/, "");
  }, [], undefined, readGuard).catch(() => null);
  const tabId = tab.id;
  await withEffectLease(tabId, () => withKeyboardLease(tabId, () => sendCommand(tabId, "Input.insertText", { text: params.text }, writeGuard ?? readGuard)));
  await undo.done();
  const readback = await finalizeFieldWrite(sessionId, tabId, tab.url, { target: null }, params.text, "insert");
  rememberActionTarget(tabId, "", readback.name, toolCallId, tab.url);

  return { typed: true, readback };
}

const FOCUSED_JS = "(() => { let el = document.activeElement; while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement; return el; })()";

interface FocusedPage { embedded: boolean; read<T>(expression: string): Promise<T | undefined> }

async function focusedPage(tabId: number, topContext: number): Promise<FocusedPage> {
  type Evaluated = { result?: { value?: unknown; objectId?: string }; exceptionDetails?: unknown };
  let sessionId: string | undefined;
  let contextId = topContext;

  for (let depth = 0; depth < 8; depth += 1) {
    const [session, context] = [sessionId, contextId];
    const command = <T>(method: string, params: Record<string, unknown>) => session ? sendChildCommand<T>(tabId, session, method, params) : sendCommand<T>(tabId, method, params);
    const active = (await command<Evaluated>("Runtime.evaluate", { expression: FOCUSED_JS, contextId: context })).result?.objectId;
    const node = active ? (await command<{ node?: { nodeName?: string; frameId?: string } }>("DOM.describeNode", { objectId: active })).node : undefined;
    if (active) await command("Runtime.releaseObject", { objectId: active }).catch(() => undefined);

    if (!node?.frameId && !/^(IFRAME|FRAME)$/.test(node?.nodeName ?? "")) return {
      embedded: depth > 0,
      read: async <T>(expression: string) => {
        const out = await command<Evaluated>("Runtime.evaluate", { expression, contextId: context, returnByValue: true });
        if (out.exceptionDetails) throw new Error("页面没有给出结果");
        return out.result?.value as T | undefined;
      },
    };
    const world = { frameId: node?.frameId, worldName: "sideagent-trusted-read" };
    if (!node?.frameId) throw new Error("无法核对内嵌页面");
    const same = await command<{ executionContextId?: number }>("Page.createIsolatedWorld", world).catch(() => undefined);
    // WHY: a page from another site runs in its own process and answers only through its own session.
    if (!same?.executionContextId) sessionId = await childFrameSession(tabId, node.frameId);
    const next = same?.executionContextId ?? (await sendChildCommand<{ executionContextId?: number }>(tabId, sessionId!, "Page.createIsolatedWorld", world)).executionContextId;
    if (!next) throw new Error("无法核对内嵌页面");
    contextId = next;
  }
  throw new Error("无法核对内嵌页面");
}

async function readKeyEffect(tabId: number, enter: boolean, held: "" | "shift" | "other", press = ""): Promise<{ page: FocusedPage; effect: KeyEffect; commit: ReturnType<typeof commitOf>; same: boolean }> {
  try {
    const { page, effect, same } = await withIsolatedReadContext(tabId, async contextId => {
      const page = await focusedPage(tabId, contextId);
      const same = await page.read<boolean>(`(() => { const at = ${FOCUSED_JS}; const was = window.__sideagentKeyTarget; window.__sideagentKeyTarget = { press: ${JSON.stringify(press)}, at }; return was?.press === ${JSON.stringify(press)} && was.at === at; })()`);
      const effect = await page.read<KeyEffect>(`(${keyEffectInPage.toString()})(${enter}, ${JSON.stringify(held)}, ${JSON.stringify(OVERLAY_ATTR)}, ${sendLabelKind.toString()}, ${enterSendButtonInPage.toString()}, ${buttonPlaceInPage.toString()}, ${payNamesNearInPage.toString()}, ${unmarkedControlInPage.toString()})`);

      return { page, effect, same };
    });
    if (!effect || typeof effect.ownOverlay !== "boolean" || ![effect.pay, effect.acts].every(Array.isArray)) throw new Error("页面没有给出结果");

    return { page, effect, commit: commitOf(effect.acts, effect.place ?? undefined), same: same === true };
  } catch {
    throw notExecuted(new Error(`无法核对按${enter ? "回车" : "空格"}会触发什么，没有按；请点对应的按钮，或由用户自己操作。`));
  }
}

async function readKeySendDetails(page: FocusedPage): Promise<SendDetails & { unread?: boolean }> {
  try {
    const secret = JSON.stringify(SENSITIVE_FIELD_NAME.source);
    const v = await page.read<{ field: PageField | null; scope: string | null; recipient: string | null; rect: SendDetails["rect"] } | null>(`(() => { const el = window.__sideagentEnterTarget; if (!el?.isConnected) return null; const read = ${readFieldInPage.toString()}; const control = el.closest("button,[role=button],input[type=submit],input[type=button],a,[role*=menuitem]"); const r = control?.getBoundingClientRect(); const field = r ? (${findSendFieldInPage.toString()})(r.left + r.width / 2, r.top + r.height / 2) : el; return { field: field ? read.call(field, null, 1000000, ${secret}) : null, scope: (${snapshotSendScopeInPage.toString()})(el, read, ${secret}), recipient: (${readRecipientInPage.toString()})(null, null, 65536, el), rect: (${enterSendRectInPage.toString()})(el, ${sendLabelKind.toString()}, ${enterSendButtonInPage.toString()}) }; })()`);
    if (!v || typeof v.scope !== "string" || v.field?.sensitive || v.field?.truncated || (v.field && v.field.value === undefined) || (v.recipient?.length ?? 0) > 65536) return { binding: "unavailable", route: "enter" };
    const raw = v.field?.value ?? "";
    // WHY: the draft may stand in several boxes, or its button may be out of view; whatever is written beside it counts.
    const fields = JSON.parse(v.scope) as Array<{ value: { value?: string; select?: true }; checked: boolean | null; unread?: true }>;
    const beside = fields.flatMap(field => field.checked === null && !field.value.select && field.value.value?.trim() ? [field.value.value.trim()] : []);
    const text = (raw.trim() || beside.join(" ")).replace(/\s+/g, " ").trim();
    const binding = await textSha256(`${v.field ? "field" : "none"}\0${raw}\0${v.scope}\0${v.recipient ?? ""}`);
    return { binding, unread: fields.some(field => field.unread), ...(text ? { content: text.length > SEND_CONTENT_MAX ? `${text.slice(0, SEND_CONTENT_MAX)}…` : text } : {}), ...(v.recipient ? { recipient: v.recipient.length > 40 ? `${v.recipient.slice(0, 40)}…` : v.recipient } : {}), ...(v.rect && !page.embedded ? { rect: v.rect } : {}), route: "enter" };
  } catch { return { binding: "unavailable", route: "enter" }; }
}

async function confirmKeySend(tabId: number, page: FocusedPage, effect: KeyEffect, guard: SendGuard): Promise<boolean> {
  try {
    if (!effect.send) return false;
    await page.read(`(() => { window.__sideagentEnterTarget = ${FOCUSED_JS}; return true; })()`);
    const read = () => readKeySendDetails(page);

    if (effect.send === "with_draft") {
      const draft = await read();
      if (draft.binding === "unavailable" || (draft.unread && !draft.content)) throw notExecuted(new Error(`无法核对「${effect.label}」会不会把草稿发出去，没有按；请由用户自己操作，不要改用点击或脚本。`));
      if (!draft.content) return false;
    }
    const confirmed = await confirmSend(tabId, effect.label, guard, read);
    await page.read("(() => { window.__sideagentEnterTarget?.focus(); return true; })()").catch(() => undefined);
    if (confirmed) await recheckConfirmedSend(guard);
    return confirmed;
  } finally { await page.read("(() => { delete window.__sideagentEnterTarget; return true; })()").catch(() => undefined); }
}

export async function pressKeyGuarded(params: { key: string; tabId?: number }, sessionId: string, sendGuard: SendGuard, beforeDispatch?: DispatchGuard | GuardPair) {
  const info = resolveKey(params.key);
  const tab = await resolveWorkingTab(params.tabId, sessionId);
  if (tab.id != null) await assertWriteAllowedByActivity(sessionId, tab.id, tab.url);
  let confirmed = false;
  let sameTarget: (() => Promise<void>) | undefined;

  if (info && tab.id != null && (info.key === "Enter" || info.key === " ")) {
    const enter = info.key === "Enter";
    const tabId = tab.id;
    const held = !info.modifiers ? "" : info.modifiers === 8 ? "shift" : "other";
    const press = crypto.randomUUID();
    const first = await readKeyEffect(tabId, enter, held, press);
    const { page, effect, commit } = first;
    const outcome = (read: typeof first) => JSON.stringify([read.effect.ownOverlay, read.effect.pay.some(isPayLabel), read.commit?.kind ?? "", read.effect.send]);
    // WHY: the page can move the focus between the check and the press; the key must still go to the same control and set off the same thing. Words beside it, such as a countdown, may change meanwhile.
    sameTarget = async () => {
      const now = await readKeyEffect(tabId, enter, held, press);
      if (!now.same || outcome(now) !== outcome(first)) throw notExecuted(new Error("核对以后焦点或控件变了，没有按键；请重新查看页面。"));
    };

    if (effect.ownOverlay) throw notExecuted(new Error("焦点在助手自己画的确认按钮或状态条上，只能由用户来按，没有按键。请在回复里请用户确认。"));
    const pay = effect.pay.find(isPayLabel)?.slice(0, 40);

    if (pay) throw notExecuted(new Error(`焦点所在的表单里有「${pay}」，按${enter ? "回车" : "空格"}可能直接付款：没有按。要做别的事请点对应的按钮；付款按钮要用户自己点，点它会停下交给用户。`));
    // WHY: agreeing to a send beside it is not agreeing to what the key itself would do.
    const ownStep = commit && !sendLabelKind(commit.label);
    confirmed = !ownStep && await confirmKeySend(tab.id, page, effect, sendGuard);

    // WHY: Enter in a form is mostly meant to accept a date or a suggestion, so asking the user about submitting interrupts them for nothing; a step really meant is made by clicking its button, which asks.
    if (!confirmed && commit) throw notExecuted(new Error(`按${enter ? "回车" : "空格"}会触发「${commit.label.slice(0, 12)}」：没有按。只是要选中候选项或收起日历，就直接点，或按 Tab、Escape；真要做这一步请点那个按钮，会先问用户。`));
  }
  const result = await pressKey(params, sessionId, beforeDispatch, sameTarget);

  return Object.assign(result, confirmed ? { sendConfirmed: true as const } : {}) as typeof result & { sendConfirmed?: true };
}

function focusIsSingleLineInput(): boolean {
  const el = document.activeElement;
  return el instanceof HTMLInputElement && ["text", "search", "email", "url", "tel", "password", "number"].includes(el.type);
}

export async function pressKey(
  params: { key: string; tabId?: number },
  sessionId: string = LEAD_SESSION_ID,
  beforeDispatch?: DispatchGuard | GuardPair,
  verifyFocus?: () => Promise<void>,
): Promise<{ pressed: true; dialog?: OpenedDialog; effect?: EffectReport; appeared?: PageAppeared; singleLineInput?: true } | { pressed: false; dialog: OpenedDialog }> {
  const readGuard = readGuardOf(beforeDispatch);
  const writeGuard = writeGuardOf(beforeDispatch);
  const info = resolveKey(params.key);

  if (!info) throw notExecuted(new Error(`不支持的按键: ${params.key}`));
  const tab = await resolveWorkingTab(params.tabId, sessionId);

  if (tab.id == null) throw notExecuted(new Error("工作标签页无效"));
  await assertWriteAllowedByActivity(sessionId, tab.id, tab.url);
  await readGuard?.();

  const base = {
    key: info.key,
    code: info.code,
    windowsVirtualKeyCode: info.windowsVirtualKeyCode,
    modifiers: info.modifiers,
  };

  const rawKeyDown: KeyEventParams = { type: info.text === undefined ? "rawKeyDown" : "keyDown", ...base };

  if (info.code === "KeyA" && info.modifiers === 4 && navigator.platform.startsWith("Mac")) {
    rawKeyDown.commands = ["selectAll"];
  }

  if (info.code === "KeyV" && (info.modifiers & 6) !== 0) {
    rawKeyDown.commands = ["paste"];
  }

  if (info.text !== undefined) rawKeyDown.text = info.text;

  await readGuard?.();
  const keyboardTabId = tab.id;
  const dialogWatch = watchDialog(keyboardTabId);
  let interrupted = false;
  let nativeInputs = 0;

  const checkSequence = () => {
    if (interrupted) throw new FillRefused("原生弹窗中断了按键，剩余输入未派发。");
    (writeGuard ?? readGuard)?.checkNow?.();
  };

  const sequenceGuard = Object.assign(async () => {
    checkSequence();
    await (writeGuard ?? readGuard)?.();
    await verifyFocus?.();
    checkSequence();
  }, { kind: "write" as const, checkNow: checkSequence, noteEffect: () => {
    nativeInputs++;
    writeGuard?.noteEffect();
  }});

  const opened = dialogWatch.opened.then(dialog => {
    interrupted = true;

    return { dialog };
  });

  const effectToken = info.key === "Enter" ? await beginEffect(keyboardTabId) : null;
  const singleLine = effectToken
    ? (await sendCommand<{ result?: { value?: unknown } }>(keyboardTabId, "Runtime.evaluate", { expression: `(${focusIsSingleLineInput.toString()})()`, returnByValue: true }).catch(() => undefined))?.result?.value === true
    : false;

  const pressing = withEffectLease(keyboardTabId, () => withKeyboardLease(keyboardTabId, async () => {
    await sendCommand(keyboardTabId, "Input.dispatchKeyEvent", rawKeyDown, sequenceGuard);
    // WHY: A cancellation may invalidate further presses but must not strand a pressed key. Do not queue input behind a native dialog.
    const release = () => { if (interrupted) throw new FillRefused("原生弹窗中断了按键，剩余输入未派发。"); };
    await sendCommand(keyboardTabId, "Input.dispatchKeyEvent", { type: "keyUp", ...base }, Object.assign(async () => release(), {checkNow:release}));
    checkSequence();

    return await collectEffect(keyboardTabId, effectToken);
  }));

  try {
    const settled = await Promise.race([pressing.then(effect => ({ effect })), opened]);

    if ("dialog" in settled) {
      pressing.catch(() => {});

      return nativeInputs ? { pressed: true, dialog: settled.dialog } : { pressed: false, dialog: settled.dialog };
    }

    if (!settled.effect) return { pressed: true };
    const appeared = await pageChangesAfter(keyboardTabId, sessionId, settled.effect);
    const focus = singleLine ? { singleLineInput: true as const } : {};

    return appeared ? { pressed: true, effect: settled.effect, appeared, ...focus } : { pressed: true, effect: settled.effect, ...focus };
  } finally {
    dialogWatch.stop();
  }
}

export async function scroll(
  params: { dy?: number; toBottom?: boolean; tabId?: number },
  sessionId: string = LEAD_SESSION_ID,
  beforeDispatch?: DispatchGuard | GuardPair,
): Promise<{ atBottom: boolean }> {
  const readGuard = readGuardOf(beforeDispatch);
  const writeGuard = writeGuardOf(beforeDispatch);
  await readGuard?.();
  const tab = await resolveWorkingTab(params.tabId, sessionId);

  if (tab.id == null) throw notExecuted(new Error("工作标签页无效"));
  await assertWriteAllowedByActivity(sessionId, tab.id, tab.url);
  await ensureDomOps(tab.id, readGuard);
  const tabId = tab.id;

  if (params.toBottom) {
    const res = await withEffectLease(tabId, () => callDomOp<{ atBottom: boolean }>(tabId, "scrollToBottom", [20], undefined, writeGuard ?? readGuard));

    return { atBottom: res.atBottom };
  }

  const res = await withEffectLease(tabId, () => callDomOp<{ atBottom: boolean }>(tabId, "scrollBy", [params.dy ?? null], undefined, writeGuard ?? readGuard));

  return { atBottom: res.atBottom };
}

export async function mark(
  params: {
    tabId?: number;
    target?: string;
    through?: string;
    label?: string;
    actions?: unknown;
    style?: "rect" | "sketch";
    motion?: "grow" | "boil";
    text?: string[];
  },
  sessionId: string = LEAD_SESSION_ID,
  beforeDispatch?: DispatchGuard | GuardPair,
): Promise<ToolContract["mark"]["data"]> {
  const readGuard = readGuardOf(beforeDispatch);
  const writeGuard = writeGuardOf(beforeDispatch);
  await readGuard?.();
  const tab = await resolveWorkingTab(params.tabId, sessionId);

  if (tab.id == null) throw notExecuted(new Error("工作标签页无效"));
  if (params.text?.some(word => !word.trim())) throw notExecuted(new Error("标记文本不能为空"));
  if (params.text?.length) return markText(tab.id, params.text, sessionId, beforeDispatch);
  if (!params.target) throw notExecuted(new Error("mark 需要 target 或 text"));
  const observedDocument = await assertObservedDocument(tab.id, sessionId, [params.target, params.through]);
  const tabId = tab.id;
  const cid = cursorId(sessionId);

  const backendNodeId = axBackendNodeFor(tabId, parseRef(params.target));
  const throughNodeId = params.through === undefined ? undefined : axBackendNodeFor(tabId, parseRef(params.through));

  if (params.through !== undefined && (backendNodeId === undefined || throughNodeId === undefined)) {
    throw notExecuted(new Error(`through 只能配合当前快照里的 @ref：target 和 through 都要是同一张快照的 @N（收到 ${params.target} → ${params.through}）`));
  }

  const located = await locateTarget(tabId, params.target, readGuard);

  await ensureCursor(tabId, readGuard);
  const actions = resolveImplicitMarkActions(params.label, params.actions) ?? null;
  const motion = await getMarkMotion();
  const style = params.style ?? "sketch";
  await assertSameDocument(tabId, observedDocument);

  if (backendNodeId !== undefined && throughNodeId !== undefined) {
    const contextId = await cursorContext(tabId);
    const end = await sendCommand<{ object?: { objectId?: string } }>(tabId, "DOM.resolveNode", { backendNodeId: throughNodeId, executionContextId: contextId }, readGuard);

    if (!end.object?.objectId) throw notExecuted(new Error(`ref ${params.through} 已失效，操作未执行。请重新 snapshot 后使用新的 ref`));
    await assertSameDocument(tabId, observedDocument);

    await mutateOnBackendNode(tabId, backendNodeId, `function(end,label,target,id,actions,options) {
      const {range, rect} = (${observedNodeRange.toString()}).call(this,end,(${OBSERVED_NODE_RECT_JS}));
      window.__sideagent.cursor.for(id).mark(rect,label ?? undefined,target,actions ?? undefined,options,range);
    }`, [new CdpObjectArg(end.object.objectId), params.label ?? null, params.target, cid, actions, { style, motion }], contextId, undefined, writeGuard ?? readGuard);

    return { marked: true };
  }

  await callCursorAt(tabId, located, cid, "mark", [params.label ?? null, params.target, actions, { style, motion }], observedDocument, writeGuard ?? readGuard);
  if (backendNodeId !== undefined) recordCircled(tabId, backendNodeId);

  return { marked: true };
}

async function locateTarget(tabId: number, target: string, beforeDispatch?: DispatchGuard | GuardPair): Promise<{ backendNodeId?: number; rect: DomRect }> {
  const ref = parseRef(target);
  const backendNodeId = axBackendNodeFor(tabId, ref);
  const readGuard = readGuardOf(beforeDispatch);

  if (backendNodeId !== undefined) {
    try {
      return { backendNodeId, rect: await rectOfBackendNode(tabId, backendNodeId, true, readGuard) };
    } catch (e) {
      if (!isDebuggerUnavailable(e)) {
        if (isGuardStopError(e)) throw e;
        throw notExecuted(new Error(`ref @${ref} 已失效，操作未执行。请重新 snapshot，确认当前目标并使用新的 ref，不要重试旧 ref（${oneLine(e)}）`));
      }
    }
  }

  await ensureDomOps(tabId, readGuard);

  const res = await readDom(
    tabId,
    (t: string): { ok: true; rect: DomRect } | { ok: false; error: string } => {
      const dom = window.__sideagent?.dom;

      if (!dom) return { ok: false, error: "domops 未注入" };

      try {
        const element = dom.resolve(t);

        if (element === document.body || element === document.documentElement) throw new Error("请定位具体内容元素，不能用整页作为标注目标");

        return { ok: true, rect: dom.rectOf(t) };
      } catch (e: any) {
        return { ok: false, error: e?.message ?? String(e) };
      }
    },
    [target], undefined, readGuard,
  );

  if (!res || !res.ok) throw notExecuted(new Error(res?.ok === false ? res.error : `未找到目标元素：${target}`));

  if (!res.rect || typeof res.rect.x !== "number") throw notExecuted(new Error(`未找到目标元素：${target}`));

  return { backendNodeId, rect: res.rect };
}

async function callCursorAt<T>(tabId: number, located: { backendNodeId?: number; rect: DomRect }, cid: string, method: "mark" | "guide" | "handoffMark", args: unknown[], observedDocument: string | null, beforeDispatch?: DispatchGuard | GuardPair): Promise<T> {
  if (located.backendNodeId !== undefined) {
    const contextId = await cursorContext(tabId);
    await assertSameDocument(tabId, observedDocument);

    return mutateOnBackendNode<T>(tabId, located.backendNodeId, `function(id,method,args) {
      const rect = (${OBSERVED_NODE_RECT_JS}).call(this,true);
      return window.__sideagent.cursor.for(id)[method](rect,...args.map(a => a ?? undefined),this);
    }`, [cid, method, args], contextId, undefined, beforeDispatch);
  }

  return callDom(
    tabId,
    (r: DomRect, id: string, m: "mark" | "guide" | "handoffMark", a: unknown[]) => {
      const cursor = window.__sideagent?.cursor?.for(id);
      const fn = cursor?.[m] as ((...values: unknown[]) => unknown) | undefined;

      if (!fn) throw new Error("cursor 未注入");

      return fn.call(cursor, r, ...a.map(v => v ?? undefined));
    },
    [located.rect, cid, method, args], undefined, beforeDispatch,
  ) as Promise<T>;
}

export async function showGuide(tabId: number, target: string, say: string, portName: string, sessionId: string, step?: number): Promise<{ name: string }> {
  const observedDocument = await assertObservedDocument(tabId, sessionId, [target]);
  const located = await locateTarget(tabId, target);
  await ensureDomOps(tabId);
  await ensureCursor(tabId);
  const motion = await getMarkMotion();
  await assertSameDocument(tabId, observedDocument);

  return callCursorAt(tabId, located, cursorId(sessionId), "guide", [say, target, portName, { style: "sketch", motion, ...(step ? { step } : {}) }], observedDocument);
}

export async function showHandoffMarks(tabId: number, targets: string[], sessionId: string): Promise<void> {
  try {
    await ensureDomOps(tabId);
    await ensureCursor(tabId);
  } catch {
    return;
  }

  const cid = cursorId(sessionId);
  const motion = await getMarkMotion();

  for (const target of targets) {
    try {
      const located = await locateTarget(tabId, target);
      await callCursorAt(tabId, located, cid, "handoffMark", [target, { style: "sketch", motion }], null);
    } catch {  }
  }

  await callDom(tabId, () => window.__sideagent?.cursor?.handoffLabels?.(), []).catch(() => {});
}

async function markText(tabId: number, terms: string[], sessionId: string, beforeDispatch?: DispatchGuard | GuardPair): Promise<ToolContract["mark"]["data"]> {
  const readGuard = readGuardOf(beforeDispatch);
  const writeGuard = writeGuardOf(beforeDispatch);
  await ensureCursor(tabId, readGuard);
  const motion = await getMarkMotion();

  const counts = await callDom(
    tabId,
    (words: string[], id: string, overlay: string, opts: { style: "sketch"; motion?: "grow" | "boil" }) => {
      const cursor = window.__sideagent?.cursor?.for(id);

      if (!cursor?.mark) throw new Error("cursor 未注入");
      const skip = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "TEXTAREA"]);
      const hits = words.map(() => [] as Range[]);
      const perTerm = Math.max(1, Math.floor(120 / words.length));
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
        acceptNode: (n) => {
          if (n.nodeType === Node.ELEMENT_NODE) return (n as Element).tagName === "BR" ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
          let el = n.parentElement;
          if (!el || skip.has(el.tagName) || el.closest(`[${overlay}]`)) return NodeFilter.FILTER_REJECT;
          while (el && getComputedStyle(el).display === "contents") {
            if (getComputedStyle(el).visibility !== "visible") return NodeFilter.FILTER_REJECT;
            el = el.parentElement;
          }
          return el?.checkVisibility({ visibilityProperty: true, opacityProperty: true }) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
        },
      });

      const BLOCK = "p,li,td,th,dd,dt,h1,h2,h3,h4,h5,h6,blockquote,pre,figcaption,caption,summary,label,button,div,section,article,header,footer,aside,nav,main,ul,ol,dl,table,tr,form,fieldset,body";
      const groups: Text[][] = [];
      let block: Element | null | undefined;

      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!(n instanceof Text) || !n.parentElement) { block = undefined; continue; }
        const own = n.parentElement.closest(BLOCK);

        if (own !== block || !groups.length) groups.push([]);
        block = own;
        groups.at(-1)!.push(n);
      }

      for (const group of groups) {
        const starts: number[] = [];
        let text = "";

        for (const n of group) { starts.push(text.length); text += (n.textContent ?? "").replace(/ /g, " "); }
        const nodeAt = (pos: number) => { let i = 0; while (i + 1 < starts.length && starts[i + 1]! <= pos) i++; return i; };

        words.forEach((word, i) => {
          const term = word.replace(/ /g, " ");

          if (!term || hits[i]!.length >= perTerm) return;
          for (let at = text.indexOf(term); at >= 0 && hits[i]!.length < perTerm; at = text.indexOf(term, at + term.length)) {
            const first = nodeAt(at);
            const last = nodeAt(at + term.length - 1);
            const range = document.createRange();
            range.setStart(group[first]!, at - starts[first]!);
            range.setEnd(group[last]!, at + term.length - starts[last]!);
            const r = range.getBoundingClientRect();

            if (r.width && r.height) hits[i]!.push(range);
          }
        });
      }

      hits.flat()[0]?.startContainer.parentElement?.scrollIntoView({ block: "center" });

      return words.map((word, i) => {
        hits[i]!.forEach((range, k) => {
          const r = range.getBoundingClientRect();
          cursor.mark!({ x: r.x, y: r.y, width: r.width, height: r.height }, k === 0 ? `${word} ×${hits[i]!.length}` : undefined, `text=${word}`, undefined, opts, range);
        });

        return { text: word, count: hits[i]!.length };
      });
    },
    [terms, cursorId(sessionId), OVERLAY_ATTR, { style: "sketch" as const, motion }], undefined, writeGuard ?? readGuard,
  );

  return { marked: true, counts };
}

export async function clearMarks(sessionId: string = LEAD_SESSION_ID, tabId?: number, beforeDispatch?: DispatchGuard): Promise<{ cleared: true }> {
  await beforeDispatch?.();
  const tab = await resolveWorkingTab(tabId, sessionId);

  if (tab.id == null) throw new Error("工作标签页无效");

  try {
    await ensureCursor(tab.id, beforeDispatch);
    await callDom(tab.id, () => window.__sideagent?.cursor?.clearMarks?.(), [], undefined, beforeDispatch);
  } catch (error) {
    if (beforeDispatch) throw error;
  }

  return { cleared: true };
}

const VISIBLE_RECT_OF_LOCATED = `function() {
  const el = this.nodeType === 3 ? this.parentElement : this;
  if (!el || !el.isConnected || typeof el.getBoundingClientRect !== "function") return null;
  const doc = document.documentElement;
  const seen = (node) => {
    const r = node.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return null;
    const style = getComputedStyle(node);
    if (style.visibility === "hidden" || Number(style.opacity) === 0) return null;
    return r.right + scrollX > 0 && r.bottom + scrollY > 0 && r.left + scrollX < doc.scrollWidth && r.top + scrollY < doc.scrollHeight ? r : null;
  };
  let r = seen(el);
  if (!r && el.labels) for (const label of el.labels) { r = seen(label); if (r) break; }
  return r ? { x: r.left, y: r.top, width: r.width, height: r.height } : null;
}`;

async function visibleRectOfLocated(tabId: number, backendNodeId: number): Promise<DomRect | null> {
  try {
    return await mutateOnBackendNode<DomRect | null>(tabId, backendNodeId, VISIBLE_RECT_OF_LOCATED) ?? null;
  } catch {
    return null;
  }
}

export async function locatedStillThere(tabId: number, backendNodeId: number): Promise<boolean> {
  return (await visibleRectOfLocated(tabId, backendNodeId)) !== null;
}

export async function pointAtLocated(tabId: number, backendNodeId: number, caption = ""): Promise<boolean> {
  const rect = await visibleRectOfLocated(tabId, backendNodeId);

  if (!rect) return false;

  const cid = cursorId(LEAD_SESSION_ID);
  await cursorMove(tabId, rect.x + rect.width / 2, rect.y + rect.height / 2, cid);

  try {
    await callDom(tabId, (x: number, y: number, w: number, h: number, id: string, cap: string) => {
      window.__sideagent?.cursor?.for(id)?.inspect?.({ x, y, width: w, height: h }, cap, true);
    }, [rect.x, rect.y, rect.width, rect.height, cid, caption]);
  } catch {
    return false;
  }

  return true;
}
