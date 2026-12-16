// 第 7 回: モデルが頼んだ関数呼び出しを、道具を動かして、関数の結果の出来事にする。
// 本物では adk-js/core/src/agents/functions.ts の handleFunctionCallsAsync（347〜377 行）→ handleFunctionCallList（882〜984 行）
// → executeSingleFunctionCall（572〜764 行）→ callToolAsync（218〜241 行）→ tool.runAsync（228 行）。
// mini-adk は、handleFunctionCallList を handleFunctionCallsAsync の中にまとめた。
// 第 8 回: 道具に Context（actions を書く所）を渡し、結果を 1 つずつ createEvent で出来事にして（actions は道具が書いたもの）、
// mergeParallelFunctionResponseEvents（本物の 990〜1022 行）で 1 つにまとめるようにした。
// 第 11 回: 道具の Context に invocationContext を渡し、toolContext.state から session.state を読み書きできるようにした（本物の 582〜587 行）。
// 第 12 回: 実行の id とエージェントの名前を、InvocationContext から取るようにした（本物の 752・753 行。toolEventAuthor は 71〜73 行）。
import type { FunctionCall, FunctionResponse, Part } from '../genai_types.ts';
import { createEvent, getFunctionCalls } from '../events/event.ts';
import type { Event } from '../events/event.ts';
import { mergeEventActions } from '../events/event_actions.ts';
import type { BaseTool } from '../tools/base_tool.ts';
import { Context } from './context.ts';
import { toInvocationContext } from './invocation_context.ts';
import type { InvocationContext } from './invocation_context.ts';

/** handleFunctionCallsAsync に渡すもの。本物にはコールバック・filters などもある */
export interface HandleFunctionCallsParams {
  /** 第 12 回: 1 回の実行の箱。道具の Context が、これを指す。本物では省けない（第 7 回の呼び方のために、省けるようにした） */
  invocationContext?: InvocationContext;
  /** 関数呼び出しの入った、モデルの返事の出来事 */
  functionCallEvent: Event;
  /** 名前から道具を引く辞書（LlmRequest の toolsDict） */
  toolsDict: Record<string, BaseTool>;
  /** invocationContext を渡さないときの、結果の出来事の author（第 7 回の呼び方） */
  author?: string;
  /** invocationContext を渡さないときの、結果の出来事の invocationId。省けば空文字 */
  invocationId?: string;
}

/** 結果の出来事の author は、今のエージェントの名前（本物の 71〜73 行） */
function toolEventAuthor(invocationContext: InvocationContext): string {
  return invocationContext.agent?.name ?? '';
}

/**
 * 道具の戻り値を、関数の結果の response（オブジェクト）に直す。
 * 本物の normalizeCallbackResponse（functions.ts 424〜437 行）と、650〜658 行の「null なら { result: null }」をまとめたもの。
 */
function normalizeResponse(response: unknown): Record<string, unknown> {
  if (typeof response !== 'object' || response === null) {
    return { result: response };
  }
  if (Array.isArray(response)) {
    return { results: response };
  }
  return response as Record<string, unknown>;
}

/**
 * 関数呼び出し 1 つを動かし、関数の結果の出来事を返す。
 * 道具が見つからない・道具が投げたときも投げずに、エラーの文を結果にする（モデルに失敗を伝え、ループを続けるため）。
 */
async function executeSingleFunctionCall({
  invocationContext,
  functionCall,
  toolsDict,
  author,
}: {
  invocationContext: InvocationContext;
  functionCall: FunctionCall;
  toolsDict: Record<string, BaseTool>;
  author: string;
}): Promise<Event> {
  // 道具に渡す文脈。呼び出しごとに新しく作る。外側の箱は、写さずにそのまま渡す
  const toolContext = new Context({
    invocationContext,
    functionCallId: functionCall.id ? functionCall.id : undefined,
  });
  // 自分の項目だけを見る（toString などを道具と取り違えない）
  const tool =
    functionCall.name && Object.hasOwn(toolsDict, functionCall.name)
      ? toolsDict[functionCall.name]
      : undefined;

  if (!tool) {
    // 本物の answerUnresolvableCall と同じ文
    const toolName = functionCall.name || '<unnamed>';
    return buildResponseEvent(
      {
        id: functionCall.id,
        name: toolName,
        response: { error: `Function ${toolName} is not found in the toolsDict.` },
      },
      toolContext,
      author,
    );
  }

  // 道具には、モデルの引数の写しを渡す（本物も structuredClone）
  const functionArgs = functionCall.args ? structuredClone(functionCall.args) : {};

  let functionResponse: Record<string, unknown>;
  try {
    const rawFunctionResponse = await tool.runAsync({ args: functionArgs, toolContext });
    functionResponse = normalizeResponse(rawFunctionResponse);
  } catch (e: unknown) {
    // 本物も、プラグインが直さなければ { error: e.message }（674〜681 行）
    functionResponse = e instanceof Error ? { error: e.message } : { error: e };
  }

  return buildResponseEvent(
    { id: functionCall.id, name: tool.name, response: functionResponse },
    toolContext,
    author,
  );
}

/**
 * 関数の結果 1 つを、role が user の出来事にする。actions は、道具が toolContext に書いたもの。
 * 本物では executeSingleFunctionCall の終わりの return createEvent({…})（751〜763 行）と buildResponseEvent。
 */
function buildResponseEvent(
  functionResponse: FunctionResponse,
  toolContext: Context,
  author: string,
): Event {
  return createEvent({
    invocationId: toolContext.invocationId,
    author,
    content: { role: 'user', parts: [{ functionResponse }] },
    actions: toolContext.actions,
  });
}

/**
 * 出来事の中の関数呼び出しを全部動かし、結果を 1 つの出来事にまとめて返す。関数呼び出しが無ければ null。
 * 道具は同時に動かし（Promise.all）、結果は呼び出しの順に並べる（本物は Promise.allSettled と mergeParallelFunctionResponseEvents）。
 * 結果の出来事の role は 'user'。モデルから見ると、関数の結果は「こちら側からの発言」になる。
 */
export async function handleFunctionCallsAsync({
  invocationContext: givenContext,
  functionCallEvent,
  toolsDict,
  author,
  invocationId,
}: HandleFunctionCallsParams): Promise<Event | null> {
  const invocationContext = toInvocationContext(givenContext ?? { invocationId });
  const functionCalls = getFunctionCalls(functionCallEvent);
  if (functionCalls.length === 0) {
    return null;
  }
  const functionResponseEvents = await Promise.all(
    functionCalls.map((functionCall) =>
      executeSingleFunctionCall({
        invocationContext,
        functionCall,
        toolsDict,
        author: author ?? toolEventAuthor(invocationContext),
      }),
    ),
  );
  return mergeParallelFunctionResponseEvents(functionResponseEvents);
}

/**
 * 同時に動かした道具の結果の出来事を、1 つにまとめる。1 つならそのまま返す。
 * parts を順に並べ、actions は mergeEventActions で重ね、id は新しく、時刻は最初の出来事のもの。
 * 本物では functions.ts の mergeParallelFunctionResponseEvents（990〜1022 行）。
 */
export function mergeParallelFunctionResponseEvents(functionResponseEvents: Event[]): Event {
  if (!functionResponseEvents.length) {
    throw new Error('No function response events provided.');
  }

  if (functionResponseEvents.length === 1) {
    return functionResponseEvents[0]!;
  }
  const mergedParts: Part[] = [];
  for (const event of functionResponseEvents) {
    if (event.content && event.content.parts) {
      mergedParts.push(...event.content.parts);
    }
  }

  const baseEvent = functionResponseEvents[0]!;

  const actionsList = functionResponseEvents.map((event) => event.actions || {});
  const mergedActions = mergeEventActions(actionsList);

  return createEvent({
    invocationId: baseEvent.invocationId,
    author: baseEvent.author,
    branch: baseEvent.branch,
    content: { role: 'user', parts: mergedParts },
    actions: mergedActions,
    timestamp: baseEvent.timestamp,
  });
}
