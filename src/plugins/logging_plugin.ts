// 第 23 回: 割り込み口ごとに、そこで見えるものを書くプラグイン LoggingPlugin。何も差し替えない（どの口も undefined を返す）。
// 本物では adk-js/core/src/plugins/logging_plugin.ts の class LoggingPlugin（111〜493 行）。
//
// 使う口は 12 個（本物も同じ 12 個）。知らせるだけの onAgentErrorCallback・onRunErrorCallback は、本物も上書きしていない。
// 本物との違い: 出来事のうち、ワークフローのノードの行（Node Path など。199〜216 行）と、
// モデルの返事の turnComplete・finishReason の行（308〜315 行）は、mini-adk にその項目がまだ無いので書かない。
// 指示文は文字だけなので、Content や配列を文字に直す renderSystemInstruction（428〜444 行）も無い。
import type { BaseAgent } from '../agents/base_agent.ts';
import type { Context } from '../agents/context.ts';
import type { InvocationContext } from '../agents/invocation_context.ts';
import { getFunctionCalls, getFunctionResponses, isFinalResponse } from '../events/event.ts';
import type { Event } from '../events/event.ts';
import type { Content } from '../genai_types.ts';
import type { LlmRequest } from '../models/llm_request.ts';
import type { LlmResponse } from '../models/llm_response.ts';
import type { BaseTool } from '../tools/base_tool.ts';
import { logger } from '../utils/logger.ts';
import {
  classifyToolResultError,
  markToolErrorRecorded,
  popToolErrorRecorded,
  validateToolResultClassifier,
} from './_callback_helpers.ts';
import type { ToolResultClassifier } from './_callback_helpers.ts';
import { BasePlugin } from './base_plugin.ts';

/** String() で文字にする。それも投げるもの（toString の無いオブジェクトなど）は、決まった文にする */
function safeToString(value: unknown): string {
  try {
    return String(value);
  } catch {
    return '[unserializable]';
  }
}

/** JSON にする。できないもの（BigInt・輪になった値）でも、ログのために投げない */
function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? safeToString(value);
  } catch {
    return safeToString(value);
  }
}

export interface LoggingPluginOptions {
  /** プラグインの名前。既定は 'logging_plugin' */
  readonly name?: string;
  /** 投げずに失敗を返す道具のために、結果が失敗かを決める関数 */
  readonly toolResultClassifier?: ToolResultClassifier | null;
}

export class LoggingPlugin extends BasePlugin {
  private readonly toolResultClassifier: ToolResultClassifier | null;

  constructor(nameOrOptions?: string | LoggingPluginOptions, options?: LoggingPluginOptions) {
    const resolvedOptions = typeof nameOrOptions === 'object' && nameOrOptions !== null ? nameOrOptions : options;
    super(typeof nameOrOptions === 'string' ? nameOrOptions : (resolvedOptions?.name ?? 'logging_plugin'));
    const classifier = resolvedOptions?.toolResultClassifier ?? null;
    validateToolResultClassifier(classifier);
    this.toolResultClassifier = classifier;
  }

  // --- 1 回の実行

  override async onUserMessageCallback({ invocationContext, userMessage }: {
    invocationContext: InvocationContext;
    userMessage: Content;
  }): Promise<Content | undefined> {
    this.log('🚀 USER MESSAGE RECEIVED');
    this.log(`   Invocation ID: ${invocationContext.invocationId}`);
    this.log(`   Session ID: ${invocationContext.session.id}`);
    this.log(`   User ID: ${invocationContext.userId}`);
    this.log(`   App Name: ${invocationContext.appName}`);
    this.log(`   Root Agent: ${invocationContext.agent?.name ?? 'Unknown'}`);
    this.log(`   User Content: ${this.formatContent(userMessage)}`);
    if (invocationContext.branch) {
      this.log(`   Branch: ${invocationContext.branch}`);
    }
    return undefined;
  }

  override async beforeRunCallback({ invocationContext }: {
    invocationContext: InvocationContext;
  }): Promise<Content | undefined> {
    this.log('🏃 INVOCATION STARTING');
    this.log(`   Invocation ID: ${invocationContext.invocationId}`);
    this.log(`   Starting Agent: ${invocationContext.agent?.name ?? 'Unknown'}`);
    return undefined;
  }

  override async onEventCallback({ event }: {
    invocationContext: InvocationContext;
    event: Event;
  }): Promise<Event | undefined> {
    this.log('📢 EVENT YIELDED');
    this.log(`   Event ID: ${event.id}`);
    this.log(`   Author: ${event.author}`);
    this.log(`   Content: ${this.formatContent(event.content)}`);
    this.log(`   Final Response: ${isFinalResponse(event)}`);

    const functionCalls = getFunctionCalls(event);
    if (functionCalls.length > 0) {
      this.log(`   Function Calls: ${functionCalls.map((fc) => fc.name)}`);
    }

    const functionResponses = getFunctionResponses(event);
    if (functionResponses.length > 0) {
      this.log(`   Function Responses: ${functionResponses.map((fr) => fr.name)}`);
    }

    if (event.longRunningToolIds && event.longRunningToolIds.length > 0) {
      this.log(`   Long Running Tools: ${event.longRunningToolIds}`);
    }
    return undefined;
  }

  override async afterRunCallback({ invocationContext }: { invocationContext: InvocationContext }): Promise<void> {
    this.log('✅ INVOCATION COMPLETED');
    this.log(`   Invocation ID: ${invocationContext.invocationId}`);
    this.log(`   Final Agent: ${invocationContext.agent?.name ?? 'Unknown'}`);
  }

  // --- エージェント

  override async beforeAgentCallback({ callbackContext }: {
    agent: BaseAgent;
    callbackContext: Context;
  }): Promise<Content | undefined> {
    this.log('🤖 AGENT STARTING');
    this.log(`   Agent Name: ${callbackContext.agentName}`);
    this.log(`   Invocation ID: ${callbackContext.invocationId}`);
    if (callbackContext.invocationContext.branch) {
      this.log(`   Branch: ${callbackContext.invocationContext.branch}`);
    }
    return undefined;
  }

  override async afterAgentCallback({ callbackContext }: {
    agent: BaseAgent;
    callbackContext: Context;
  }): Promise<Content | undefined> {
    this.log('🤖 AGENT COMPLETED');
    this.log(`   Agent Name: ${callbackContext.agentName}`);
    this.log(`   Invocation ID: ${callbackContext.invocationId}`);
    return undefined;
  }

  // --- モデル

  override async beforeModelCallback({ callbackContext, llmRequest }: {
    callbackContext: Context;
    llmRequest: LlmRequest;
  }): Promise<LlmResponse | undefined> {
    this.log('🧠 LLM REQUEST');
    this.log(`   Model: ${llmRequest.model ?? 'default'}`);
    this.log(`   Agent: ${callbackContext.agentName}`);

    const systemInstruction = llmRequest.config?.systemInstruction;
    if (systemInstruction) {
      let sysInstruction = systemInstruction.slice(0, 200);
      if (systemInstruction.length > 200) {
        sysInstruction += '...';
      }
      this.log(`   System Instruction: '${sysInstruction}'`);
    }

    if (llmRequest.toolsDict) {
      this.log(`   Available Tools: ${Object.keys(llmRequest.toolsDict)}`);
    }
    return undefined;
  }

  override async afterModelCallback({ callbackContext, llmResponse }: {
    callbackContext: Context;
    llmResponse: LlmResponse;
  }): Promise<LlmResponse | undefined> {
    this.log('🧠 LLM RESPONSE');
    this.log(`   Agent: ${callbackContext.agentName}`);

    if (llmResponse.partial !== true && llmResponse.errorCode) {
      this.log(`   ❌ ERROR - Code: ${llmResponse.errorCode}`);
      this.log(`   Error Message: ${llmResponse.errorMessage}`);
    } else {
      this.log(`   Content: ${this.formatContent(llmResponse.content)}`);
      if (llmResponse.partial) {
        this.log(`   Partial: ${llmResponse.partial}`);
      }
    }

    if (llmResponse.usageMetadata) {
      const { promptTokenCount, candidatesTokenCount } = llmResponse.usageMetadata;
      this.log(`   Token Usage - Input: ${promptTokenCount}, Output: ${candidatesTokenCount}`);
    }
    return undefined;
  }

  override async onModelErrorCallback({ callbackContext, error }: {
    callbackContext: Context;
    llmRequest: LlmRequest;
    error: Error;
  }): Promise<LlmResponse | undefined> {
    this.log('🧠 LLM ERROR');
    this.log(`   Agent: ${callbackContext.agentName}`);
    this.log(`   Error: ${error}`);
    return undefined;
  }

  // --- 道具

  override async beforeToolCallback({ tool, toolArgs, toolContext }: {
    tool: BaseTool;
    toolArgs: Record<string, unknown>;
    toolContext: Context;
  }): Promise<Record<string, unknown> | undefined> {
    this.log('🔧 TOOL STARTING');
    this.logToolCall(tool, toolContext);
    this.log(`   Arguments: ${this.formatArgs(toolArgs)}`);
    return undefined;
  }

  /** 道具が投げたときも呼ばれる。onToolErrorCallback でもう書いた呼び出しなら、何も書かない */
  override async afterToolCallback({ tool, toolArgs, toolContext, result }: {
    tool: BaseTool;
    toolArgs: Record<string, unknown>;
    toolContext: Context;
    result: Record<string, unknown>;
  }): Promise<Record<string, unknown> | undefined> {
    if (popToolErrorRecorded(this, toolContext)) {
      return undefined;
    }
    const errorMessage = classifyToolResultError({
      tool,
      toolArgs,
      toolContext,
      result,
      toolResultClassifier: this.toolResultClassifier,
    });
    if (errorMessage !== null) {
      this.log('🔧 TOOL ERROR');
      this.logToolCall(tool, toolContext);
      this.log(`   Arguments: ${this.formatArgs(toolArgs)}`);
      this.log(`   Result: ${this.formatArgs(result)}`);
      this.log(`   Error: ${errorMessage}`);
      return undefined;
    }
    this.log('🔧 TOOL COMPLETED');
    this.logToolCall(tool, toolContext);
    this.log(`   Result: ${this.formatArgs(result)}`);
    return undefined;
  }

  override async onToolErrorCallback({ tool, toolArgs, toolContext, error }: {
    tool: BaseTool;
    toolArgs: Record<string, unknown>;
    toolContext: Context;
    error: Error;
  }): Promise<Record<string, unknown> | undefined> {
    markToolErrorRecorded(this, toolContext);
    this.log('🔧 TOOL ERROR');
    this.logToolCall(tool, toolContext);
    this.log(`   Arguments: ${this.formatArgs(toolArgs)}`);
    this.log(`   Error: ${error}`);
    return undefined;
  }

  // --- 書き方

  /** 1 行書く。灰色の印と、プラグインの名前を付ける */
  private log(message: string): void {
    logger.info(`\u001b[90m[${this.name}] ${message}\u001b[0m`);
  }

  /** 道具の口に共通の 3 行。本物は、口ごとに書いている */
  private logToolCall(tool: BaseTool, toolContext: Context): void {
    this.log(`   Tool Name: ${tool.name}`);
    this.log(`   Agent: ${toolContext.agentName}`);
    this.log(`   Function Call ID: ${toolContext.functionCallId}`);
  }

  /** 発言を 1 行にする。文章は maxLength 文字まで、関数呼び出しと関数の結果は名前だけ */
  private formatContent(content?: Content, maxLength = 200): string {
    if (!content || !content.parts) {
      return 'None';
    }

    const parts: string[] = [];
    for (const part of content.parts) {
      if (part.text) {
        let text = part.text.trim();
        if (text.length > maxLength) {
          text = text.substring(0, maxLength) + '...';
        }
        parts.push(`text: '${text}'`);
      } else if (part.functionCall) {
        parts.push(`function_call: ${part.functionCall.name}`);
      } else if (part.functionResponse) {
        parts.push(`function_response: ${part.functionResponse.name}`);
      } else {
        parts.push('other_part');
      }
    }
    return parts.join(' | ');
  }

  /** 引数や結果を JSON にする。長ければ切る */
  private formatArgs(args: unknown, maxLength = 300): string {
    if (args === null || args === undefined) {
      return '{}';
    }

    const formatted = safeStringify(args);
    return formatted.length > maxLength ? formatted.substring(0, maxLength) + '...}' : formatted;
  }
}
