export const PROMISES = {
  "没我点头，不发送、不付款": [
    "send-confirm", "panel-send-confirm", "send-confirm-binding", "send-gate-layout", "pay-stop", "script-cannot-send", "panel-publish-confirm",
  ],
  "我说停就停，我一上手它就让开": [
    "handoff", "page-stop-drain", "takeover-during-slow-step", "user-send-divert-fence",
  ],
  "隐私和密钥不外泄，网页骗不了它": [
    "snapshot-privacy", "readback-privacy", "forget-scrubs-history", "security-content", "security-fetch-isolation", "security-mini-apps", "page-fake-events", "artifact-network", "answer-math-html",
  ],
  "我的对话、记忆和填过的内容不丢": [
    "session-durability", "restart-resume", "chat-history-delete", "memory-backup-reinstall", "memory-restore-atomic", "fill-undo-respects-user-edits",
  ],
  "读得对，回答有出处": [
    "pre-observation-stale", "claim-after-check", "prose-citation-grounding", "source-budget", "file-attachments",
  ],
  "操作真做成，没做成直说": [
    "fill-typing", "retry-after-unknown", "navigate-wait", "target-gone", "continuous-motion",
  ],
  "模型断了能接上": [
    "error-recovery", "model-failover", "stream-stall-retry",
  ],
  "侧栏和网页上的主要入口能用": [
    "sidebar-interaction", "composer-expand", "first-run-settings", "settings-panel", "card-inputs", "memory-cross-site", "edge-tab-card", "reading-card-gloss", "page-point", "quote-selection", "translate-paragraphs",
  ],
  "不抢我正在看的页面": [
    "keep-foreground", "open-in-front",
  ],
};

export const MAX_CASES = 52;

export const SUPPORT_FILES = ["harness", "inproc-config", "scripted-model", "recording", "run-all", "shard-run", "smoke"];

export const CASES = Object.values(PROMISES).flat();

export function checkRoster(paths, promises = PROMISES, max = MAX_CASES) {
  const prefix = "scripts/acceptance/real-path/";
  const cases = Object.values(promises).flat();
  const files = paths.filter((file) => file.startsWith(prefix) && file.endsWith(".mts")).map((file) => file.slice(prefix.length, -".mts".length));
  const violations = [];
  for (const name of files) {
    if (!cases.includes(name) && !SUPPORT_FILES.includes(name)) violations.push(`${prefix}${name}.mts: guards none of the promises in scripts/acceptance/promises.mjs; delete it once the fix is verified, or swap it for a listed case`);
  }
  for (const name of new Set(cases)) {
    if (!files.includes(name)) violations.push(`scripts/acceptance/promises.mjs: "${name}" has no file in real-path/`);
  }
  if (new Set(cases).size !== cases.length) violations.push("scripts/acceptance/promises.mjs: a case is listed twice");
  if (cases.length > max) violations.push(`scripts/acceptance/promises.mjs: ${cases.length} browser cases exceed the cap of ${max}; remove one before adding one`);
  return violations;
}
