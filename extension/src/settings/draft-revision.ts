export type DraftEditorState =
  | "savedSelection"
  | "customSelection"
  | "editingCustomDraft"
  | "savedSelectionWithDraft";

export type DraftCommitKind = "custom" | "preset";

export interface DraftGuardSnapshot {
  editor: DraftEditorState;
  revision: number;
  commits: number;
}

export interface DraftGuardOptions {
  guardRevision?: boolean;
}

export interface DraftRevisionGuard {
  dirty(): boolean;
  pickingCustom(): boolean;
  commits(): number;
  revision(): number;
  editor(): DraftEditorState;
  snapshot(): DraftGuardSnapshot;
  openCustom(): DraftEditorState;
  edit(): DraftEditorState;
  beginSubmit(): number;
  settleSuccess(submitted: number, kind: DraftCommitKind): { stale: boolean; editor: DraftEditorState; commits: number };
  settleFailure(submitted: number): { stale: boolean; editor: DraftEditorState };
  canSync(observedCommit: number): boolean;
}

export function hasUnsavedDraft(editor: DraftEditorState): boolean {
  return editor === "editingCustomDraft" || editor === "savedSelectionWithDraft";
}

export function createDraftRevisionGuard(options: DraftGuardOptions = {}): DraftRevisionGuard {
  const guardRevision = options.guardRevision ?? true;
  let revision = 0;
  let commits = 0;
  let editor: DraftEditorState = "savedSelection";

  return {
    dirty: () => hasUnsavedDraft(editor),
    pickingCustom: () => editor === "customSelection" || editor === "editingCustomDraft",
    commits: () => commits,
    revision: () => revision,
    editor: () => editor,
    snapshot: () => ({ editor, revision, commits }),
    openCustom(): DraftEditorState {
      revision++;
      editor = hasUnsavedDraft(editor) ? "editingCustomDraft" : "customSelection";

      return editor;
    },
    edit(): DraftEditorState {
      revision++;
      editor = "editingCustomDraft";

      return editor;
    },
    beginSubmit(): number {
      return ++revision;
    },
    settleSuccess(submitted: number, kind: DraftCommitKind) {
      commits++;

      if (guardRevision && submitted !== revision) {
        return { stale: true, editor, commits };
      }

      editor = kind === "preset" && hasUnsavedDraft(editor) ? "savedSelectionWithDraft" : "savedSelection";

      return { stale: false, editor, commits };
    },
    settleFailure(submitted: number) {
      if (guardRevision && submitted !== revision) {
        return { stale: true, editor };
      }

      return { stale: false, editor };
    },
    canSync(observedCommit: number): boolean {
      return observedCommit === commits;
    },
  };
}

export interface RevisionTracker {
  current(): number;
  advance(): number;
  isCurrent(token: number): boolean;
  markVerified(token: number): boolean;
  isVerified(): boolean;
}

export function createRevisionTracker(): RevisionTracker {
  let revision = 0;
  let verifiedRevision = -1;

  return {
    current: () => revision,
    advance: () => ++revision,
    isCurrent: (token: number) => token === revision,
    markVerified(token: number): boolean {
      if (token !== revision) return false;
      verifiedRevision = token;

      return true;
    },
    isVerified: () => verifiedRevision === revision,
  };
}
