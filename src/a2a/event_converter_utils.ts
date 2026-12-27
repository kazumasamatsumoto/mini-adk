// 第 37 回: ADK の出来事（Event）と、A2A の発言・仕事・知らせを、行き来させる関数。
// 本物では adk-js/core/src/a2a/event_converter_utils.ts の toA2AMessage（62〜88 行）・toAdkEvent（105〜161 行）・messageToAdkEvent（163 行）・
// artifactUpdateToAdkEvent（204 行）・finalTaskStatusUpdateToAdkEvent（249 行）・taskStatusUpdateToAdkEvent（288 行）・taskToAdkEvent（326 行）・
// createAdkEventFromMetadata（447〜493 行）・convertA2APartsToAdkParts（495〜530 行）。
//
// 本物との違い:
//   - 直し方の差し替え（partConverter）は無い
//   - 話し終わった印（turnComplete）は、mini-adk の出来事に無いので、書かない
//   - 仕事に、できたものも様子の文も無いとき、履歴の最後の発言を読む所（377〜388 行）は無い
import { randomUUID } from 'node:crypto';
import { createEvent } from '../events/event.ts';
import type { Event } from '../events/event.ts';
import type { GenerateContentResponseUsageMetadata, Part } from '../genai_types.ts';
import { getErrorMessage } from '../utils/error_utils.ts';
import { logger } from '../utils/logger.ts';
import {
  TaskState,
  getFailedTaskStatusUpdateEventError,
  isFailedTaskStatusUpdateEvent,
  isMessage,
  isTask,
  isTaskArtifactUpdateEvent,
  isTaskStatusUpdateEvent,
} from './a2a_event.ts';
import type { A2AEvent } from './a2a_event.ts';
import { A2AMetadataKeys, getA2AEventMetadata } from './metadata_converter_utils.ts';
import type { SessionIds } from './metadata_converter_utils.ts';
import { toA2AParts, toGenAIPart } from './part_converter_utils.ts';
import type { Part as A2APart, Message, Task, TaskArtifactUpdateEvent, TaskStatusUpdateEvent } from './types.ts';

/** 出来事 1 つを、A2A の発言 1 つにする。中身は parts に、それ以外はメモに */
export function toA2AMessage(event: Event, session: SessionIds): Message {
  return {
    kind: 'message',
    messageId: randomUUID(),
    role: event.author === 'user' ? 'user' : 'agent',
    parts: toA2AParts(event.content?.parts, event.longRunningToolIds),
    metadata: getA2AEventMetadata(event, session),
  };
}

/** だれの出来事にするか。どれも、受け取った側が決める。相手のメモからは読まない */
interface LocalInfo {
  invocationId: string;
  author: string;
  branch?: string;
}

/** A2A で届いたもの 1 つを、出来事 1 つにする。載せるものが無ければ、何も返さない */
export function toAdkEvent(
  event: A2AEvent,
  invocationId: string,
  agentName: string,
  branch?: string,
): Event | undefined {
  const local: LocalInfo = { invocationId, author: agentName, branch };
  if (isMessage(event)) {
    return messageToAdkEvent(event, local);
  }
  if (isTask(event)) {
    return taskToAdkEvent(event, local);
  }
  if (isTaskArtifactUpdateEvent(event)) {
    return artifactUpdateToAdkEvent(event, local);
  }
  if (isTaskStatusUpdateEvent(event)) {
    return event.final ? finalTaskStatusUpdateToAdkEvent(event, local) : taskStatusUpdateToAdkEvent(event, local);
  }
  return undefined;
}

function messageToAdkEvent(msg: Message, local: LocalInfo): Event {
  const { parts, longRunningToolIds } = convertA2APartsToAdkParts(msg.parts);
  const role = msg.role === 'user' ? 'user' : 'model';
  return Object.assign(createAdkEventFromMetadata(msg), local, {
    content: parts.length > 0 ? { role, parts } : undefined,
    longRunningToolIds,
    partial: false,
  });
}

function artifactUpdateToAdkEvent(a2aEvent: TaskArtifactUpdateEvent, local: LocalInfo): Event | undefined {
  const { parts, longRunningToolIds } = convertA2APartsToAdkParts(a2aEvent.artifact.parts);
  // 最後のひと切れなら、中身が無くても「これで終わり」を伝える
  if (parts.length === 0 && !a2aEvent.lastChunk) {
    return undefined;
  }
  return Object.assign(createAdkEventFromMetadata(a2aEvent), local, {
    content: modelContent(parts),
    longRunningToolIds,
    partial: Boolean(a2aEvent.append) || !a2aEvent.lastChunk,
  });
}

function finalTaskStatusUpdateToAdkEvent(a2aEvent: TaskStatusUpdateEvent, local: LocalInfo): Event | undefined {
  const a2aParts = a2aEvent.status.message?.parts ?? [];
  if (a2aParts.length === 0) {
    return undefined;
  }
  const { parts, longRunningToolIds } = convertA2APartsToAdkParts(a2aParts);
  const failed = isFailedTaskStatusUpdateEvent(a2aEvent);
  return Object.assign(createAdkEventFromMetadata(a2aEvent), local, {
    errorMessage: getFailedTaskStatusUpdateEventError(a2aEvent),
    content: failed ? undefined : modelContent(parts),
    longRunningToolIds,
  });
}

function taskStatusUpdateToAdkEvent(a2aEvent: TaskStatusUpdateEvent, local: LocalInfo): Event | undefined {
  const { parts, longRunningToolIds } = convertA2APartsToAdkParts(a2aEvent.status.message?.parts ?? []);
  if (parts.length === 0) {
    return undefined;
  }
  return Object.assign(createAdkEventFromMetadata(a2aEvent), local, {
    content: modelContent(parts),
    longRunningToolIds,
    partial: true,
  });
}

/** 仕事 1 つを、出来事 1 つにする。できたものの中身を全部と、様子に付いた発言の中身を、順に並べる */
function taskToAdkEvent(a2aTask: Task, local: LocalInfo): Event | undefined {
  const artifactParts = (a2aTask.artifacts ?? []).flatMap((artifact) => artifact.parts);
  const statusParts = a2aTask.status.message?.parts ?? [];
  const { parts, longRunningToolIds } = convertA2APartsToAdkParts([...artifactParts, ...statusParts]);
  const failed = isFailedTaskStatusUpdateEvent(a2aTask);
  if (parts.length === 0 && !failed) {
    return undefined;
  }
  const adkEvent = Object.assign(createAdkEventFromMetadata(a2aTask), local, {
    content: failed ? undefined : modelContent(parts),
    errorMessage: getFailedTaskStatusUpdateEventError(a2aTask),
    longRunningToolIds,
  });
  if (a2aTask.status.state === TaskState.COMPLETED || a2aTask.status.state === TaskState.CANCELED) {
    // 遠くのエージェントの、最後の答え。手元のモデルに、もう一度言い直させない
    adkEvent.actions.skipSummarization = true;
  }
  return adkEvent;
}

function modelContent(parts: Part[]) {
  return parts.length > 0 ? { role: 'model', parts } : undefined;
}

/**
 * メモから、出来事の土台を作る。戻すのは、読んでも手元が動かされないものだけ。
 * 書いた人（author）・枝（branch）・渡す先（transferToAgent）は、メモにあっても戻さない。相手が好きに書けるので、信じると、
 * 相手がこちらの人のふりをしたり、こちらのエージェントを動かしたりできてしまう。
 */
function createAdkEventFromMetadata({ metadata = {} }: A2AEvent): Event {
  return createEvent({
    partial: metadata[A2AMetadataKeys.PARTIAL] as boolean | undefined,
    errorCode: metadata[A2AMetadataKeys.ERROR_CODE] as string | undefined,
    errorMessage: metadata[A2AMetadataKeys.ERROR_MESSAGE] as string | undefined,
    usageMetadata: metadata[A2AMetadataKeys.USAGE_METADATA] as GenerateContentResponseUsageMetadata | undefined,
    actions: { escalate: !!metadata[A2AMetadataKeys.ESCALATE] },
  });
}

/** 中身を 1 つずつ戻し、答えを待つ呼び出しの id を集める。戻せないものは、記録に書いて飛ばす */
function convertA2APartsToAdkParts(a2aParts: readonly A2APart[]): {
  parts: Part[];
  longRunningToolIds: string[];
} {
  const parts: Part[] = [];
  const longRunningToolIds = new Set<string>();
  for (const a2aPart of a2aParts) {
    try {
      const part = toGenAIPart(a2aPart);
      if (a2aPart.metadata?.[A2AMetadataKeys.IS_LONG_RUNNING] === true && part.functionCall?.id) {
        longRunningToolIds.add(part.functionCall.id);
      }
      parts.push(part);
    } catch (e) {
      logger.error(`Failed to convert A2A part: ${getErrorMessage(e)}`);
    }
  }
  return { parts, longRunningToolIds: [...longRunningToolIds] };
}
