// 第 24 回: 失敗した道具を、理由と助言を付けてモデルにやり直させるプラグイン ReflectAndRetryToolPlugin。
// 本物では adk-js/core/src/plugins/reflect_retry_tool_plugin.ts の class ReflectAndRetryToolPlugin（209〜666 行）。
//
// このプラグインは、道具を呼び直さない。道具の結果の代わりに「なぜ失敗したか・何に気をつけて直すか」を書いた手紙を返すだけで、
// 呼び直すかを決めるのは、それを読んだモデル。プラグインがするのは、手紙を書くことと、続けて失敗した回数を数えて止めること。
//
// 本物との違い:
// - 人の確認や認証を頼んで止まった呼び出しを飛ばす所（269〜284 行）と、止まった実行の数を残す所（396〜398 行）は、
//   mini-adk に止める仕組みがまだ無いので作っていない。実行が終われば、いつも数を消す。
import { Context } from '../agents/context.ts';
import type { InvocationContext } from '../agents/invocation_context.ts';
import type { BaseTool } from '../tools/base_tool.ts';
import { describeValueType, getErrorMessage, isInvocationCancellation } from '../utils/error_utils.ts';
import { logger } from '../utils/logger.ts';
import {
  REFLECT_AND_RETRY_RESPONSE_TYPE,
  ScopedFailureTracker,
  TrackingScope,
  resolveScopeKey,
  validateMaxRetries,
} from './_reflect_retry_utils.ts';
import type { PerItemFailuresCounter, ToolFailureResponse } from './_reflect_retry_utils.ts';
import { BasePlugin } from './base_plugin.ts';

/** 道具の名前から、続けて失敗した回数を引く表 */
export type PerToolFailuresCounter = PerItemFailuresCounter;

/** 助言を自分で書く関数に渡すもの */
export interface ToolReflectionContext {
  readonly toolName: string;
  readonly toolArgs: Record<string, unknown>;
  /** 投げられたもの、または extractErrorFromResult が返したもの */
  readonly error: unknown;
  /** エラーを文にしたもの（Error なら「名前: 文」） */
  readonly errorDetails: string;
  /** 続けて失敗した回数。上限を超えても maxRetries まで */
  readonly retryCount: number;
  readonly maxRetries: number;
  readonly toolContext: Context;
  /** もとから用意してある助言の文 */
  readonly defaultGuidance: string;
}

export type ToolReflectionGuidanceProvider = (context: ToolReflectionContext) => string | Promise<string>;

export interface ReflectAndRetryToolPluginOptions {
  /** プラグインの名前。既定は 'reflect_retry_tool_plugin' */
  name?: string;
  /** 続けて何回まで失敗してよいか。0 なら、やり直させない。既定は 3 */
  maxRetries?: number;
  /** 上限を超えたら、投げるか（true。既定）、「もう使うな」という結果を返すか（false） */
  throwExceptionIfRetryExceeded?: boolean;
  /** どこまでを 1 続きと数えるか。既定は、1 回の実行の中 */
  trackingScope?: TrackingScope;
  /** やり直しの助言を、自分の文か関数に替える */
  readonly reflectionGuidance?: string | ToolReflectionGuidanceProvider;
  /** 上限を超えたときの助言を、自分の文か関数に替える（投げない設定のとき） */
  readonly retryExceededGuidance?: string | ToolReflectionGuidanceProvider;
}

/** 失敗を文にする。どんな値でも投げない */
function stringifyErrorValue(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === 'string') {
    return error;
  }
  if (typeof error === 'object' && error !== null) {
    try {
      const serialized = JSON.stringify(error);
      if (serialized !== undefined) {
        return serialized;
      }
    } catch {
      // 輪になった値・BigInt・投げる getter。下へ
    }
    try {
      const fallback = getErrorMessage(error);
      return fallback === '[object Object]' ? '[unserializable]' : fallback;
    } catch {
      return '[unserializable]';
    }
  }
  return getErrorMessage(error);
}

function safeJsonStringify(value: unknown): string {
  try {
    return JSON.stringify(value ?? {}, null, 2) ?? '{}';
  } catch {
    return '[unserializable]';
  }
}

function validateGuidanceOption(value: unknown): void {
  if (value !== undefined && typeof value !== 'string' && typeof value !== 'function') {
    throw new TypeError(`Guidance must be a string or a function, got ${describeValueType(value)}.`);
  }
}

export class ReflectAndRetryToolPlugin extends BasePlugin {
  readonly maxRetries: number;
  readonly throwExceptionIfRetryExceeded: boolean;
  readonly scope: TrackingScope;
  readonly reflectionGuidance?: string | ToolReflectionGuidanceProvider;
  readonly retryExceededGuidance?: string | ToolReflectionGuidanceProvider;
  private readonly tracker: ScopedFailureTracker;

  constructor(options: ReflectAndRetryToolPluginOptions = {}) {
    super(options.name ?? 'reflect_retry_tool_plugin');

    const retries = validateMaxRetries(options.maxRetries ?? 3);
    validateGuidanceOption(options.reflectionGuidance);
    validateGuidanceOption(options.retryExceededGuidance);

    this.maxRetries = retries;
    this.throwExceptionIfRetryExceeded = options.throwExceptionIfRetryExceeded ?? true;
    this.scope = options.trackingScope ?? TrackingScope.INVOCATION;
    this.reflectionGuidance = options.reflectionGuidance;
    this.retryExceededGuidance = options.retryExceededGuidance;
    this.tracker = new ScopedFailureTracker();
  }

  // --- 道具の口

  /** 道具の後。自分の返した手紙なら何もしない。結果が失敗を伝えていれば手紙に替え、成功なら数を 0 に戻す */
  override async afterToolCallback({ tool, toolArgs, toolContext, result }: {
    tool: BaseTool;
    toolArgs: Record<string, unknown>;
    toolContext: Context;
    result?: Record<string, unknown> | null;
  }): Promise<Record<string, unknown> | undefined> {
    if (toolContext.abortSignal?.aborted === true) {
      return undefined;
    }

    // 失敗の口で返した手紙は、道具の結果として、この口にも届く。ここで成功と数えると、上限に届かなくなる
    if (result && typeof result === 'object' && result['response_type'] === REFLECT_AND_RETRY_RESPONSE_TYPE) {
      return undefined;
    }

    const error = await this.extractErrorFromResult({ tool, toolArgs, toolContext, result });
    if (error != null) {
      return await this.handleToolError(tool, toolArgs, toolContext, error);
    }

    await this.resetFailuresForTool(toolContext, tool.name);
    return undefined;
  }

  /** 投げずに失敗を返す道具のために、結果から失敗を取り出す所。もとは何も取り出さない。継いで上書きする */
  async extractErrorFromResult(_params: {
    tool: BaseTool;
    toolArgs: Record<string, unknown>;
    toolContext: Context;
    result: unknown;
  }): Promise<unknown> {
    return undefined;
  }

  /** 道具が投げたとき。外から止めたのでなければ、手紙を返す */
  override async onToolErrorCallback({ tool, toolArgs, toolContext, error }: {
    tool: BaseTool;
    toolArgs: Record<string, unknown>;
    toolContext: Context;
    error: Error;
  }): Promise<Record<string, unknown> | undefined> {
    if (isInvocationCancellation(error, toolContext.abortSignal)) {
      return undefined;
    }
    return await this.handleToolError(tool, toolArgs, toolContext, error);
  }

  // --- 実行の終わり

  override async afterRunCallback({ invocationContext }: { invocationContext: InvocationContext }): Promise<void> {
    await this.clearInvocationFailures(invocationContext);
  }

  override async onRunErrorCallback({ invocationContext }: {
    invocationContext: InvocationContext;
    error: Error;
  }): Promise<void> {
    await this.clearInvocationFailures(invocationContext);
  }

  /** この実行の数を消す。鍵に実行の id が入っていなければ、実行より長く持つものなので残す。失敗しても、警告だけ */
  private async clearInvocationFailures(invocationContext: InvocationContext): Promise<void> {
    if (this.scope !== TrackingScope.INVOCATION) {
      return;
    }
    const invocationId = invocationContext.invocationId;
    if (!invocationId) {
      return;
    }
    try {
      const scopeKey = this.getScopeKey(new Context({ invocationContext }));
      if (!scopeKey.includes(invocationId)) {
        return;
      }
      await this.tracker.clearScope(scopeKey);
    } catch (error: unknown) {
      logger.warn(`Failed to clear failure counts for invocation ${invocationId}: ${getErrorMessage(error)}`);
    }
  }

  // --- 真ん中。数えて、上限を見て、手紙を書く

  protected async handleToolError(
    tool: BaseTool,
    toolArgs: Record<string, unknown>,
    toolContext: Context,
    error: unknown,
  ): Promise<Record<string, unknown> | undefined> {
    let currentRetries = 0;
    if (this.maxRetries > 0) {
      const scopeKey = this.getScopeKey(toolContext);
      currentRetries = await this.tracker.increment(scopeKey, tool.name);
    }

    const exceeded = this.maxRetries === 0 || currentRetries > this.maxRetries;
    if (exceeded && this.throwExceptionIfRetryExceeded) {
      throw this.ensureException(error);
    }

    const errorDetails = this.formatErrorDetails(error);
    const retryCount = Math.min(currentRetries, this.maxRetries);
    const provider = exceeded ? this.retryExceededGuidance : this.reflectionGuidance;
    const defaultGuidance = exceeded
      ? this.getDefaultRetryExceededGuidance(tool.name, toolArgs, errorDetails)
      : this.getDefaultReflectionGuidance(tool.name, toolArgs, errorDetails, retryCount);

    let guidance = defaultGuidance;
    if (typeof provider === 'string') {
      guidance = provider;
    } else if (provider !== undefined) {
      guidance = await provider({
        toolName: tool.name,
        toolArgs,
        error,
        errorDetails,
        retryCount,
        maxRetries: this.maxRetries,
        toolContext,
        defaultGuidance,
      });
    }

    if (typeof guidance !== 'string') {
      throw new TypeError(`Guidance must be a string, got ${describeValueType(guidance)}.`);
    }

    if (exceeded) {
      return this.getToolRetryExceedMsg(tool, toolArgs, error, guidance);
    }
    return this.createToolReflectionResponse(tool, toolArgs, error, currentRetries, guidance);
  }

  /** 数を分ける鍵。継いで上書きすれば、ユーザーごと・セッションごとにも数えられる */
  protected getScopeKey(toolContext: Context): string {
    return resolveScopeKey(this.scope, toolContext.invocationId);
  }

  protected async resetFailuresForTool(toolContext: Context, toolName: string): Promise<void> {
    const scopeKey = this.getScopeKey(toolContext);
    await this.tracker.reset(scopeKey, toolName);
  }

  /** 投げるために、Error でなければ包む */
  protected ensureException(error: unknown): Error {
    return error instanceof Error ? error : new Error(stringifyErrorValue(error), { cause: error });
  }

  protected formatErrorDetails(error: unknown): string {
    if (error instanceof Error) {
      return `${error.name || 'Error'}: ${error.message}`;
    }
    return stringifyErrorValue(error);
  }

  // --- 手紙の文。モデルが読むので、本物の文（535〜593 行）をそのまま使う

  protected getDefaultReflectionGuidance(
    toolName: string,
    toolArgs: Record<string, unknown>,
    errorDetails: string,
    retryCount: number,
  ): string {
    const argsSummary = safeJsonStringify(toolArgs);
    return `
The call to tool \`${toolName}\` failed.

**Error Details:**
\`\`\`
${errorDetails}
\`\`\`

**Tool Arguments Used:**
\`\`\`json
${argsSummary}
\`\`\`

**Reflection Guidance:**
This is retry attempt **${retryCount} of ${this.maxRetries}**. Analyze the error and the arguments you provided. Do not repeat the exact same call. Consider the following before your next attempt:

1. **Invalid Parameters**: Does the error suggest that one or more arguments are incorrect, badly formatted, or missing? Review the tool's schema and your arguments.
2. **State or Preconditions**: Did a previous step fail or not produce the necessary state/resource for this tool to succeed?
3. **Alternative Approach**: Is this the right tool for the job? Could another tool or a different sequence of steps achieve the goal?
4. **Simplify the Task**: Can you break the problem down into smaller, simpler steps?
5. **Wrong Function Name**: Does the error indicates the tool is not found? Please check again and only use available tools.

Formulate a new plan based on your analysis and try a corrected or different approach.
`.trim();
  }

  protected getDefaultRetryExceededGuidance(
    toolName: string,
    toolArgs: Record<string, unknown>,
    errorDetails: string,
  ): string {
    const argsSummary = safeJsonStringify(toolArgs);
    return `
The tool \`${toolName}\` has failed consecutively ${this.maxRetries} times and the retry limit has been exceeded.

**Last Error:**
\`\`\`
${errorDetails}
\`\`\`

**Last Arguments Used:**
\`\`\`json
${argsSummary}
\`\`\`

**Final Instruction:**
**Do not attempt to use the \`${toolName}\` tool again for this task.** You must now try a different approach. Acknowledge the failure and devise a new strategy, potentially using other available tools or informing the user that the task cannot be completed.
`.trim();
  }

  /** やり直しの手紙 */
  protected createToolReflectionResponse(
    tool: BaseTool,
    toolArgs: Record<string, unknown>,
    error: unknown,
    retryCount: number,
    reflectionGuidance?: string,
  ): Record<string, unknown> {
    const response: ToolFailureResponse = {
      response_type: REFLECT_AND_RETRY_RESPONSE_TYPE,
      error_type: error instanceof Error ? error.name || 'Error' : 'ToolError',
      error_details: stringifyErrorValue(error),
      retry_count: retryCount,
      reflection_guidance:
        reflectionGuidance ??
        this.getDefaultReflectionGuidance(tool.name, toolArgs, this.formatErrorDetails(error), retryCount),
    };
    return response;
  }

  /** 上限を超えたときの手紙（投げない設定のとき） */
  protected getToolRetryExceedMsg(
    tool: BaseTool,
    toolArgs: Record<string, unknown>,
    error: unknown,
    retryExceededGuidance?: string,
  ): Record<string, unknown> {
    const response: ToolFailureResponse = {
      response_type: REFLECT_AND_RETRY_RESPONSE_TYPE,
      error_type: error instanceof Error ? error.name || 'Error' : 'ToolError',
      error_details: stringifyErrorValue(error),
      retry_count: this.maxRetries,
      reflection_guidance:
        retryExceededGuidance ??
        this.getDefaultRetryExceededGuidance(tool.name, toolArgs, this.formatErrorDetails(error)),
    };
    return response;
  }
}
