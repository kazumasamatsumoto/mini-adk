// 第 7 回: モデルが頼んだ関数呼び出しを、道具を動かして、関数の結果の出来事にする。
// 本物では adk-js/core/src/agents/functions.ts の handleFunctionCallsAsync（347〜377 行）→ handleFunctionCallList（882〜984 行）
// → executeSingleFunctionCall（572〜764 行）→ callToolAsync（218〜241 行）→ tool.runAsync（228 行）。
// mini-adk は、handleFunctionCallList を handleFunctionCallsAsync の中にまとめた。
// 第 8 回: 道具に Context（actions を書く所）を渡し、結果を 1 つずつ createEvent で出来事にして（actions は道具が書いたもの）、
// mergeParallelFunctionResponseEvents（本物の 990〜1022 行）で 1 つにまとめるようにした。
// 第 11 回: 道具の Context に invocationContext を渡し、toolContext.state から session.state を読み書きできるようにした（本物の 582〜587 行）。
// 第 12 回: 実行の id とエージェントの名前を、InvocationContext から取るようにした（本物の 752・753 行。toolEventAuthor は 71〜73 行）。
// 第 13 回: 道具の前後のコールバックを呼ぶようにした（前は本物の 623〜637 行、後は 700〜718 行）。
// コールバックは投げることがあるので、待ち方を Promise.allSettled にした（本物の 917〜946 行。始めた呼び出しが全部終わるのを待ってから投げる）。
// 第 22 回: コールバックの前に、箱の中のプラグインを呼ぶ（道具の前 612〜617 行・後 690〜696 行・投げたとき 661〜667 行・道具が無いとき 524〜530 行）。
// 第 26 回: 長く走る道具の呼び出しの id を集める getLongRunningFunctionCalls（本物の 99〜115 行）を足した。
// 長く走る道具が何も返さなかったら、結果の出来事を作らない（本物の 652〜658・727〜745・947〜956 行）。
// 第 28 回: 届いた関数の返事から、もとの呼び出しの出来事を id で探す findEventByFunctionCallId・findMatchingFunctionCall（本物の 1256〜1390 行）を足した。
import type { FunctionCall, FunctionResponse, Part } from '../genai_types.ts';
import { createEvent, getFunctionCalls, getFunctionResponses } from '../events/event.ts';
import type { Event } from '../events/event.ts';
import { isDefaultEventActions, mergeEventActions } from '../events/event_actions.ts';
import { BaseTool } from '../tools/base_tool.ts';
import { Context } from './context.ts';
import { toInvocationContext } from './invocation_context.ts';
import type { InvocationContext } from './invocation_context.ts';
import type { SingleAfterToolCallback, SingleBeforeToolCallback } from './llm_agent.ts';

/** handleFunctionCallsAsync に渡すもの。本物には filters などもある */
export interface HandleFunctionCallsParams {
  /** 第 12 回: 1 回の実行の箱。道具の Context が、これを指す。本物では省けない（第 7 回の呼び方のために、省けるようにした） */
  invocationContext?: InvocationContext;
  /** 関数呼び出しの入った、モデルの返事の出来事 */
  functionCallEvent: Event;
  /** 名前から道具を引く辞書（LlmRequest の toolsDict） */
  toolsDict: Record<string, BaseTool>;
  /** 第 13 回: 道具の前と後のコールバック。本物では省けない（前の回の呼び方のために、省けるようにした） */
  beforeToolCallbacks?: SingleBeforeToolCallback[];
  afterToolCallbacks?: SingleAfterToolCallback[];
  /** invocationContext を渡さないときの、結果の出来事の author（第 7 回の呼び方） */
  author?: string;
  /** invocationContext を渡さないときの、結果の出来事の invocationId。省けば空文字 */
  invocationId?: string;
}

/** 第 26 回: 関数呼び出しのうち、長く走る道具の呼び出しの id を集める。印（Event の longRunningToolIds）になる */
export function getLongRunningFunctionCalls(
  functionCalls: FunctionCall[],
  toolsDict: Record<string, BaseTool>,
): Set<string> {
  const longRunningToolIds = new Set<string>();
  for (const functionCall of functionCalls) {
    if (
      functionCall.name &&
      Object.hasOwn(toolsDict, functionCall.name) &&
      toolsDict[functionCall.name]!.isLongRunning &&
      functionCall.id
    ) {
      longRunningToolIds.add(functionCall.id);
    }
  }
  return longRunningToolIds;
}

/** 結果の出来事の author は、今のエージェントの名前（本物の 71〜73 行） */
function toolEventAuthor(invocationContext: InvocationContext): string {
  return invocationContext.agent?.name ?? '';
}

/**
 * コールバックや道具の戻り値を、関数の結果の response（オブジェクト）に直す。null と undefined は「返していない」。
 * 本物の normalizeCallbackResponse（functions.ts 424〜437 行）。
 */
function normalizeCallbackResponse(response: unknown): Record<string, unknown> | undefined {
  if (response == null) {
    return undefined;
  }
  if (typeof response !== 'object') {
    return { result: response };
  }
  if (Array.isArray(response)) {
    return { results: response };
  }
  return response as Record<string, unknown>;
}

/**
 * 第 22 回: 名前の道具が無いとき、プラグインに見せるための身代わり。動かすと、見つからないというエラーを投げる。
 * 本物の ToolNotFoundPlaceholder（functions.ts 475〜488 行）。
 */
class ToolNotFoundPlaceholder extends BaseTool {
  private readonly resolutionError: Error;

  constructor(name: string, resolutionError: Error) {
    super({ name, description: 'Tool not found' });
    this.resolutionError = resolutionError;
  }

  override async runAsync(): Promise<never> {
    throw this.resolutionError;
  }
}

/**
 * 関数呼び出し 1 つを動かし、関数の結果の出来事を返す。
 * 道具が見つからない・道具が投げたときも投げずに、エラーの文を結果にする（モデルに失敗を伝え、ループを続けるため）。
 * 第 26 回: 長く走る道具が何も返さなければ、結果の出来事は無い（null）。
 */
async function executeSingleFunctionCall({
  invocationContext,
  functionCall,
  toolsDict,
  beforeToolCallbacks,
  afterToolCallbacks,
  author,
}: {
  invocationContext: InvocationContext;
  functionCall: FunctionCall;
  toolsDict: Record<string, BaseTool>;
  beforeToolCallbacks: SingleBeforeToolCallback[];
  afterToolCallbacks: SingleAfterToolCallback[];
  author: string;
}): Promise<Event | null> {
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

  // 道具には、モデルの引数の写しを渡す（本物も structuredClone）
  const functionArgs = functionCall.args ? structuredClone(functionCall.args) : {};

  if (!tool) {
    // 本物の answerUnresolvableCall（499〜555 行）と同じ文。先にプラグインに聞く
    const toolName = functionCall.name || '<unnamed>';
    const error = new Error(`Function ${toolName} is not found in the toolsDict.`);
    const onToolErrorResponse = await invocationContext.pluginManager.runOnToolErrorCallback({
      tool: new ToolNotFoundPlaceholder(toolName, error),
      toolArgs: functionArgs,
      toolContext,
      error,
    });
    return buildResponseEvent(
      {
        id: functionCall.id,
        name: toolName,
        response: onToolErrorResponse ?? { error: error.message },
      },
      toolContext,
      author,
    );
  }

  // 道具の前。先にプラグイン。args は道具と同じものなので、書き換えると道具に届く
  let functionResponse = normalizeCallbackResponse(
    await invocationContext.pluginManager.runBeforeToolCallback({ tool, toolArgs: functionArgs, toolContext }),
  );

  // プラグインが何も返さなかったときだけ、コールバック。はじめに何か返したもので止まる
  if (functionResponse == null) {
    for (const callback of beforeToolCallbacks) {
      functionResponse = normalizeCallbackResponse(await callback({ tool, args: functionArgs, context: toolContext }));
      if (functionResponse != null) {
        break;
      }
    }
  }

  // プラグインも、前のコールバックも、何も返さなかったときだけ、道具を動かす
  if (functionResponse == null) {
    try {
      const rawFunctionResponse = await tool.runAsync({ args: functionArgs, toolContext });
      // 第 26 回: 長く走る道具が何も返さなかったら、undefined のまま下へ（下で、結果の出来事を作らない）
      if (rawFunctionResponse == null && !tool.isLongRunning) {
        functionResponse = { result: rawFunctionResponse };
      } else {
        functionResponse = normalizeCallbackResponse(rawFunctionResponse);
      }
    } catch (e: unknown) {
      // プラグインが直さなければ { error: e.message }（本物の 660〜682 行）
      if (e instanceof Error) {
        const onToolErrorResponse = await invocationContext.pluginManager.runOnToolErrorCallback({
          tool,
          toolArgs: functionArgs,
          toolContext,
          error: e,
        });
        functionResponse = normalizeCallbackResponse(onToolErrorResponse) ?? { error: e.message };
      } else {
        functionResponse = { error: e };
      }
    }
  }

  // 道具の後。先にプラグイン、次にコールバック。前で結果が返ったときも、道具が投げたときも呼ぶ。結果が無ければ {} を見せる
  const callbackResult = functionResponse ?? {};
  let alteredFunctionResponse = normalizeCallbackResponse(
    await invocationContext.pluginManager.runAfterToolCallback({
      tool,
      toolArgs: functionArgs,
      toolContext,
      result: callbackResult,
    }),
  );
  if (alteredFunctionResponse == null) {
    for (const callback of afterToolCallbacks) {
      alteredFunctionResponse = normalizeCallbackResponse(
        await callback({ tool, args: functionArgs, context: toolContext, response: callbackResult }),
      );
      if (alteredFunctionResponse != null) {
        break;
      }
    }
  }
  functionResponse = alteredFunctionResponse ?? functionResponse;

  // 第 26 回: 長く走る道具は、何も返さなくてよい。答えは後から来るので、結果の出来事を作らない
  if (tool.isLongRunning && functionResponse == null) {
    // 道具が actions に書いたもの（state の変更など）だけは、中身の無い出来事で運ぶ
    if (!isDefaultEventActions(toolContext.actions)) {
      return createEvent({
        invocationId: toolContext.invocationId,
        author,
        actions: toolContext.actions,
        branch: toolContext.invocationContext.branch,
      });
    }
    return null;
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
    // 第 15 回: 箱の枝を付ける（本物の 762 行）
    branch: toolContext.invocationContext.branch,
  });
}

/**
 * 出来事の中の関数呼び出しを全部動かし、結果を 1 つの出来事にまとめて返す。関数呼び出しが無ければ null。
 * 第 26 回: 結果が 1 つも無いとき（どれも長く走る道具で、何も返さなかった）も null。
 * 道具は同時に動かし（Promise.allSettled）、結果は呼び出しの順に並べる。コールバックが投げたら、全部終わるのを待ってから投げる。
 * 結果の出来事の role は 'user'。モデルから見ると、関数の結果は「こちら側からの発言」になる。
 */
export async function handleFunctionCallsAsync({
  invocationContext: givenContext,
  functionCallEvent,
  toolsDict,
  beforeToolCallbacks = [],
  afterToolCallbacks = [],
  author,
  invocationId,
}: HandleFunctionCallsParams): Promise<Event | null> {
  const invocationContext = toInvocationContext(givenContext ?? { invocationId });
  const functionCalls = getFunctionCalls(functionCallEvent);
  if (functionCalls.length === 0) {
    return null;
  }
  const settledResults = await Promise.allSettled(
    functionCalls.map((functionCall) =>
      executeSingleFunctionCall({
        invocationContext,
        functionCall,
        toolsDict,
        beforeToolCallbacks,
        afterToolCallbacks,
        author: author ?? toolEventAuthor(invocationContext),
      }),
    ),
  );
  const functionResponseEvents: Event[] = [];
  for (const result of settledResults) {
    if (result.status === 'rejected') {
      throw result.reason;
    }
    if (result.value !== null) {
      functionResponseEvents.push(result.value);
    }
  }
  if (functionResponseEvents.length === 0) {
    return null;
  }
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

/** 第 28 回: この id の関数呼び出しが入った出来事を、後ろから探す（本物の 1256〜1271 行） */
export function findEventByFunctionCallId(
  events: readonly Event[],
  functionCallId: string,
  endIndex: number = events.length,
): Event | undefined {
  for (let i = endIndex - 1; i >= 0; i--) {
    const event = events[i]!;
    for (const functionCall of getFunctionCalls(event)) {
      if (functionCall.id === functionCallId) {
        return event;
      }
    }
  }
  return undefined;
}

/** 最後の出来事の返事を 1 つずつ、もとの呼び出しと合わせる。違う 2 人の呼び出しへの返事が混ざっていたら、その 2 人も返す（本物の 1300〜1342 行） */
function resolveFunctionResponseMatch(
  events: readonly Event[],
  functionResponseEvent: Event | undefined = events.at(-1),
): { resolved: Event | undefined; conflictingAuthors: [string, string] | undefined } {
  let resolved: Event | undefined;
  let conflictingAuthors: [string, string] | undefined;
  if (!functionResponseEvent) {
    return { resolved, conflictingAuthors };
  }

  const responseIndex = events.lastIndexOf(functionResponseEvent);
  const endIndex = responseIndex === -1 ? events.length : responseIndex;
  for (const functionResponse of getFunctionResponses(functionResponseEvent)) {
    if (!functionResponse.id) {
      continue;
    }
    const match = findEventByFunctionCallId(events, functionResponse.id, endIndex);
    if (!match) {
      continue;
    }
    if (!conflictingAuthors && resolved && resolved.author !== match.author) {
      conflictingAuthors = [resolved.author ?? '', match.author ?? ''];
    }
    resolved = match;
  }
  return { resolved, conflictingAuthors };
}

/** 第 28 回: 関数の返事（省けば、最後の出来事）が答えている、関数呼び出しの出来事を返す（本物の 1367〜1372 行） */
export function findMatchingFunctionCall(events: readonly Event[], functionResponseEvent?: Event): Event | undefined {
  return resolveFunctionResponseMatch(events, functionResponseEvent).resolved;
}

/** 第 28 回: 最後の出来事が、違う 2 人の呼び出しに答えていたら、その 2 人の名前（本物の 1386〜1390 行） */
export function getConflictingFunctionResponseAuthors(events: readonly Event[]): [string, string] | undefined {
  return resolveFunctionResponseMatch(events).conflictingAuthors;
}
