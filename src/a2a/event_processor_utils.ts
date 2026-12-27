// 第 36 回: 動かし終わったときに、最後の様子（終わった・失敗した・待っている）を決める。
// 第 37 回: 待っているなら、何を待っているか（関数呼び出し）を載せる。メモ（metadata）も付ける。
// 本物では adk-js/core/src/a2a/event_processor_utils.ts の getFinalTaskStatusUpdate（49〜100 行）・scanForPausedTaskEvent（102〜153 行）・
// getLongRunnningFunctionCallId（155〜183 行）。
// 本物との違い: 認証の待ち（auth-required）は無い。
import type { Event } from '../events/event.ts';
import { createEventActions } from '../events/event_actions.ts';
import type { Part } from '../genai_types.ts';
import { createTaskCompletedEvent, createTaskFailedEvent, createTaskInputRequiredEvent } from './a2a_event.ts';
import type { ExecutorContext } from './executor_context.ts';
import { getA2AEventMetadata, getA2AEventMetadataFromActions, getA2ASessionMetadata } from './metadata_converter_utils.ts';
import { toA2AParts } from './part_converter_utils.ts';
import type { TaskStatusUpdateEvent } from './types.ts';

export function getFinalTaskStatusUpdate(adkEvents: Event[], context: ExecutorContext): TaskStatusUpdateEvent {
  const { taskId, contextId } = context.requestContext;
  const finalEventActions = createEventActions();

  for (const adkEvent of adkEvents) {
    if (adkEvent.errorCode || adkEvent.errorMessage) {
      const metadata = { ...getA2AEventMetadata(adkEvent, context), ...getA2AEventMetadataFromActions(finalEventActions) };
      return createTaskFailedEvent({ taskId, contextId, error: new Error(adkEvent.errorMessage || adkEvent.errorCode), metadata });
    }
    finalEventActions.escalate = finalEventActions.escalate || adkEvent.actions.escalate;
    finalEventActions.transferToAgent = adkEvent.actions.transferToAgent || finalEventActions.transferToAgent;
  }

  const metadata = { ...getA2ASessionMetadata(context), ...getA2AEventMetadataFromActions(finalEventActions) };
  const pending = findPendingParts(adkEvents);
  if (pending.size > 0) {
    return createTaskInputRequiredEvent({ taskId, contextId, parts: toA2AParts([...pending.values()], [...pending.keys()]), metadata });
  }
  return createTaskCompletedEvent({ taskId, contextId, metadata });
}

/** 長く走る道具の呼び出しを、id ごとに 1 つ集める。あれば、答えは、まだ出ていない */
function findPendingParts(adkEvents: Event[]): Map<string, Part> {
  const pending = new Map<string, Part>();
  for (const { content, longRunningToolIds = [] } of adkEvents) {
    for (const part of content?.parts ?? []) {
      const id = part.functionCall?.id ?? part.functionResponse?.id;
      if (id && longRunningToolIds.includes(id) && !pending.has(id)) {
        pending.set(id, part);
      }
    }
  }
  return pending;
}
