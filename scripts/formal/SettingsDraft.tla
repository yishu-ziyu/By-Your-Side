--------------------------- MODULE SettingsDraft ---------------------------
EXTENDS Naturals, Sequences
CONSTANTS MaxRevision, GuardRevision
VARIABLES editor, revision, pending, commits, stored
vars == <<editor, revision, pending, commits, stored>>

\* From the repository root, run java -jar /path/to/tla2tools.jar scripts/formal/SettingsDraft.tla
\* Add -config scripts/formal/SettingsDraft-negative.cfg before the module to exercise a late reply.
\* styleDraft in extension/src/settings/draft-revision.ts. The lock orders successful
\* and failed writes. Text contents, DOM focus and storage reads are abstracted.
HasDraft(e) == e \in {"editingCustomDraft", "savedSelectionWithDraft"}
Kinds == {"custom", "preset"}
Init == /\ editor = "savedSelection" /\ revision = 0 /\ pending = <<>>
        /\ commits = 0 /\ stored = "preset"

OpenCustom == /\ revision < MaxRevision /\ revision' = revision + 1
              /\ editor' = IF HasDraft(editor) THEN "editingCustomDraft" ELSE "customSelection"
              /\ UNCHANGED <<pending, commits, stored>>
Edit == /\ revision < MaxRevision /\ revision' = revision + 1
        /\ editor' = "editingCustomDraft" /\ UNCHANGED <<pending, commits, stored>>
Submit(k) == /\ revision < MaxRevision /\ revision' = revision + 1
             /\ pending' = Append(pending, [kind |-> k, version |-> revision'])
             /\ UNCHANGED <<editor, commits, stored>>

Succeed == /\ pending # <<>> /\ pending' = Tail(pending) /\ commits' = commits + 1
           /\ stored' = Head(pending).kind /\ UNCHANGED revision
           /\ editor' = IF GuardRevision /\ Head(pending).version # revision THEN editor
                        ELSE IF stored' = "preset" /\ HasDraft(editor)
                             THEN "savedSelectionWithDraft" ELSE "savedSelection"
Fail == /\ pending # <<>> /\ pending' = Tail(pending)
        /\ UNCHANGED <<editor, revision, commits, stored>>

Next == OpenCustom \/ Edit \/ (\E k \in Kinds : Submit(k)) \/ Succeed \/ Fail
Spec == Init /\ [][Next]_vars
TypeOK == /\ editor \in {"savedSelection", "customSelection", "editingCustomDraft", "savedSelectionWithDraft"}
          /\ stored \in Kinds /\ commits \in 0..revision /\ revision \in 0..MaxRevision

\* A late reply can update storage but must preserve the user's current editor.
LateReply == /\ pending # <<>> /\ Head(pending).version < revision
             /\ Len(pending') < Len(pending)
PreserveNewerEditor == [][LateReply => editor' = editor]_vars
\* Switching to a preset must retain the unsaved custom text warning.
PreserveDraftOnPreset ==
  [][(pending # <<>> /\ commits' > commits /\ Head(pending).kind = "preset" /\ HasDraft(editor))
     => HasDraft(editor')]_vars
=============================================================================
