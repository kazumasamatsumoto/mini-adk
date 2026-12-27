// 第 9 回: セッションの出来事の列から、モデルへの依頼の contents を組み直す getContents。
// 本物では adk-js/core/src/agents/processors/content_processor_utils.ts の getContents（65〜113 行）。
// 本物は、一歩ごとに CONTENT_REQUEST_PROCESSOR（processors/content_request_processor.ts 151〜179 行）が
// invocationContext.session.events を渡して呼ぶ。
//
// 第 14 回: agentName を受け取るようにした。ほかのエージェントの出来事は、「For context:」で始まる user の発言に直す
// （本物の isEventFromAnotherAgent 510〜512 行・convertForeignEvent 570〜636 行）。
// ほかのエージェントの返事を role: 'model' のまま並べると、モデルは自分が言ったことだと読んでしまうため。
//
// 第 15 回: 今の枝（currentBranch）を受け取るようにした。兄弟の枝の出来事は外す（本物の isEventBelongsToBranch 115〜121 行 → utils/branch_trie.ts の isSegmentPrefix）。
// ParallelAgent が同時に回す子どうしが、互いの途中の発言を読まないようにするため。
//
// 第 28 回: あとから届いた関数の返事を、もとの呼び出しのすぐ後ろに並べ直す。途中の状態（「承認待ち」）と、あとの返事が同じ id なら、あとの方だけを残す
// （本物の rearrangeEventsForLatestFunctionResponse 715〜820 行・rearrangeEventsForAsyncFunctionResponsesInHistory 833〜901 行・mergeFunctionResponseEvents 663〜710 行）。
//
// 第 31 回: 今の番の発言だけを読む getCurrentTurnContents（348〜388 行）を足した。
//
// 第 33 回: ワークフローが人に頼んだ出来事と、その返事は、モデルに見せない（isRequestInputEvent。315〜328 行）。モデルが頼んだものではないため。
//
// 本物との違い: 本物は、adk- で始まる関数呼び出しの id を外し、
// 考えた過程（thought）の Part を見せないようにしてから並べる。mini-adk は、どちらもしない。
import type { Content } from '../../genai_types.ts';
import { createEvent, getFunctionCalls, getFunctionResponses } from '../../events/event.ts';
import type { Event } from '../../events/event.ts';
import { REQUEST_INPUT_FUNCTION_CALL_NAME } from '../framework_function_calls.ts';
import { isSegmentPrefix } from '../../utils/branch_trie.ts';

/** agentName を渡さなければ、第 13 回までと同じく、content を写して並べるだけ。currentBranch を渡さなければ、全部の枝を読む */
export function getContents(events: readonly Event[], agentName?: string, currentBranch?: string): Content[] {
  const filteredEvents: Event[] = [];
  for (const includedEvent of events) {
    if (!isEventBelongsToBranch(includedEvent, currentBranch) || isRequestInputEvent(includedEvent)) {
      continue;
    }
    const event = agentName && isEventFromAnotherAgent(agentName, includedEvent) ? convertForeignEvent(includedEvent) : includedEvent;
    if (event) {
      filteredEvents.push(event);
    }
  }

  // 第 28 回: 関数の返事を、もとの呼び出しのすぐ後ろへ
  let resultEvents = rearrangeEventsForLatestFunctionResponse(filteredEvents);
  resultEvents = rearrangeEventsForAsyncFunctionResponsesInHistory(resultEvents);
  return resultEvents.flatMap((event) => (event.content ? [structuredClone(event.content)] : []));
}

/** 第 33 回: 人への頼み（adk_request_input）か、その返事か（本物の 315〜328 行） */
function isRequestInputEvent(event: Event): boolean {
  return [...getFunctionCalls(event), ...getFunctionResponses(event)].some(({ name }) => name === REQUEST_INPUT_FUNCTION_CALL_NAME);
}

/**
 * 第 31 回: 今の番の発言だけ。後ろから見て、はじめの user（か、ほかの係）の発言を、番の始まりとする（本物の 348〜388 行）。
 * その発言が関数の返事なら、もとの呼び出しまで、始まりを戻す（turnStart。431〜453 行）。
 */
export function getCurrentTurnContents(events: readonly Event[], agentName: string, currentBranch?: string): Content[] {
  const anchor = events.findLastIndex(
    (event) =>
      !!event.content?.parts?.length &&
      isEventBelongsToBranch(event, currentBranch) &&
      !isRequestInputEvent(event) &&
      (event.author === 'user' || (isEventFromAnotherAgent(agentName, event) && !!convertForeignEvent(event))),
  );
  if (anchor === -1) {
    return [];
  }
  const answered = new Set(events.slice(anchor).flatMap((event) => getFunctionResponses(event).flatMap((response) => response.id ?? [])));
  const callIndex = events.findIndex((event) => getFunctionCalls(event).some((call) => call.id && answered.has(call.id)));
  const start = callIndex === -1 ? anchor : Math.min(anchor, callIndex);
  return getContents(events.slice(start), agentName, currentBranch);
}

/**
 * 第 28 回: 最後の出来事が関数の返事で、もとの呼び出しとの間に何か挟まっていたら、間を外して、呼び出しのすぐ後ろに置く。
 * 間にあった同じ呼び出しへの返事（途中の状態）は、1 つにまとめる（本物の 715〜820 行）。
 */
function rearrangeEventsForLatestFunctionResponse(events: Event[]): Event[] {
  const latestEvent = events.at(-1);
  const responseIds = new Set(latestEvent ? getFunctionResponses(latestEvent).flatMap((response) => response.id ?? []) : []);
  if (!latestEvent || responseIds.size === 0) {
    return events;
  }

  const answers = (event: Event) => getFunctionCalls(event).some((call) => call.id && responseIds.has(call.id));
  // すぐ前が、もとの呼び出しなら、直すことは無い
  const secondLatestEvent = events.at(-2);
  if (!secondLatestEvent || answers(secondLatestEvent)) {
    return events;
  }

  const callIndex = events.findLastIndex(answers);
  if (callIndex === -1) {
    throw new Error(`No function call event found for function responses ids: ${[...responseIds].join(', ')}`);
  }
  const callIds = new Set(getFunctionCalls(events[callIndex]!).map((call) => call.id));
  if (![...responseIds].every((id) => callIds.has(id))) {
    throw new Error(
      'Last response event should only contain the responses for the function calls in the same function call event.' +
        ` Function call ids found : ${[...callIds].join(', ')}, function response ids provided: ${[...responseIds].join(', ')}`,
    );
  }

  const responseEvents = events
    .slice(callIndex + 1, -1)
    .filter((event) => getFunctionResponses(event).some((response) => response.id && callIds.has(response.id)));
  return [...events.slice(0, callIndex + 1), mergeFunctionResponseEvents([...responseEvents, latestEvent])];
}

/** 第 28 回: 履歴の途中の返事も、もとの呼び出しのすぐ後ろへ。同じ id の返事が 2 つあれば、あとの方だけ。呼び出しの無い返事は入れない（本物の 833〜901 行） */
function rearrangeEventsForAsyncFunctionResponsesInHistory(events: Event[]): Event[] {
  const responseIndexById = new Map<string, number>();
  for (const [index, event] of events.entries()) {
    for (const response of getFunctionResponses(event)) {
      if (response.id) {
        responseIndexById.set(response.id, index);
      }
    }
  }

  const resultEvents: Event[] = [];
  for (const event of events) {
    // 返事は、もとの呼び出しの所で並べるので、ここでは飛ばす
    if (getFunctionResponses(event).length > 0) {
      continue;
    }

    resultEvents.push(event);
    const indices = new Set<number>();
    for (const call of getFunctionCalls(event)) {
      const index = call.id ? responseIndexById.get(call.id) : undefined;
      if (index !== undefined) {
        indices.add(index);
      }
    }
    const responseEvents = [...indices].sort((a, b) => a - b).map((index) => events[index]!);
    if (responseEvents.length === 1) {
      resultEvents.push(responseEvents[0]!);
    } else if (responseEvents.length > 1) {
      resultEvents.push(mergeFunctionResponseEvents(responseEvents));
    }
  }
  return resultEvents;
}

/** 第 28 回: 同じ呼び出しへの返事の出来事を、1 つにまとめる。同じ id なら、あとの返事で置き換える（本物の 663〜710 行） */
export function mergeFunctionResponseEvents(events: readonly Event[]): Event {
  if (events.length === 0) {
    throw new Error('Cannot merge an empty list of events.');
  }

  const mergedEvent = createEvent({ ...events[0], content: structuredClone(events[0]!.content) });
  const mergedParts = mergedEvent.content?.parts;
  if (!mergedParts?.length) {
    throw new Error('There should be at least one function_response part.');
  }

  for (const event of events.slice(1)) {
    for (const part of structuredClone(event.content?.parts ?? [])) {
      const id = part.functionResponse?.id;
      const existingIndex = id ? mergedParts.findIndex((merged) => merged.functionResponse?.id === id) : -1;
      if (existingIndex === -1) {
        mergedParts.push(part);
      } else {
        mergedParts[existingIndex] = part;
      }
    }
  }
  return mergedEvent;
}

/** 今の枝から見える出来事か。今の枝が無い・出来事に枝が無いなら見える（本物の 115〜121 行） */
function isEventBelongsToBranch(event: Event, currentBranch?: string): boolean {
  return !currentBranch || !event.branch || isSegmentPrefix(currentBranch, event.branch);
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
