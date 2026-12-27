// 第 38 回: 返事から作った出来事に、返事の控え（仕事の番号・会話の番号など）を付ける係。
// 本物では adk-js/core/src/a2a/a2a_remote_agent_run_processor.ts の A2ARemoteAgentRunProcessor.updateCustomMetadata（246〜278 行）。
//
// 本物との違い:
//   - 細切れで届いた返事を溜めて 1 つにまとめる aggregatePartial（58〜152 行）は無い。mini-adk は、返事を 1 回で受け取る（message/send だけ）
//   - 送った頼み（a2a:request）は書かない。本物は、話し終わった印（turnComplete）のある出来事に書く。mini-adk には、その印が無い
import type { Event } from '../events/event.ts';
import { defineStateProperty } from '../sessions/internal_state.ts';
import { isTask } from './a2a_event.ts';
import type { A2AEvent } from './a2a_event.ts';
import { A2A_METADATA_KEY_PREFIX } from './metadata_converter_utils.ts';

export class A2ARemoteAgentRunProcessor {
  updateCustomMetadata(event: Event, response: A2AEvent): void {
    const toAdd: Record<string, unknown> = {
      response,
      task_id: isTask(response) ? response.id : response.taskId,
      context_id: response.contextId,
    };
    event.customMetadata ??= {};
    for (const [key, value] of Object.entries(toAdd)) {
      if (value) {
        defineStateProperty(event.customMetadata, `${A2A_METADATA_KEY_PREFIX}${key}`, value);
      }
    }
  }
}
