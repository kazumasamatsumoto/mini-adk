// 第 23 回: ログのプラグインの部品。道具の結果が失敗かを見分ける所と、同じ失敗を 2 回書かないための印。
// 本物では adk-js/core/src/plugins/_callback_helpers.ts（338 行）。
//
// 第 24 回: ReflectAndRetryToolPlugin の返した結果を失敗と見なす決まり（本物の 144〜155・267〜275 行）を足した。
//
// 本物との違い:
// - ワークフローのノードの失敗を見分ける isDurableNodeError（80〜86 行）は、ノードがまだ無いので作っていない。
// - 本物は、結果の項目を、getter を動かさずに読む（88〜142 行）。mini-adk は、自分の項目かどうかだけを見る。
import type { Context } from '../agents/context.ts';
import type { BaseTool } from '../tools/base_tool.ts';
import { logger } from '../utils/logger.ts';
import { REFLECT_AND_RETRY_RESPONSE_TYPE } from './_reflect_retry_utils.ts';

const REFLECT_AND_RETRY_TOOL_ERROR_MESSAGE = 'Tool raised an error that ReflectAndRetryToolPlugin handled.';
const MCP_TOOL_ERROR_MESSAGE = 'Tool returned an MCP result with isError=true.';
const CLASSIFIED_TOOL_ERROR_MESSAGE = 'toolResultClassifier classified the tool result as an error.';

/** 道具の結果の見分け。ERROR なら失敗、OK なら成功 */
export interface ToolResultClassification {
  readonly status: 'OK' | 'ERROR';
  readonly errorMessage?: string | null;
}

/** 道具の結果を見て、失敗かを決める関数。null か undefined なら、もとの決まりに任せる。async にはできない */
export type ToolResultClassifier = (params: {
  tool: BaseTool;
  toolArgs: Record<string, unknown>;
  toolContext: Context;
  result: unknown;
}) => ToolResultClassification | null | undefined;

/** 見分けを、確かめてから作る */
export function toolResultClassification({
  status,
  errorMessage = null,
}: ToolResultClassification): ToolResultClassification {
  if (status !== 'OK' && status !== 'ERROR') {
    throw new RangeError("status must be 'OK' or 'ERROR'.");
  }
  if (errorMessage !== null && typeof errorMessage !== 'string') {
    throw new RangeError('errorMessage must be a string or null.');
  }
  return Object.freeze({ status, errorMessage });
}

/** 決める関数が、使える形か。afterToolCallback が待たずに呼ぶので、async は断る */
export function validateToolResultClassifier(classifier: unknown): void {
  if (classifier === null || classifier === undefined) {
    return;
  }
  if (typeof classifier !== 'function') {
    throw new RangeError(`toolResultClassifier must be a function, got ${typeof classifier}.`);
  }
  if (Object.prototype.toString.call(classifier) === '[object AsyncFunction]') {
    throw new RangeError(
      'toolResultClassifier must be synchronous; afterToolCallback calls it without awaiting the result.',
    );
  }
  if (classifier.length > 1) {
    throw new RangeError(
      'toolResultClassifier must take a single {tool, toolArgs, toolContext, result} object parameter.',
    );
  }
}

/** 第 24 回: ReflectAndRetryToolPlugin が、失敗を結果に直したものか。印があれば、その中のエラーの文 */
function retryAnswerErrorMessage(result: unknown): string | null {
  if (typeof result !== 'object' || result === null) {
    return null;
  }
  const { response_type, error_details, error_type } = result as Record<string, unknown>;
  if (response_type !== REFLECT_AND_RETRY_RESPONSE_TYPE) {
    return null;
  }
  for (const message of [error_details, error_type]) {
    if (typeof message === 'string' && message !== '') {
      return message;
    }
  }
  return REFLECT_AND_RETRY_TOOL_ERROR_MESSAGE;
}

/** もとの決まり: 結果の isError（is_error）が、ちょうど true なら失敗 */
function mcpErrorMessage(result: unknown): string | null {
  if (typeof result !== 'object' || result === null) {
    return null;
  }
  const isTrue = (name: string) => Object.hasOwn(result, name) && (result as Record<string, unknown>)[name] === true;
  return isTrue('isError') || isTrue('is_error') ? MCP_TOOL_ERROR_MESSAGE : null;
}

/** 決める関数の答えを、エラーの文（成功なら null）に直す。使えない答えなら投げる */
function classificationErrorMessage(classification: ToolResultClassification): string | null {
  const { status, errorMessage } = toolResultClassification(classification);
  return status === 'OK' ? null : errorMessage || CLASSIFIED_TOOL_ERROR_MESSAGE;
}

/** 道具の結果が失敗なら、エラーの文を返す。成功なら null。やり直しのプラグインの印が先、次に決める関数、もとの決まりが最後 */
export function classifyToolResultError({
  tool,
  toolArgs,
  toolContext,
  result,
  toolResultClassifier = null,
}: {
  tool: BaseTool;
  toolArgs: Record<string, unknown>;
  toolContext: Context;
  result: unknown;
  toolResultClassifier?: ToolResultClassifier | null;
}): string | null {
  const retryAnswerMessage = retryAnswerErrorMessage(result);
  if (retryAnswerMessage !== null) {
    return retryAnswerMessage;
  }
  if (toolResultClassifier !== null) {
    try {
      const classification = toolResultClassifier({ tool, toolArgs, toolContext, result });
      if (classification instanceof Promise) {
        // 待たないので、あとで失敗しても、受け手の無い失敗にしない（下で、使えない答えとして警告する）
        void classification.catch(() => undefined);
      }
      if (classification !== null && classification !== undefined) {
        return classificationErrorMessage(classification);
      }
    } catch {
      // 投げられたものには結果の中身が入っていることがあるので、道具の名前だけを書く
      logger.warn(
        `toolResultClassifier failed or returned an unusable verdict for tool ${tool.name}; applying the built-in rule instead.`,
      );
    }
  }
  return mcpErrorMessage(result);
}

// プラグインごとに、onToolErrorCallback で失敗を書いた呼び出し（toolContext）を覚える。
// Weak なので、afterToolCallback が来ないまま終わった呼び出しも、残り続けない
const recordedToolErrors = new WeakMap<object, WeakSet<object>>();

/** この呼び出しの失敗は、このプラグインがもう書いた、と印を付ける */
export function markToolErrorRecorded(plugin: object, toolContext: object): void {
  const recorded = recordedToolErrors.get(plugin) ?? new WeakSet<object>();
  recorded.add(toolContext);
  recordedToolErrors.set(plugin, recorded);
}

/** 印があるかを答えて、消す */
export function popToolErrorRecorded(plugin: object, toolContext: object): boolean {
  const recorded = recordedToolErrors.get(plugin);
  if (recorded === undefined || !recorded.has(toolContext)) {
    return false;
  }
  recorded.delete(toolContext);
  return true;
}
