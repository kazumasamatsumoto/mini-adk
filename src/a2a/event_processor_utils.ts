// 第 36 回: 動かし終わったときに、最後の様子（終わった・失敗した・待っている）を決める。
// 本物では adk-js/core/src/a2a/event_processor_utils.ts の getFinalTaskStatusUpdate（49〜100 行）と scanForPausedTaskEvent（102〜153 行）。
// 本物との違い: 認証の待ち（auth-required）は無い。待っている中身（関数呼び出し）は、まだ載せない（第 37 回）。
import type { Event } from '../events/event.ts';
import { createTaskCompletedEvent, createTaskFailedEvent, createTaskInputRequiredEvent } from './a2a_event.ts';
import type { ExecutorContext } from './executor_context.ts';
import type { TaskStatusUpdateEvent } from './types.ts';

export function getFinalTaskStatusUpdate(adkEvents: Event[], context: ExecutorContext): TaskStatusUpdateEvent {
  const { taskId, contextId } = context.requestContext;

  for (const adkEvent of adkEvents) {
    if (adkEvent.errorCode || adkEvent.errorMessage) {
      return createTaskFailedEvent({ taskId, contextId, error: new Error(adkEvent.errorMessage || adkEvent.errorCode) });
    }
  }

  // 長く走る道具の呼び出しがあれば、答えは、まだ出ていない
  if (adkEvents.some((adkEvent) => adkEvent.longRunningToolIds?.length)) {
    return createTaskInputRequiredEvent({ taskId, contextId });
  }
  return createTaskCompletedEvent({ taskId, contextId });
}
