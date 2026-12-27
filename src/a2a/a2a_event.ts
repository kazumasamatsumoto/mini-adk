// 第 36 回: 受ける側が出す知らせ（A2A の出来事）を作る関数。
// 本物では adk-js/core/src/a2a/a2a_event.ts の TaskState（27〜36 行）・createTask（189 行）・createTaskWorkingEvent（216 行）・
// createTaskCompletedEvent（244 行）・createTaskArtifactUpdateEvent（269 行）・createTaskFailedEvent（303 行）・createTaskInputRequiredEvent（360 行）。
//
// 本物との違い:
//   - 本物の TaskState は enum。mini-adk は node で型を外して動かすので、同じ名前のオブジェクトにした
//   - metadata（ADK の会話の id など）は付けない。待ちの知らせに、何を待っているかは、まだ載らない（どちらも第 37 回の変換で）
//   - 細切れの答え（append・lastChunk）は無い
import { randomUUID } from 'node:crypto';
import type { Message, Part, Task, TaskArtifactUpdateEvent, TaskStatusUpdateEvent } from './types.ts';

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

/** 受ける側が出す知らせ。仕事そのもの・様子が変わった・できたものが増えた */
export type A2AEvent = Task | TaskStatusUpdateEvent | TaskArtifactUpdateEvent;

interface TaskIds {
  taskId: string;
  contextId: string;
}

/** 仕事を 1 つ作る。届いた頼みを、履歴の 1 つ目に入れる */
export function createTask({ taskId, contextId, message }: TaskIds & { message: Message }): Task {
  return {
    kind: 'task',
    id: taskId,
    contextId,
    history: [message],
    status: { state: TaskState.SUBMITTED, timestamp: new Date().toISOString() },
  };
}

export function createTaskWorkingEvent(ids: TaskIds): TaskStatusUpdateEvent {
  return createStatusUpdate(ids, TaskState.WORKING, false);
}

export function createTaskCompletedEvent(ids: TaskIds): TaskStatusUpdateEvent {
  return createStatusUpdate(ids, TaskState.COMPLETED, true);
}

/** 人の返事などを待って、止まった */
export function createTaskInputRequiredEvent(ids: TaskIds): TaskStatusUpdateEvent {
  return createStatusUpdate(ids, TaskState.INPUT_REQUIRED, true);
}

/** 失敗した。理由の文を、agent の発言として付ける */
export function createTaskFailedEvent({ error, ...ids }: TaskIds & { error: Error }): TaskStatusUpdateEvent {
  const event = createStatusUpdate(ids, TaskState.FAILED, true);
  event.status.message = {
    kind: 'message',
    messageId: randomUUID(),
    role: 'agent',
    ...ids,
    parts: [{ kind: 'text', text: error.message }],
  };
  return event;
}

/** できたもの（エージェントの答え）を 1 つ知らせる */
export function createTaskArtifactUpdateEvent({ parts, ...ids }: TaskIds & { parts: Part[] }): TaskArtifactUpdateEvent {
  return { kind: 'artifact-update', ...ids, artifact: { artifactId: randomUUID(), parts } };
}

function createStatusUpdate({ taskId, contextId }: TaskIds, state: string, final: boolean): TaskStatusUpdateEvent {
  return { kind: 'status-update', taskId, contextId, final, status: { state, timestamp: new Date().toISOString() } };
}
