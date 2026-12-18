// 第 9 回: セッションの出来事の列から、モデルへの依頼の contents を組み直す getContents。
// 本物では adk-js/core/src/agents/processors/content_processor_utils.ts の getContents（65〜113 行）。
// 本物は、一歩ごとに CONTENT_REQUEST_PROCESSOR（processors/content_request_processor.ts 151〜179 行）が
// invocationContext.session.events を渡して呼ぶ。
//
// 第 14 回: agentName を受け取るようにした。ほかのエージェントの出来事は、「For context:」で始まる user の発言に直す
// （本物の isEventFromAnotherAgent 510〜512 行・convertForeignEvent 570〜636 行）。
// ほかのエージェントの返事を role: 'model' のまま並べると、モデルは自分が言ったことだと読んでしまうため。
//
// 本物との違い: 本物は、枝（branch）の違う出来事を外し、関数の結果の並びを整え、adk- で始まる関数呼び出しの id を外し、
// 考えた過程（thought）の Part を見せないようにしてから並べる。mini-adk は、ほかのエージェントの発言を直すだけで、あとは写して順に並べる。
import type { Content } from '../../genai_types.ts';
import { createEvent } from '../../events/event.ts';
import type { Event } from '../../events/event.ts';

/** agentName を渡さなければ、第 13 回までと同じく、content を写して並べるだけ */
export function getContents(events: readonly Event[], agentName?: string): Content[] {
  const contents: Content[] = [];
  for (const includedEvent of events) {
    const event = agentName && isEventFromAnotherAgent(agentName, includedEvent) ? convertForeignEvent(includedEvent) : includedEvent;
    if (!event?.content) {
      continue;
    }
    contents.push(structuredClone(event.content));
  }
  return contents;
}

/** 自分でも user でもない author の出来事か */
function isEventFromAnotherAgent(agentName: string, event: Event): boolean {
  return !!agentName && event.author !== agentName && event.author !== 'user';
}

/**
 * ほかのエージェントの出来事を、user の発言の出来事に直す。Part は全部、文章にする:
 *   文章 → [名前] said: …、関数呼び出し → [名前] called tool `名前` with parameters: …、関数の結果 → [名前] tool `名前` returned result: …
 * 中身の無い出来事は、そのまま返す。直す Part が 1 つも無ければ undefined。
 */
function convertForeignEvent(event: Event): Event | undefined {
  if (!event.content?.parts?.length) {
    return event;
  }

  const content: Content = {
    role: 'user',
    parts: [
      {
        text: 'For context:',
      },
    ],
  };

  for (const part of event.content.parts) {
    if (part.functionCall) {
      content.parts?.push({
        text: `[${event.author}] called tool \`${part.functionCall.name}\` with parameters: ${JSON.stringify(part.functionCall.args)}`,
      });
    } else if (part.functionResponse) {
      content.parts?.push({
        text: `[${event.author}] tool \`${part.functionResponse.name}\` returned result: ${JSON.stringify(part.functionResponse.response)}`,
      });
    } else if (part.text) {
      content.parts?.push({
        text: `[${event.author}] said: ${part.text}`,
      });
    }
  }

  // 「For context:」しか無ければ、入れない
  if (content.parts!.length === 1) {
    return undefined;
  }

  return createEvent({
    invocationId: event.invocationId,
    author: 'user',
    content,
    branch: event.branch,
    timestamp: event.timestamp,
  });
}
