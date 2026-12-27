// 第 38 回: 会話の出来事の中から、遠くのエージェントへ送るものを選ぶ関数。
// 本物では adk-js/core/src/a2a/a2a_remote_agent_utils.ts の getUserFunctionCallAt（40〜83 行）・isFunctionCallEvent（92〜100 行）・
// isLocalErrorEvent（317〜322 行）・toMissingRemoteSessionParts（335〜396 行）・presentAsUserMessage（407〜454 行）。
//
// 本物との違い:
//   - 認証情報を送る中身から取り除く所（withoutCredentialParts。256〜287 行）は無い（mini-adk の会話に、認証のやりとりが無い）
//   - 直し方の差し替え（partConverter）は無い
import type { InvocationContext } from '../agents/invocation_context.ts';
import { createEvent } from '../events/event.ts';
import type { Event } from '../events/event.ts';
import type { Part } from '../genai_types.ts';
import type { Session } from '../sessions/session.ts';
import { AdkMetadataKeys, A2A_METADATA_KEY_PREFIX } from './metadata_converter_utils.ts';
import { toA2AParts } from './part_converter_utils.ts';
import type { Part as A2APart } from './types.ts';

/** 遠くのエージェントが待っていた、人の返事 */
export interface UserFunctionCall {
  response: Event;
  taskId: string;
  contextId: string;
}

/** index の出来事が、agentName の関数呼び出しへの返事なら、返事と、止まっている仕事の番号を返す */
export function getUserFunctionCallAt(session: Session, index: number, agentName: string): UserFunctionCall | undefined {
  const { events } = session;
  const candidate = events[index];
  if (candidate?.author !== 'user') {
    return undefined;
  }
  const fnCallIds = (candidate.content?.parts ?? []).map((part) => part.functionResponse?.id).filter((id) => !!id) as string[];
  for (let i = index - 1; i >= 0; i--) {
    const request = events[i]!;
    if (request.author !== agentName || !fnCallIds.some((callId) => isFunctionCallEvent(request, callId))) {
      continue;
    }
    const metadata = request.customMetadata ?? {};
    return {
      response: candidate,
      taskId: (metadata[AdkMetadataKeys.TASK_ID] as string) || '',
      contextId: (metadata[AdkMetadataKeys.CONTEXT_ID] as string) || '',
    };
  }
  return undefined;
}

export function isFunctionCallEvent(event: Event, callId: string): boolean {
  return (event.content?.parts ?? []).some((part) => part.functionCall?.id === callId);
}

/** 手元で作った、失敗の出来事か。相手の返事（a2a:response）が付いていないので、相手は、この回の話をまだ聞いていない */
function isLocalErrorEvent(event: Event): boolean {
  return !!event.errorMessage && event.customMetadata?.[`${A2A_METADATA_KEY_PREFIX}response`] === undefined;
}

/** 相手がまだ見ていない出来事の中身を、全部集める。相手との会話の番号も、控えから探す */
export function toMissingRemoteSessionParts(
  ctx: InvocationContext,
  session: Session,
): { parts: A2APart[]; contextId?: string } {
  const { events } = session;
  const peerName = ctx.agent?.name;
  let contextId: string | undefined;
  let lastRemoteResponseIndex = -1;

  // 後ろから見て、相手が最後に答えた所を探す
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!;
    if (event.author === peerName && !isLocalErrorEvent(event)) {
      lastRemoteResponseIndex = i;
      contextId = event.customMetadata?.[AdkMetadataKeys.CONTEXT_ID] as string | undefined;
      break;
    }
  }

  // その次から、最後まで
  const missingParts: A2APart[] = [];
  for (let event of events.slice(lastRemoteResponseIndex + 1)) {
    if (event.author !== 'user' && event.author !== peerName) {
      event = presentAsUserMessage(ctx, event);
    }
    missingParts.push(...toA2AParts(event.content?.parts, event.longRunningToolIds));
  }
  return { parts: missingParts, contextId };
}

/** ほかのエージェントの出来事を、「だれが、こう言った」という文章に直す。相手から見れば、どれも、頼む側から届いた話になる */
export function presentAsUserMessage(ctx: InvocationContext, agentEvent: Event): Event {
  const event = createEvent({ author: 'user', invocationId: ctx.invocationId });
  const { author } = agentEvent;
  const parts: Part[] = [{ text: 'For context:' }];

  for (const part of agentEvent.content?.parts ?? []) {
    if (part.thought) {
      continue;
    }
    if (part.text) {
      parts.push({ text: `[${author}] said: ${part.text}` });
    } else if (part.functionCall) {
      const { name, args } = part.functionCall;
      parts.push({ text: `[${author}] called tool ${name} with parameters: ${JSON.stringify(args)}` });
    } else if (part.functionResponse) {
      const { name, response } = part.functionResponse;
      parts.push({ text: `[${author}] ${name} tool returned result: ${JSON.stringify(response)}` });
    } else {
      parts.push(part);
    }
  }

  if (parts.length > 1) {
    event.content = { role: 'user', parts };
  }
  return event;
}
