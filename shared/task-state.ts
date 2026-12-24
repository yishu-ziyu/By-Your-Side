export const LIVE_TASK_STATES = ['none', 'running', 'paused', 'interrupted', 'idle', 'cancelled', 'failed'] as const;
export type LiveTaskState = typeof LIVE_TASK_STATES[number];

export const QUEUED_TASK_STATES = ['queued', 'suspended', 'starting', 'running', 'completed', 'cancelled', 'failed', 'unknown'] as const;
export type QueuedTaskState = typeof QUEUED_TASK_STATES[number];

export const TASK_RECORD_STATES = ['queued', 'running', 'waiting', 'paused', 'interrupted', 'completed', 'cancelled', 'failed'] as const;
export type TaskRecordState = typeof TASK_RECORD_STATES[number];

export const TASK_OUTCOMES = ['complete', 'partial', 'stopped', 'error'] as const;
export type TaskOutcome = typeof TASK_OUTCOMES[number];

export function stateIs(state: LiveTaskState | null | undefined, ...wanted: LiveTaskState[]): boolean {
  return state != null && wanted.includes(state);
}

export function isLiveTaskState(value: unknown): value is LiveTaskState {
  return LIVE_TASK_STATES.some(state => state === value);
}

export function queueEndOf(live: LiveTaskState): Extract<QueuedTaskState, 'completed' | 'cancelled' | 'failed'> {
  return live === 'cancelled' || live === 'failed' ? live : 'completed';
}

export function recordStateOf(task: { live?: LiveTaskState; queued?: QueuedTaskState; checkedDone: boolean; resumable: () => boolean }): TaskRecordState {
  const { live, queued } = task;

  if (queued === 'cancelled' || live === 'cancelled') return 'cancelled';
  if (queued === 'queued') return 'queued';
  if (queued === 'suspended') return 'interrupted';
  if (live === 'paused') return 'paused';
  if (live === 'interrupted' || queued === 'unknown') return 'interrupted';
  if (live === 'failed' || live === 'running') return live;

  return task.checkedDone || live === 'idle' && !task.resumable() ? 'completed' : 'waiting';
}

export function outcomeOf(live: LiveTaskState, finished: boolean): TaskOutcome {
  if (live === 'cancelled') return 'stopped';
  if (live === 'failed') return 'error';

  return finished ? 'complete' : 'partial';
}

// WHY: 对话存档一直写 aborted / error。旧版读到不认识的词会把整个对话判为无法恢复，所以存档不换词，只在读写时换算。
const STORED_WORDS: Partial<Record<LiveTaskState, string>> = { cancelled: 'aborted', failed: 'error' };

export function toStoredState(live: LiveTaskState): string {
  return STORED_WORDS[live] ?? live;
}

export function fromStoredState(stored: unknown): unknown {
  return LIVE_TASK_STATES.find(live => STORED_WORDS[live] === stored) ?? stored;
}
