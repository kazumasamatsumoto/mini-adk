// 第 36 回: 受ける側が出す知らせ（A2A の出来事）を作る関数。
// 第 37 回: メモ（metadata）を付けられるようにし、待っている中身も載せた。届いたものが何かを見分ける関数（isTask など）を足した。
// 本物では adk-js/core/src/a2a/a2a_event.ts の TaskState（27〜36 行）・isTaskStatusUpdateEvent から isTask まで（47〜74 行）・
// isFailedTaskStatusUpdateEvent（94 行）・getFailedTaskStatusUpdateEventError（139 行）・createTask（189 行）・createTaskWorkingEvent（216 行）・
// createTaskCompletedEvent（244 行）・createTaskArtifactUpdateEvent（269 行）・createTaskFailedEvent（303 行）・createTaskInputRequiredEvent（360 行）。
//
// 本物との違い:
//   - 本物の TaskState は enum。mini-adk は node で型を外して動かすので、同じ名前のオブジェクトにした
//   - 認証の待ち（createTaskAuthRequiredEvent）は無い
import { randomUUID } from 'node:crypto';
import type { Message, Metadata, Part, Task, TaskArtifactUpdateEvent, TaskStatusUpdateEvent } from './types.ts';

/** 仕事の様子の名前 */
export const TaskState = {
  SUBMITTED: 'submitted',
  WORKING: 'working',
  COMPLETED: 'completed',
  FAILED: 'failed',
  CANCELED: 'canceled',
  REJECTED: 'rejected',
  INPUT_REQUIRED: 'input-required',
  AUTH_REQUIRED: 'auth-required',
} as const;

/** 受ける側から届くもの。仕事そのもの・発言・様子が変わった・できたものが増えた */
export type A2AEvent = Task | Message | TaskStatusUpdateEvent | TaskArtifactUpdateEvent;

export const isTask = (event: A2AEvent): event is Task => event.kind === 'task';
export const isMessage = (event: A2AEvent): event is Message => event.kind === 'message';
export const isTaskStatusUpdateEvent = (event: A2AEvent): event is TaskStatusUpdateEvent => event.kind === 'status-update';
export const isTaskArtifactUpdateEvent = (event: A2AEvent): event is TaskArtifactUpdateEvent => event.kind === 'artifact-update';

/** 失敗した仕事か（仕事そのものでも、様子の知らせでも） */
export function isFailedTaskStatusUpdateEvent(event: Task | TaskStatusUpdateEvent): boolean {
  return event.status.state === TaskState.FAILED;
}

/** 失敗した仕事の、理由の文 */
export function getFailedTaskStatusUpdateEventError(event: Task | TaskStatusUpdateEvent): string | undefined {
  const part = event.status.message?.parts[0];
  return isFailedTaskStatusUpdateEvent(event) && part?.kind === 'text' ? part.text : undefined;
}

interface TaskIds {
  taskId: string;
  contextId: string;
  metadata?: Metadata;
}

/** 仕事を 1 つ作る。届いた頼みを、履歴の 1 つ目に入れる */
export function createTask({ taskId, contextId, message, metadata }: TaskIds & { message: Message }): Task {
  return {
    kind: 'task',
    id: taskId,
    contextId,
    history: [message],
    status: { state: TaskState.SUBMITTED, timestamp: new Date().toISOString() },
    metadata,
  };
}

export function createTaskWorkingEvent(ids: TaskIds): TaskStatusUpdateEvent {
  return createStatusUpdate(ids, TaskState.WORKING, false);
}

export function createTaskCompletedEvent(ids: TaskIds): TaskStatusUpdateEvent {
  return createStatusUpdate(ids, TaskState.COMPLETED, true);
}

/** 人の返事などを待って、止まった。何を待っているかを、agent の発言として付ける */
export function createTaskInputRequiredEvent({ parts, ...ids }: TaskIds & { parts: Part[] }): TaskStatusUpdateEvent {
  return createStatusUpdate(ids, TaskState.INPUT_REQUIRED, true, parts);
}

/** 失敗した。理由の文を、agent の発言として付ける */
export function createTaskFailedEvent({ error, ...ids }: TaskIds & { error: Error }): TaskStatusUpdateEvent {
  return createStatusUpdate(ids, TaskState.FAILED, true, [{ kind: 'text', text: error.message }]);
}

/** できたもの（エージェントの答えや、道具の呼び出し）を 1 つ知らせる */
export function createTaskArtifactUpdateEvent({
  parts,
  ...event
}: TaskIds & { parts: Part[]; append?: boolean; lastChunk?: boolean }): TaskArtifactUpdateEvent {
  return { kind: 'artifact-update', ...event, artifact: { artifactId: randomUUID(), parts } };
}

function createStatusUpdate({ taskId, contextId, metadata }: TaskIds, state: string, final: boolean, parts?: Part[]): TaskStatusUpdateEvent {
  const message = parts && { kind: 'message' as const, messageId: randomUUID(), role: 'agent' as const, taskId, contextId, parts };
  return { kind: 'status-update', taskId, contextId, final, status: { state, message, timestamp: new Date().toISOString() }, metadata };
}
