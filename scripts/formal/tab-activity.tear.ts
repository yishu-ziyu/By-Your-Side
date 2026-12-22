import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { TabActivityEngine, digestFieldValue } from "../../shared/tab-activity.js";

type Act =
  | { op: "assistantFill"; draft: string }
  | { op: "assistantClickPreflightFail" }
  | { op: "assistantClickCommit" }
  | { op: "userManualSend" }
  | { op: "userSpaPush"; invertedRace: boolean }
  | { op: "backgroundReplaceState" }
  | { op: "assistantNavigate"; inPlace: boolean }
  | { op: "snapshotObserve" }
  | { op: "enterAuthorized" }
  | { op: "leaveAuthorizedHandback" }
  | { op: "newUserTurn" };

interface Reply {
  op: Act["op"];
  allowed?: boolean;
  executionFact?: "executed" | "not_executed" | "unknown";
  effectStarted?: boolean;
  refilledAfterUserTouch?: boolean;
  overwroteDivertedActiveTab?: boolean;
  misattributedAssistantClick?: boolean;
  falseDivertDuringAuthorized?: boolean;
  falseDivertOnReplace?: boolean;
}

interface Snap {
  turnEpoch: number;
  diverted: boolean;
  userTouched: boolean;
  authorized: boolean;
  violations: number;
}

interface State {
  ops: number;
}

const CHAT_URL = "https://x.com/i/chat/42";
const HOME_URL = "https://x.com/home";
const SLOT = "editable:Message#0";

class LiveTabFenceHarness {
  private now = 10_000;
  private readonly engine = new TabActivityEngine(() => this.now);
  private readonly plantBug: boolean;
  private writeSeq = 0;
  private currentUrl = CHAT_URL;
  private fieldByRoute = new Map<string, string>();
  private writeIdByRoute = new Map<string, string>();
  private touchedRoutesInTurn = new Set<string>();
  private divertedInTurn = false;
  private authorized = false;
  violations = 0;

  constructor(plantBug: boolean) {
    this.plantBug = plantBug;
    this.engine.setConversationRun("c1", "run-1", 1);
    this.engine.observeTabUrl(1, CHAT_URL, { via: "load", documentId: "doc-1" });
    this.engine.noteSnapshotObserved("c1", 1, CHAT_URL, "doc-1");
  }

  private tick(ms = 30): number {
    this.now += ms;
    return this.now;
  }

  async step(act: Act): Promise<Reply> {
    await Promise.resolve();
    this.tick(25);

    if (act.op === "assistantFill") {
      const currentValue = this.fieldByRoute.get(this.currentUrl) ?? "";
      const divCheck = this.engine.checkDivertedTabWriteFence("c1", 1);
      const casCheck = this.engine.checkFieldWriteCas("c1", 1, this.currentUrl, SLOT, {
        digest: digestFieldValue(currentValue),
        isEmpty: currentValue.trim().length === 0,
      });

      const allowed = this.plantBug ? divCheck.allowed : divCheck.allowed && casCheck.allowed;
      if (!allowed) return { op: act.op, allowed: false, executionFact: "not_executed", effectStarted: false };

      const refilledAfterUserTouch = this.touchedRoutesInTurn.has(this.currentUrl);
      if (refilledAfterUserTouch) this.violations += 1;

      this.fieldByRoute.set(this.currentUrl, act.draft);
      this.writeSeq += 1;
      const writeId = `w-${this.writeSeq}`;
      this.writeIdByRoute.set(this.currentUrl, writeId);
      this.engine.recordAssistantFieldWrite({
        conversationId: "c1",
        runId: "run-1",
        tabId: 1,
        url: this.currentUrl,
        writeId,
        fieldSlot: SLOT,
        label: "Message",
        sensitive: false,
        digest: digestFieldValue(act.draft),
        isEmpty: act.draft.trim().length === 0,
      });

      return { op: act.op, allowed: true, executionFact: "executed", effectStarted: true, refilledAfterUserTouch };
    }

    if (act.op === "assistantClickPreflightFail") {
      return { op: act.op, allowed: false, executionFact: "not_executed", effectStarted: false };
    }

    if (act.op === "assistantClickCommit") {
      const divBefore = this.engine.getDiversion("c1", 1) !== null;
      this.engine.beginLease(1, { id: "ptr-1", kind: "pointer", x: 300, y: 400 });
      this.engine.beginLease(1, { id: "eff-1", kind: "effect" });
      const res = this.engine.ingestPageEvent(1, { kind: "click", x: 304, y: 398, label: "Send", isSendLike: true, wallTime: this.now });
      this.engine.endLease(1, "ptr-1", 120);
      this.engine.endLease(1, "eff-1", 200);
      const misattributedAssistantClick = res.attributed !== "assistant" || (!divBefore && this.engine.getDiversion("c1", 1) !== null);
      if (misattributedAssistantClick) this.violations += 1;
      return { op: act.op, allowed: true, executionFact: "executed", effectStarted: true, misattributedAssistantClick };
    }

    if (act.op === "userManualSend") {
      const currentValue = this.fieldByRoute.get(this.currentUrl) ?? "";
      const hadAssistantDraft = currentValue.trim().length > 0;
      const writeId = this.writeIdByRoute.get(this.currentUrl);
      this.fieldByRoute.set(this.currentUrl, "");
      this.engine.ingestPageEvent(1, {
        kind: "submit_intent",
        via: "click",
        x: 600,
        y: 500,
        buttonLabel: "Send",
        ...(writeId ? { writeId } : {}),
        fieldSlot: SLOT,
        fieldLabel: "Message",
        hadContent: hadAssistantDraft,
        wallTime: this.now,
      });
      this.engine.ingestPageEvent(1, {
        kind: "field_state",
        ...(writeId ? { writeId } : {}),
        fieldSlot: SLOT,
        label: "Message",
        digest: digestFieldValue(""),
        isEmpty: true,
        afterSubmit: true,
        wallTime: this.now,
      });
      if (hadAssistantDraft) this.touchedRoutesInTurn.add(this.currentUrl);
      return { op: act.op };
    }

    if (act.op === "userSpaPush") {
      const wasAuthorized = this.authorized;
      const divBefore = this.engine.getDiversion("c1", 1);
      const fromUrl = this.currentUrl;
      const nextUrl = fromUrl === CHAT_URL ? HOME_URL : CHAT_URL;
      if (act.invertedRace) {
        this.engine.observeTabUrl(1, nextUrl, { via: "spa_push" });
        this.tick(40);
        this.engine.ingestPageEvent(1, { kind: "pointerdown", x: 20, y: 20, wallTime: this.now - 50 });
      } else {
        this.engine.ingestPageEvent(1, { kind: "pointerdown", x: 20, y: 20, wallTime: this.now });
        this.tick(20);
        this.engine.observeTabUrl(1, nextUrl, { via: "spa_push" });
      }
      this.currentUrl = nextUrl;
      const divAfter = this.engine.getDiversion("c1", 1);
      const nowDiverted = divAfter !== null;
      this.divertedInTurn = nowDiverted;
      const falseDivertDuringAuthorized = wasAuthorized && nowDiverted && divAfter.atRev !== divBefore?.atRev;
      if (falseDivertDuringAuthorized) this.violations += 1;
      return { op: act.op, falseDivertDuringAuthorized };
    }

    if (act.op === "backgroundReplaceState") {
      const before = this.engine.getDiversion("c1", 1) !== null;
      this.engine.ingestPageEvent(1, { kind: "spa_nav", navType: "replace", url: `${this.currentUrl}?ping=${this.now}`, wallTime: this.now });
      const after = this.engine.getDiversion("c1", 1) !== null;
      const falseDivertOnReplace = !before && after;
      if (falseDivertOnReplace) this.violations += 1;
      return { op: act.op, falseDivertOnReplace };
    }

    if (act.op === "assistantNavigate") {
      const targetUrl = this.currentUrl === CHAT_URL ? HOME_URL : CHAT_URL;
      const fence = this.engine.checkDivertedTabNavigateFence("c1", 1, true, targetUrl);
      const allowed = this.plantBug && act.inPlace ? true : fence.allowed;
      if (!allowed) return { op: act.op, allowed: false, executionFact: "not_executed", effectStarted: false };

      const overwroteDivertedActiveTab = this.divertedInTurn && targetUrl !== this.currentUrl;
      if (overwroteDivertedActiveTab) this.violations += 1;
      this.engine.beginLease(1, { id: "nav-1", kind: "navigation" });
      this.currentUrl = targetUrl;
      this.engine.observeTabUrl(1, targetUrl, { via: "load", loading: true });
      this.engine.endLease(1, "nav-1", 250);
      return { op: act.op, allowed: true, executionFact: "executed", effectStarted: true, overwroteDivertedActiveTab };
    }

    if (act.op === "snapshotObserve") {
      this.engine.noteSnapshotObserved("c1", 1, this.currentUrl, "doc-1");
      return { op: act.op };
    }

    if (act.op === "enterAuthorized") {
      this.authorized = true;
      this.engine.enterAuthorizedUserPhase(1, "takeover:c1");
      return { op: act.op };
    }

    if (act.op === "leaveAuthorizedHandback") {
      this.authorized = false;
      this.engine.leaveAuthorizedUserPhase(1, "takeover:c1");
      this.engine.handleHandback("c1", 1, this.currentUrl, "doc-1");
      this.divertedInTurn = false;
      return { op: act.op };
    }

    this.engine.advanceTurn("c1");
    this.touchedRoutesInTurn.clear();
    this.divertedInTurn = false;
    return { op: act.op };
  }

  snap(): Snap {
    return {
      turnEpoch: this.engine.getTurnEpoch("c1"),
      diverted: this.engine.getDiversion("c1", 1) !== null,
      userTouched: this.touchedRoutesInTurn.size > 0,
      authorized: this.authorized,
      violations: this.violations,
    };
  }
}

const runner = host<LiveTabFenceHarness, Act, Reply, Snap>({
  open: (ctx) => new LiveTabFenceHarness(Boolean(ctx.bug)),
  act: (app, a) => app.step(a),
  observe: (app) => app.snap(),
});

export default test<Act, State, { runner: typeof runner }>({
  id: "live-tab-activity-fence",
  bug: "allow_stale_refill_or_diverted_nav",
  maxSteps: 22,
  concurrency: 2,
  hosts: { runner },
  state: () => ({ ops: 0 }),
  choices(): Choice<Act>[] {
    return [
      choice<Act>({ op: "assistantFill", draft: "Thanks! I'll give it a try." }, 4),
      choice<Act>({ op: "assistantClickPreflightFail" }, 2),
      choice<Act>({ op: "assistantClickCommit" }, 2),
      choice<Act>({ op: "userManualSend" }, 4),
      choice<Act>({ op: "userSpaPush", invertedRace: false }, 3),
      choice<Act>({ op: "userSpaPush", invertedRace: true }, 3),
      choice<Act>({ op: "backgroundReplaceState" }, 2),
      choice<Act>({ op: "assistantNavigate", inPlace: false }, 3),
      choice<Act>({ op: "assistantNavigate", inPlace: true }, 3),
      choice<Act>({ op: "snapshotObserve" }, 3),
      choice<Act>({ op: "enterAuthorized" }, 1),
      choice<Act>({ op: "leaveAuthorizedHandback" }, 2),
      choice<Act>({ op: "newUserTurn" }, 2),
    ];
  },
  act(w, a) {
    w.hosts.runner.send(a);
  },
  reply(w, _sent, raw) {
    if (!raw || typeof raw !== "object") return;
    const r = raw as Reply;
    w.state.ops += 1;

    if (r.op === "assistantClickPreflightFail") {
      assert(r.executionFact === "not_executed", "preflight-never-unknown", "preflight fail must be not_executed");
      assert(r.effectStarted === false, "preflight-never-flips-effect", "preflight fail must not flip effectStarted");
    }

    assert(!r.refilledAfterUserTouch, "no-same-turn-refill-after-user-touch", "assistant refilled a user-submitted/edited slot in the same turn");
    assert(!r.overwroteDivertedActiveTab, "no-diverted-active-tab-overwrite", "assistant navigated over a user-diverted active tab");
    assert(!r.misattributedAssistantClick, "zero-cdp-false-positives", "assistant leased click was misattributed as user input");
    assert(!r.falseDivertDuringAuthorized, "authorized-phase-no-false-divert", "authorized user phase triggered false diversion");
    assert(!r.falseDivertOnReplace, "background-replace-no-divert", "background replaceState triggered false diversion");
  },
  check(w) {
    expect(w.snapshots.runner.violations, "zero-fence-violations").toEqual(0);
  },
});
