// 第 7 回: エージェントのループ。1 人で回る、最小の LlmAgent。
// 本物では adk-js/core/src/agents/llm_agent.ts の class LlmAgent:
//   runAsyncImpl（1619〜1767 行。while (true) は 1694 行）→ runOneStepAsync（2473〜2773 行）
//   → callLlmAsync（3119 行〜）と postprocess（2775〜2878 行）→ handleFunctionCallsPostprocess（2880 行〜）
//   → agents/functions.ts の handleFunctionCallsAsync。モデルの失敗は runAndHandleError（3413〜3484 行）が出来事に直す。
//
// 出来事は Runner が Session に足し（runner/runner.ts の appendEvent）、次の一歩で session.events から contents を組み直す。
// Runner を使わずに newMessage だけで呼ばれたときは、使い捨ての Session に、ここで足す（runWithoutRunner）。
//
// 第 8 回: 出来事を createEvent で作るようにした。1 回の実行に invocationId を付け（runAsync）、一歩の最初に
// modelResponseEvent を作り（本物の 2615〜2619 行）、返事をそれに重ねて出来事にする（postprocess。本物の 2830〜2835 行）。
//
// 第 9 回: runAsync に session を渡せるようにした。渡すと、一歩ごとに session.events から依頼の contents を組み直す
// （本物の CONTENT_REQUEST_PROCESSOR が getContents(invocationContext.session.events, …) を呼ぶ所。
// processors/content_request_processor.ts 162〜179 行）。出来事を session に足すのは呼ぶ側
// （本物では Runner が sessionService.appendEvent を呼ぶ。runner.ts 700 行・1216 行。mini-adk の Runner は第 10 回）。
//
// 第 11 回: 指示文の {key} を、モデルを呼ぶ前に session.state の値で埋める（processAgentInstruction）。指示文は関数でも渡せる。
// 最後の答えを state に書く outputKey も足した（maybeSaveOutputToState。本物の 1484〜1586 行）。
// session を渡さないときも、実行の間だけの使い捨てのセッションを持つ（道具が state を使えるように）。
//
// 第 12 回: runAsync が InvocationContext を受け取るようにした（本物の BaseAgent.runAsync と同じ。agents/base_agent.ts 328〜371 行）。
// まず createInvocationContext で自分用に写す（542〜549 行）。道具が endInvocation を true にしたら、ループを止める（llm_agent.ts 1734〜1741 行）。
// モデルを呼んだ回数も、箱の数え係が数える（3149 行の invocationContext.incrementLlmCallCount()）。
import type { Content } from '../genai_types.ts';
import { handleFunctionCallsAsync } from './functions.ts';
import { createEvent, getFunctionCalls, isFinalResponse, populateClientFunctionCallId } from '../events/event.ts';
import type { Event } from '../events/event.ts';
import type { BaseLlm } from '../models/base_llm.ts';
import { appendInstructions } from '../models/llm_request.ts';
import type { LlmRequest } from '../models/llm_request.ts';
import type { LlmResponse } from '../models/llm_response.ts';
import type { BaseTool } from '../tools/base_tool.ts';
import { Context } from './context.ts';
import { InvocationContext, newInvocationContextId } from './invocation_context.ts';
import { getContents } from './processors/content_processor_utils.ts';
import { processAgentInstruction } from './processors/instructions_llm_request_processor.ts';
import type { ReadonlyContext } from './readonly_context.ts';
import { createRunConfig } from './run_config.ts';
import type { RunConfig } from './run_config.ts';
import { defineStateProperty } from '../sessions/internal_state.ts';
import { createSession } from '../sessions/session.ts';
import type { Session } from '../sessions/session.ts';

/** 指示文を返す関数（第 11 回）。返した文章の {key} は埋めない。本物では llm_agent.ts の InstructionProvider */
export type InstructionProvider = (context: ReadonlyContext) => string | Promise<string>;

/** LlmAgent を作るときに渡すもの。本物の LlmAgentConfig のうち、mini-adk で使うもの */
export interface LlmAgentConfig {
  name: string;
  /** 本物は名前の文字列も受け取る（登録簿から探す）。mini-adk は BaseLlm だけ */
  model: BaseLlm;
  /** 指示文。文字で渡すと、{key} を session.state の値で埋めてからモデルに渡す（第 11 回）。関数でもよい */
  instruction?: string | InstructionProvider;
  /** 第 11 回: 最後の答えの文章を、state のこの key に書く */
  outputKey?: string;
  tools?: BaseTool[];
}

/** 第 11 回までの runAsync の渡し方（Runner を使わずに、エージェントだけを回す）。本物には無い */
export interface RunAsyncParams {
  /** 質問。session を渡すときは渡さない（質問は、呼ぶ側が appendEvent で session に足しておく） */
  newMessage?: Content;
  /** 第 9 回: 会話の入れ物。渡すと、一歩ごとに session.events から contents を組み直す */
  session?: Session;
  /** 第 9 回: 1 回の実行の id。無ければ作る */
  invocationId?: string;
  runConfig?: RunConfig;
  abortSignal?: AbortSignal;
}

export class LlmAgent {
  /** maxLlmCalls の既定（本物の createRunConfig と同じ 500） */
  static readonly DEFAULT_MAX_LLM_CALLS = createRunConfig().maxLlmCalls;

  readonly name: string;
  readonly model: BaseLlm;
  readonly instruction: string | InstructionProvider;
  readonly outputKey?: string;
  readonly tools: BaseTool[];

  constructor(config: LlmAgentConfig) {
    this.name = config.name;
    this.model = config.model;
    this.instruction = config.instruction ?? '';
    this.outputKey = config.outputKey;
    this.tools = config.tools ?? [];
  }

  /** 指示文と、{key} を埋めるかどうか。文字なら埋め、関数なら呼んで、返った文章をそのまま使う（本物の 1349〜1359 行） */
  async canonicalInstruction(context: ReadonlyContext): Promise<{ instruction: string; requireStateInjection: boolean }> {
    if (typeof this.instruction === 'string') {
      return { instruction: this.instruction, requireStateInjection: true };
    }
    return {
      instruction: await this.instruction(context),
      requireStateInjection: false,
    };
  }

  /** 入口。呼ぶ側の箱を受け取り、自分用に写してから回す（本物では BaseAgent の runAsync） */
  async *runAsync(parentContext: InvocationContext | RunAsyncParams): AsyncGenerator<Event, void, void> {
    if (!(parentContext instanceof InvocationContext)) {
      yield* this.runWithoutRunner(parentContext);
      return;
    }
    const context = this.createInvocationContext(parentContext);

    if (context.endInvocation || parentContext.abortSignal?.aborted) {
      return;
    }
    yield* this.runAsyncImpl(context);
  }

  /** 自分用の箱を作る。呼ぶ側の箱の中身を全部写し、agent だけを自分にする（本物では BaseAgent の 542〜549 行） */
  protected createInvocationContext(parentContext: InvocationContext): InvocationContext {
    return new InvocationContext({
      ...parentContext,
      agent: this,
    });
  }

  /**
   * 第 11 回までの渡し方で来たとき、InvocationContext を作ってから回す。本物には無い。
   * newMessage だけなら、実行の間だけの使い捨てのセッションを作り、出来事を足すのもここでする（足す人がいないため）。
   */
  private async *runWithoutRunner(params: RunAsyncParams): AsyncGenerator<Event, void, void> {
    const { newMessage, session } = params;
    if ((newMessage === undefined) === (session === undefined)) {
      throw new Error('newMessage か session のどちらか 1 つを渡す');
    }
    const invocationId = params.invocationId ?? newInvocationContextId();
    const context = new InvocationContext({
      invocationId,
      session: session ?? createSession({ id: '', appName: '', events: [createEvent({ invocationId, author: 'user', content: newMessage })] }),
      userContent: newMessage,
      runConfig: createRunConfig(params.runConfig),
      abortSignal: params.abortSignal,
    });
    for await (const event of this.runAsync(context)) {
      if (!session) {
        context.session.events.push(event);
      }
      yield event;
    }
  }

  /** ループ。一歩（モデルを 1 回呼ぶ）ずつ進み、最後の出来事が「最後の答え」なら止まる */
  protected async *runAsyncImpl(context: InvocationContext): AsyncGenerator<Event, void, void> {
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
        this.maybeSaveOutputToState(event);
        yield event;
      }

      if (!lastEvent || context.endInvocation) {
        break;
      }

      if (isFinalResponse(lastEvent)) {
        break;
      }
    }
  }

  /** outputKey があれば、最後の答えの文章を、出来事の stateDelta に書く。state に移すのは appendEvent（本物の 1484〜1586 行） */
  private maybeSaveOutputToState(event: Event): void {
    if (!this.outputKey || !isFinalResponse(event)) {
      return;
    }
    const texts = event.content?.parts?.filter((part) => part.text !== undefined) ?? [];
    if (texts.length === 0) {
      return;
    }
    defineStateProperty(event.actions.stateDelta, this.outputKey, texts.map((part) => part.text).join(''));
  }

  /** 一歩。依頼を組み立て、モデルを 1 回呼び、返事を出来事にし、関数呼び出しがあれば道具を動かす */
  private async *runOneStepAsync(invocationContext: InvocationContext): AsyncGenerator<Event, void, void> {
    // 一歩ごとに、依頼を新しく作る（本物も 2497〜2501 行で毎回作る）
    // contents は、セッションの出来事の列から組み直す（本物の CONTENT_REQUEST_PROCESSOR）
    const llmRequest: LlmRequest = {
      contents: getContents(invocationContext.session.events),
      toolsDict: Object.create(null) as Record<string, BaseTool>,
      config: {},
    };
    // 指示文の {key} を埋めて、依頼に入れる（本物の INSTRUCTIONS_LLM_REQUEST_PROCESSOR の 139〜154 行）
    if (this.instruction) {
      const instructionWithState = await processAgentInstruction(this, invocationContext);
      appendInstructions(llmRequest, [instructionWithState]);
    }
    // もとになる出来事。id・author・actions は、ここで決まる
    const modelResponseEvent = createEvent({
      invocationId: invocationContext.invocationId,
      author: this.name,
    });
    for (const tool of this.tools) {
      // 宣言を足すときにも、道具に文脈を渡す。actions は、モデルの返事の出来事のもの（本物の 2627〜2630・2666 行）
      const toolContext = new Context({ invocationContext, eventActions: modelResponseEvent.actions });
      await tool.processLlmRequest({ toolContext, llmRequest });
    }
    if (invocationContext.endInvocation || invocationContext.abortSignal?.aborted) {
      return;
    }

    const responsesGenerator = async function* (this: LlmAgent) {
      for await (const llmResponse of this.callLlmAsync(invocationContext, llmRequest)) {
        for await (const event of this.postprocess(
          invocationContext,
          llmRequest,
          llmResponse,
          modelResponseEvent,
        )) {
          yield event;
        }
      }
    };

    for await (const event of this.runAndHandleError(responsesGenerator.call(this), invocationContext)) {
      yield event;
    }
  }

  /** 返事を出来事にして返し、関数呼び出しがあれば、道具を動かした結果の出来事も返す */
  private async *postprocess(
    invocationContext: InvocationContext,
    llmRequest: LlmRequest,
    llmResponse: LlmResponse,
    modelResponseEvent: Event,
  ): AsyncGenerator<Event, void, void> {
    // 中身もエラーも無い返事は、飛ばす
    if (
      (!llmResponse.content || llmResponse.content.parts?.length === 0) &&
      !llmResponse.errorCode &&
      !llmResponse.errorMessage
    ) {
      return;
    }

    // 時刻は、返事が来た今に。もとの出来事に返事を重ねる（id はもとのまま）
    modelResponseEvent.timestamp = Date.now();
    const mergedEvent = createEvent({
      ...modelResponseEvent,
      ...llmResponse,
    });
    if (getFunctionCalls(mergedEvent).length > 0) {
      populateClientFunctionCallId(mergedEvent);
    }
    yield mergedEvent;

    if (getFunctionCalls(mergedEvent).length === 0) {
      return;
    }

    const functionResponseEvent = await handleFunctionCallsAsync({
      invocationContext,
      functionCallEvent: mergedEvent,
      toolsDict: llmRequest.toolsDict ?? {},
    });
    if (functionResponseEvent) {
      yield functionResponseEvent;
    }
  }

  /** モデルを 1 回呼ぶ。呼ぶ前に回数を数え、上限を超えたら投げる */
  protected async *callLlmAsync(invocationContext: InvocationContext, llmRequest: LlmRequest): AsyncGenerator<LlmResponse, void, void> {
    invocationContext.incrementLlmCallCount();

    for await (const llmResponse of this.model.generateContentAsync(llmRequest, false, invocationContext.abortSignal)) {
      if (invocationContext.abortSignal?.aborted) {
        return;
      }
      yield llmResponse;
    }
  }

  /** 包んだ流れが Error を投げたら、errorCode・errorMessage の出来事にする（本物の 3413〜3484 行。プラグインは無し） */
  protected async *runAndHandleError(
    responseGenerator: AsyncGenerator<Event, void, void>,
    invocationContext: InvocationContext,
  ): AsyncGenerator<Event, void, void> {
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
      yield createEvent({
        invocationId: invocationContext.invocationId,
        author: this.name,
        errorCode,
        errorMessage,
      });
    }
  }
}
