import { createHash } from 'node:crypto';
import { TASK_ACTIONS, taskId, type TaskAction, type TaskActionRequest } from '../../shared/task-actions.js';
import type { TaskRecord } from '../../shared/task-record.js';
import { canonicalValue } from './canonical-value.js';
import { attachmentRecoveryKey } from './task-recovery.js';
import type { TaskRoutingStep } from './task-routing.js';

export const digest = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 32);
export const textInputId = (conversation: string, request: string) => `input-${digest(`${conversation}:${request}`)}`;
export const taskRecordId = (conversation: string, request: string) => `task-${digest(`${conversation}:${request}`)}`;
export const workerId = (origin: string, request: string) => `task-worker-${digest(origin + ':' + request).slice(0, 24)}`;

// WHY: The editable goal is truncated. It is neither an input identifier nor a receipt.
export function inputFingerprint(request: TaskActionRequest): string {
  return digest(canonicalValue({
    text: request.text ?? '',
    attachments: request.attachments?.map(attachmentRecoveryKey) ?? [],
    pages: request.pages?.map(p => [p.tabId, p.url]) ?? [],
  }));
}

// WHY: 标签会关掉重开、标题会变，网址和选文才是用户当时指着的内容。与正文指纹分开存，旧存档不受影响。
export function materialKey(request: TaskActionRequest): string {
  return digest(canonicalValue([request.context?.url ?? '', request.context?.selection?.text ?? '']));
}

export const sameMaterial = (saved: string | undefined, request: TaskActionRequest) => saved === undefined || saved === materialKey(request);
export const isDigest = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);

export interface InputPart {
  action: TaskAction;
  target?: Pick<TaskRecord, 'id' | 'executionConversationId' | 'runId' | 'revision' | 'controlVersion'>;
  spans: [number, number][];
  state: 'pending' | 'sending' | 'accepted';
}

export interface InputPlan {
  origin: string;
  input: string;
  fingerprint: string;
  material?: string;
  parts: InputPart[];
  version: number;
}

// WHY: The router returns ordered slices of the original. Persist offsets, not another copy of private text.
function spansOf(original: string, part: string): [number, number][] {
  const spans: [number, number][] = [];
  let at = 0;
  for (let i = 0; i < part.length; i++) {
    const next = original.indexOf(part[i]!, at);
    if (next < 0) throw new Error('分项与原要求不符，未开始执行。');
    const previous = spans.at(-1);
    if (previous && previous[1] === next) previous[1]++;
    else spans.push([next, next + 1]);
    at = next + 1;
  }
  return spans;
}

export function planInput(request: TaskActionRequest, steps: TaskRoutingStep[], catalog: TaskRecord[], input = request.requestId): InputPlan {
  const parts = steps.map((step): InputPart => {
    if (step.action === 'chat' || step.action === 'clarify') throw new Error('非任务分派');
    const target = catalog.find(t => t.id === step.taskId);
    if (step.action !== 'start' && !target) throw new Error('原任务不明确，未执行。');
    return {
      action: step.action, spans: spansOf(request.text ?? '', step.text), state: 'pending',
      ...(target ? { target: { id: target.id, executionConversationId: target.executionConversationId,
        runId: target.runId, revision: target.revision, controlVersion: target.controlVersion } } : {}),
    };
  });
  return { origin: request.conversationId, input, fingerprint: inputFingerprint(request), material: materialKey(request), parts, version: 0 };
}

const version = (n: unknown) => Number.isSafeInteger(n) && Number(n) >= 0;
export function isInputPlan(value: unknown): value is InputPlan {
  const p = value as InputPlan;
  return !!p && taskId(p.origin) && taskId(p.input) && isDigest(p.fingerprint)
    && (p.material === undefined || isDigest(p.material)) && version(p.version)
    && Array.isArray(p.parts) && p.parts.length >= 1 && p.parts.length <= 3 && p.parts.every((part: InputPart) => {
      if (!part || !TASK_ACTIONS.includes(part.action) || !['pending', 'sending', 'accepted'].includes(part.state)) return false;
      const t = part.target;
      if (part.action === 'start' ? !!t : (!t || !taskId(t.id) || !taskId(t.executionConversationId)
        || !(t.runId === null || taskId(t.runId)) || !version(t.revision) || !version(t.controlVersion))) return false;
      let end = 0;
      return Array.isArray(part.spans) && part.spans.length > 0 && part.spans.every(span => {
        if (!Array.isArray(span) || span.length !== 2 || !version(span[0]) || !version(span[1])
            || span[0] < end || span[1] <= span[0] || span[1] > 12000) return false;
        end = span[1];
        return true;
      });
    });
}
