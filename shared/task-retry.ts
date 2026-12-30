import type { TaskActionRequest } from "./task-actions.js";

export const attemptId = (of: string, attempt: number): string => (attempt ? `${of}-r${attempt}` : of);

// WHY: 同一句话重试几次都算同一条消息：编号由原编号推出，连点两次得到同一个编号，助手才认得出它收没收过。
export function retryRequest(original: TaskActionRequest, currentRunId: string | null): TaskActionRequest {
  const of = original.retry?.of ?? original.requestId;
  const attempt = (original.retry?.attempt ?? 0) + 1;
  // WHY: 只有「提一个新问题」可以跟着会话走到现在。补充、停止、继续指的是原来那件事，换编号会落到别的任务上。
  const followsConversation = original.action === "start" && !original.taskId && !original.forkedFrom;

  return { ...original, requestId: attemptId(of, attempt), retry: { of, attempt }, ...(followsConversation ? { expectedRunId: currentRunId } : {}) };
}
