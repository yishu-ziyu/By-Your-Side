import { RESUME_UNCONFIRMED } from "../../../shared/handoff-choice.js";
import type { TaskReceipt, TaskReceiptDiff } from "../../../shared/task-actions.js";
import { isCollapsedQueuedStart } from "./turn-display.js";

function diffLine(diff: TaskReceiptDiff): string {
  const changed = diff.changed.map((change) => `${change.attribute}：${change.from} → ${change.to}`).join("；");
  const preserved = diff.preserved.length ? `；${diff.preserved.join("、")}保持不变` : "";

  return `${diff.target}：${changed}${preserved}`;
}

type ReceiptCopy = { summary: string; detail: string; collapsed: boolean; inProcess?: boolean };

export function receiptCopy(receipt: TaskReceipt, selectedConversationId: string): ReceiptCopy {
  const diff = receipt.diff ? diffLine(receipt.diff) : "";
  const detail = `${receipt.targetTitle} · ${receipt.message}${diff ? `\n${diff}` : ""}${receipt.text && !receipt.message.includes(receipt.text) ? `\n原话：${receipt.text}` : ""}`;
  const local = receipt.conversationId === selectedConversationId;

  if (local && receipt.status === "accepted" && receipt.action === "start") {
    return { summary: "任务已接收", detail, collapsed: true };
  }

  if (isCollapsedQueuedStart(receipt, selectedConversationId)) {
    return { summary: "上一件完成后接着回答", detail, collapsed: true };
  }

  if (local && receipt.action === "steer" && (receipt.status === "accepted" || receipt.status === "queued")) {
    if (receipt.message.startsWith(RESUME_UNCONFIRMED)) return { summary: receipt.message, detail, collapsed: false };
    if (receipt.taskState === "interrupted") return { summary: "修改已保存，点「继续原任务」后生效", detail, collapsed: false };
    const queued = receipt.status === "queued"
      || receipt.taskState === "queued"
      || receipt.taskState === "paused"
      || receipt.message.includes("继续后生效"); // WHY: hardcode-ok legacy fallback for steer receipts emitted before structured queued taskState

    return { summary: queued ? "修改已保存，点「交还」后生效" : "修改已送达当前任务", detail, collapsed: true };
  }

  if (local && receipt.status === "applied" && receipt.action === "steer") {
    return { summary: "修改已应用并核对", detail, collapsed: true };
  }

  if (local && receipt.action === "abort" && (receipt.status === "accepted" || receipt.status === "applied")) {
    return { summary: receipt.message, detail, collapsed: true };
  }

  if (local && receipt.action === "resume" && receipt.status === "accepted") {
    return { summary: "已继续原任务", detail, collapsed: false, inProcess: true };
  }

  // WHY: 这是这条消息唯一的文字记录；发了下一条之后，也要看得出它没有送到。
  const undelivered = receipt.status === "rejected" && !receipt.partial && !!receipt.text && ["start", "steer", "resume"].includes(receipt.action);
  const said = `${undelivered ? "未送达：" : ""}${receipt.message}`;

  return { summary: local ? said : `${receipt.targetTitle} · ${said}`, detail, collapsed: false };
}
