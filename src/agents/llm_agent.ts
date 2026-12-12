// 第 7 回: エージェントのループ。1 人で回る、最小の LlmAgent。
// 本物では adk-js/core/src/agents/llm_agent.ts の class LlmAgent:
//   runAsyncImpl（1619〜1767 行。while (true) は 1694 行）→ runOneStepAsync（2473〜2773 行）
//   → callLlmAsync（3119 行〜）と postprocess（2775〜2878 行）→ handleFunctionCallsPostprocess（2880 行〜）
//   → agents/functions.ts の handleFunctionCallsAsync。モデルの失敗は runAndHandleError（3413〜3484 行）が出来事に直す。
//
// 本物との大きな違い: 本物は、出来事を Runner が Session に足し（runner/runner.ts の appendEvent）、次の一歩で
// CONTENT_REQUEST_PROCESSOR が session.events から contents を組み直す。mini-adk には、まだ Session も Runner も無いので
// （第 9・10 回）、runAsyncImpl が出来事の content を context.contents に足す。
import type { Content } from '../genai_types.ts';
import { handleFunctionCallsAsync } from './functions.ts';
import { getFunctionCalls, isFinalResponse, populateClientFunctionCallId } from '../events/event.ts';
import type { Event } from '../events/event.ts';
import type { BaseLlm } from '../models/base_llm.ts';
import type { LlmRequest } from '../models/llm_request.ts';
import type { LlmResponse } from '../models/llm_response.ts';
import type { BaseTool } from '../tools/base_tool.ts';

/** モデルを呼んだ回数が上限を超えた（本物では agents/invocation_context.ts 194 行） */
export class LlmCallsLimitExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LlmCallsLimitExceededError';
  }
}

/** LlmAgent を作るときに渡すもの。本物の LlmAgentConfig のうち、この回で使う 4 つ */
export interface LlmAgentConfig {
  name: string;
  /** 本物は名前の文字列も受け取る（登録簿から探す）。mini-adk は BaseLlm だけ */
  model: BaseLlm;
  /** 指示文。本物は {key} の埋め込みや関数も受け取る（第 11 回） */
  instruction?: string;
  tools?: BaseTool[];
}

/** 1 回の実行の設定。本物の RunConfig（agents/run_config.ts）のうち、この回で使う 1 つ */
export interface RunConfig {
  /** モデルを呼ぶ回数の上限。0 以下なら上限なし（本物の既定は 500） */
  maxLlmCalls?: number;
}

/** runAsync に渡すもの。本物の Runner.runAsync の newMessage・runConfig・abortSignal にあたる */
export interface RunAsyncParams {
  newMessage: Content;
  runConfig?: RunConfig;
  abortSignal?: AbortSignal;
}

/**
 * 1 回の実行の間に持ち回るもの。本物の InvocationContext（第 12 回）のうち、この回で使う所だけ:
 * これまでの発言（本物は session.events から組み直す）・止める合図・モデルを呼んだ回数。
 */
export interface RunContext {
  contents: Content[];
  abortSignal?: AbortSignal;
  maxLlmCalls: number;
  numberOfLlmCalls: number;
}

export class LlmAgent {
  /** maxLlmCalls の既定（本物の createRunConfig と同じ 500） */
  static readonly DEFAULT_MAX_LLM_CALLS = 500;

  readonly name: string;
  readonly model: BaseLlm;
  readonly instruction: string;
  readonly tools: BaseTool[];

  constructor(config: LlmAgentConfig) {
    this.name = config.name;
    this.model = config.model;
    this.instruction = config.instruction ?? '';
    this.tools = config.tools ?? [];
  }

  /** 入口。質問を 1 つ受け取り、出来事を順に返す（本物では BaseAgent.runAsync と Runner.runAsync の役） */
  async *runAsync({ newMessage, runConfig, abortSignal }: RunAsyncParams): AsyncGenerator<Event, void, void> {
    const context: RunContext = {
      contents: [newMessage],
      abortSignal,
      maxLlmCalls: runConfig?.maxLlmCalls ?? LlmAgent.DEFAULT_MAX_LLM_CALLS,
      numberOfLlmCalls: 0,
    };
    yield* this.runAsyncImpl(context);
  }

  /** ループ。一歩（モデルを 1 回呼ぶ）ずつ進み、最後の出来事が「最後の答え」なら止まる */
  protected async *runAsyncImpl(context: RunContext): AsyncGenerator<Event, void, void> {
    while (true) {
      if (context.abortSignal?.aborted) {
        return;
      }

      let lastEvent: Event | undefined = undefined;
      for await (const event of this.runOneStepAsync(context)) {
        if (context.abortSignal?.aborted) {
          return;
        }
        lastEvent = event;
        // 本物では Runner が Session に足す所。次の一歩の contents になる
        if (event.content) {
          context.contents.push(event.content);
        }
        yield event;
      }

      if (!lastEvent || isFinalResponse(lastEvent)) {
        break;
      }
    }
  }

  /** 一歩。依頼を組み立て、モデルを 1 回呼び、返事を出来事にし、関数呼び出しがあれば道具を動かす */
  private async *runOneStepAsync(context: RunContext): AsyncGenerator<Event, void, void> {
    // 一歩ごとに、依頼を新しく作る（本物も 2497〜2501 行で毎回作る）
    const llmRequest: LlmRequest = {
      contents: [...context.contents],
      toolsDict: Object.create(null) as Record<string, BaseTool>,
      config: this.instruction ? { systemInstruction: this.instruction } : {},
    };
    for (const tool of this.tools) {
      await tool.processLlmRequest({ llmRequest });
    }
    if (context.abortSignal?.aborted) {
      return;
    }

    const responsesGenerator = async function* (this: LlmAgent) {
      for await (const llmResponse of this.callLlmAsync(context, llmRequest)) {
        for await (const event of this.postprocess(llmRequest, llmResponse)) {
          yield event;
        }
      }
    };

    for await (const event of this.runAndHandleError(responsesGenerator.call(this))) {
      yield event;
    }
  }

  /** 返事を出来事にして返し、関数呼び出しがあれば、道具を動かした結果の出来事も返す */
  private async *postprocess(llmRequest: LlmRequest, llmResponse: LlmResponse): AsyncGenerator<Event, void, void> {
    // 中身もエラーも無い返事は、飛ばす
    if (
      (!llmResponse.content || llmResponse.content.parts?.length === 0) &&
      !llmResponse.errorCode &&
      !llmResponse.errorMessage
    ) {
      return;
    }

    const mergedEvent: Event = { author: this.name, ...llmResponse };
    if (getFunctionCalls(mergedEvent).length > 0) {
      populateClientFunctionCallId(mergedEvent);
    }
    yield mergedEvent;

    if (getFunctionCalls(mergedEvent).length === 0) {
      return;
    }

    const functionResponseEvent = await handleFunctionCallsAsync({
      functionCallEvent: mergedEvent,
      toolsDict: llmRequest.toolsDict ?? {},
      author: this.name,
    });
    if (functionResponseEvent) {
      yield functionResponseEvent;
    }
  }

  /** モデルを 1 回呼ぶ。呼ぶ前に回数を数え、上限を超えたら投げる */
  protected async *callLlmAsync(context: RunContext, llmRequest: LlmRequest): AsyncGenerator<LlmResponse, void, void> {
    context.numberOfLlmCalls++;
    if (context.maxLlmCalls > 0 && context.numberOfLlmCalls > context.maxLlmCalls) {
      throw new LlmCallsLimitExceededError(`Max number of llm calls limit of ${context.maxLlmCalls} exceeded`);
    }

    for await (const llmResponse of this.model.generateContentAsync(llmRequest, false, context.abortSignal)) {
      if (context.abortSignal?.aborted) {
        return;
      }
      yield llmResponse;
    }
  }

  /** 包んだ流れが Error を投げたら、errorCode・errorMessage の出来事にする（本物の 3413〜3484 行。プラグインは無し） */
  protected async *runAndHandleError(responseGenerator: AsyncGenerator<Event, void, void>): AsyncGenerator<Event, void, void> {
    try {
      for await (const response of responseGenerator) {
        yield response;
      }
    } catch (modelError: unknown) {
      if (!(modelError instanceof Error)) {
        throw modelError;
      }
      let errorCode = 'UNKNOWN_ERROR';
      let errorMessage = modelError.message;
      try {
        const errorResponse = JSON.parse(modelError.message) as { error?: { code?: number; message?: string } };
        if (errorResponse?.error) {
          errorCode = String(errorResponse.error.code || 'UNKNOWN_ERROR');
          errorMessage = errorResponse.error.message || errorMessage;
        }
      } catch {
        // JSON でなければ、もとの message のまま
      }
      yield { author: this.name, errorCode, errorMessage };
    }
  }
}
