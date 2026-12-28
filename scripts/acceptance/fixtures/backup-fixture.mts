export function backupDocuments(id: string, text: string, title: string, host: string, note: string) {
  const memory = { id: id + "-memory", factId: id + "-fact", version: 1, formatVersion: 3, status: "active", text,
    scope: {kind: "all"}, kind: "profile", useCount: 0, sourceConversationId: id, createdAt: 1, updatedAt: 1 };
  const task = { id: id + "-task", title, conversationId: id, goal: title, revisions: [], hosts: [host],
    outcome: "complete", summary: title, unfinished: [], startedAt: 1, endedAt: 2 };
  return {
    memories: JSON.stringify({format: 3, rev: 1, entries: [memory]}),
    tasks: JSON.stringify({format: 1, tasks: [task]}),
    "site-notes": JSON.stringify({format: 1, sites: { [host]: [{text: note, runId: id, at: 1}] }}),
  };
}
