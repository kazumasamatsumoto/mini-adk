// 第 7 回: モデルが頼んだ関数呼び出しを、道具を動かして、関数の結果の出来事にする。
// 本物では adk-js/core/src/agents/functions.ts の handleFunctionCallsAsync（347〜377 行）→ handleFunctionCallList（882〜984 行）
// → executeSingleFunctionCall（572〜764 行）→ callToolAsync（218〜241 行）→ tool.runAsync（228 行）。
// mini-adk は、handleFunctionCallList を handleFunctionCallsAsync の中にまとめた。
import type { FunctionCall, Part } from '../genai_types.ts';
import { getFunctionCalls } from '../events/event.ts';
import type { Event } from '../events/event.ts';
import type { BaseTool } from '../tools/base_tool.ts';

/** handleFunctionCallsAsync に渡すもの。本物には invocationContext・コールバック・filters などもある */
export interface HandleFunctionCallsParams {
  /** 関数呼び出しの入った、モデルの返事の出来事 */
  functionCallEvent: Event;
  /** 名前から道具を引く辞書（LlmRequest の toolsDict） */
  toolsDict: Record<string, BaseTool>;
  /** 結果の出来事の author（エージェントの名前。本物は toolEventAuthor(invocationContext)） */
  author: string;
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
 * 関数呼び出し 1 つを動かし、関数の結果の Part を返す。
 * 道具が見つからない・道具が投げたときも投げずに、エラーの文を結果にする（モデルに失敗を伝え、ループを続けるため）。
 */
async function executeSingleFunctionCall({
  functionCall,
  toolsDict,
}: {
  functionCall: FunctionCall;
  toolsDict: Record<string, BaseTool>;
}): Promise<Part> {
  // 名前はモデルが作ったもの。toString のような名前が Object.prototype から引けないよう、自分の項目だけを見る
  const tool =
    functionCall.name && Object.hasOwn(toolsDict, functionCall.name)
      ? toolsDict[functionCall.name]
      : undefined;

  if (!tool) {
    // 本物の answerUnresolvableCall（499〜555 行）と同じ文
    const toolName = functionCall.name || '<unnamed>';
    return {
      functionResponse: {
        id: functionCall.id,
        name: toolName,
        response: { error: `Function ${toolName} is not found in the toolsDict.` },
      },
    };
  }

  // 道具には、モデルの引数の写しを渡す（本物も structuredClone）
  const functionArgs = functionCall.args ? structuredClone(functionCall.args) : {};

  let functionResponse: Record<string, unknown>;
  try {
    const rawFunctionResponse = await tool.runAsync({ args: functionArgs });
    functionResponse = normalizeResponse(rawFunctionResponse);
  } catch (e: unknown) {
    // 本物も、プラグインが直さなければ { error: e.message }（674〜681 行）
    functionResponse = e instanceof Error ? { error: e.message } : { error: e };
  }

  return {
    functionResponse: {
      id: functionCall.id,
      name: tool.name,
      response: functionResponse,
    },
  };
}

/**
 * 出来事の中の関数呼び出しを全部動かし、結果を 1 つの出来事にまとめて返す。関数呼び出しが無ければ null。
 * 道具は同時に動かし（Promise.all）、結果は呼び出しの順に並べる（本物は Promise.allSettled と mergeParallelFunctionResponseEvents）。
 * 結果の出来事の role は 'user'。モデルから見ると、関数の結果は「こちら側からの発言」になる。
 */
export async function handleFunctionCallsAsync({
  functionCallEvent,
  toolsDict,
  author,
}: HandleFunctionCallsParams): Promise<Event | null> {
  const functionCalls = getFunctionCalls(functionCallEvent);
  if (functionCalls.length === 0) {
    return null;
  }
  const parts = await Promise.all(
    functionCalls.map((functionCall) => executeSingleFunctionCall({ functionCall, toolsDict })),
  );
  return {
    author,
    content: { role: 'user', parts },
  };
}
