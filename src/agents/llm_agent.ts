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
//
// 第 13 回: モデルの前後のコールバック（handleBeforeModelCallback・handleAfterModelCallback。本物の 3237〜3279・3331〜3411 行）を足した。
// 道具の前後のコールバックは、canonicalBeforeToolCallbacks・canonicalAfterToolCallbacks を handleFunctionCallsAsync に渡す（2909〜2915 行）。
// 本物は、コールバックの前に、プラグインの同じ名前のものを先に呼ぶ（第 22 回から、mini-adk も同じ）。
//
// 第 14 回: BaseAgent を継ぐようにした（runAsync と createInvocationContext は BaseAgent に移した）。subAgents を渡せる。
// 一歩ごとに、移せる相手がいれば、依頼に transfer_to_agent の道具と相手の一覧を足す（AGENT_TRANSFER_LLM_REQUEST_PROCESSOR）。
// 関数の結果の出来事に actions.transferToAgent があれば、その名前のエージェントを探し（getAgentByName。本物の 3101〜3117 行）、
// 同じ箱で runAsync を回して、その出来事をそのまま流す（handleFunctionCallsPostprocess。本物の 2991〜3004 行）。
// 移したら、自分のループは止める（runAsyncImpl の stepTransferred。本物の 1714〜1723・1743〜1748 行）。
//
// 第 15 回: 出来事に、箱の枝（branch）を付ける（modelResponseEvent。本物の 2615〜2619 行）。
// 依頼の contents は、今の枝から見える出来事だけで組み直す（本物の content_request_processor.ts 171〜179 行の invocationContext.branch）。
//
// 第 17 回: ストリーミング。callLlmAsync が runConfig.streamingMode を見て、SSE なら stream = true でモデルを呼ぶ（本物の 3204〜3210 行）。
// モデルが返す細切れ（partial: true）も、1 つずつ出来事にして流す。partial の出来事は:
//   - 同じ返事の細切れどうし、id が同じ。partial でない出来事を流したら、次のために id を作り直す（runOneStepAsync。本物の 2752〜2757 行）
//   - 関数呼び出しがあっても、道具を動かさない（postprocess。本物の 2859〜2863 行）
//   - 最後の答えにならない（isFinalResponse）。流れが partial のまま終わったら、警告してループを止める（runAsyncImpl。本物の 1750〜1753 行）
//
// 第 26 回: 関数呼び出しの出来事に、長く走る道具の呼び出しの id を付ける（postprocess の longRunningToolIds。本物の 2843〜2847 行）。
//
// 第 27 回: 答えの出ていない長く走る道具の呼び出しがあれば、一歩の終わりでループを抜ける（runAsyncImpl の PauseTracker。本物の 1702・1725〜1741・1756〜1766 行）。
// 効くのは、Runner に resumabilityConfig を渡したときだけ。最後まで終わったら「終わった」（endOfAgent）の出来事を流し、止まっただけなら流さない。
//
// 第 28 回: 止まった実行の続きから動かす。まだ答えの無い呼び出しがセッションに残っていれば、モデルを呼ばずに待ち続ける（runOneStepAsync の頭と、
// runAsyncImpl の hasPausedTrailingEvent。本物の 2483〜2495・1729 行）。前の実行でほかの係に移していたら、その係の続きを回す（getSubagentToResume。1626〜1690・3007〜3088 行）。
// 本物との違い: 本物は、頼んだのに動かなかった道具（途中で落ちたとき）を、続きで動かし直す（2695〜2717 行）。mini-adk は作っていない。
//
// 第 31 回: ノードとして動かされたときの runImpl（1612〜1617 行 → workflow/run_llm_agent_as_node.ts）と、どこまで会話を読むかの includeContents
// （705・1100〜1110・1157〜1158 行）を足した。
import type { Content } from '../genai_types.ts';
import { BaseAgent } from './base_agent.ts';
import type { BaseAgentConfig } from './base_agent.ts';
import { findMatchingFunctionCall, getLongRunningFunctionCalls, handleFunctionCallsAsync } from './functions.ts';
import {
  createEvent,
  createNewEventId,
  getFunctionCalls,
  getFunctionResponses,
  isContentlessUserEvent,
  isFinalResponse,
  populateClientFunctionCallId,
} from '../events/event.ts';
import type { Event } from '../events/event.ts';
import type { BaseLlm } from '../models/base_llm.ts';
import { appendInstructions } from '../models/llm_request.ts';
import type { LlmRequest } from '../models/llm_request.ts';
import type { LlmResponse } from '../models/llm_response.ts';
import type { BaseTool } from '../tools/base_tool.ts';
import { Context } from './context.ts';
import {
  InvocationContext,
  PauseTracker,
  hasPausedTrailingEvent,
  isLastBranchEventPaused,
  newInvocationContextId,
  requireAgent,
} from './invocation_context.ts';
import type { BaseAgentState } from './invocation_context.ts';
import { AGENT_TRANSFER_LLM_REQUEST_PROCESSOR, getTransferTargets } from './processors/agent_transfer_llm_request_processor.ts';
import { getContents, getCurrentTurnContents } from './processors/content_processor_utils.ts';
import { processAgentInstruction } from './processors/instructions_llm_request_processor.ts';
import type { ReadonlyContext } from './readonly_context.ts';
import { StreamingMode, createRunConfig } from './run_config.ts';
import type { RunConfig } from './run_config.ts';
import { defineStateProperty } from '../sessions/internal_state.ts';
import type { NodeContext } from '../workflow/node_context.ts';
import { runLlmAgentAsNode } from '../workflow/run_llm_agent_as_node.ts';
import { createSession } from '../sessions/session.ts';
import type { Session } from '../sessions/session.ts';

/** 指示文を返す関数（第 11 回）。返した文章の {key} は埋めない。本物では llm_agent.ts の InstructionProvider */
export type InstructionProvider = (context: ReadonlyContext) => string | Promise<string>;

/**
 * 第 13 回: モデルを呼ぶ前に動く関数。request は書き換えてよい。
 * 返事（LlmResponse）を返すと、モデルを呼ばずに、それを返事として使う（本物の 535〜538 行）。
 */
export type SingleBeforeModelCallback = (params: {
  context: Context;
  request: LlmRequest;
}) => LlmResponse | undefined | void | Promise<LlmResponse | undefined | void>;
/** 1 つでも、配列でもよい。配列なら前から順に呼び、はじめに何か返したもので止まる */
export type BeforeModelCallback = SingleBeforeModelCallback | SingleBeforeModelCallback[];

/** 第 13 回: モデルの返事を受け取った後に動く関数。返事を返すと、もとの返事と差し替わる（本物の 558〜561 行） */
export type SingleAfterModelCallback = (params: {
  context: Context;
  response: LlmResponse;
}) => LlmResponse | undefined | void | Promise<LlmResponse | undefined | void>;
export type AfterModelCallback = SingleAfterModelCallback | SingleAfterModelCallback[];

/**
 * 第 13 回: 道具を動かす前に動く関数。args は書き換えてよい。
 * オブジェクトを返すと、道具を動かさずに、それを関数の結果として使う（本物の 581〜588 行）。
 */
export type SingleBeforeToolCallback = (params: {
  tool: BaseTool;
  args: Record<string, unknown>;
  context: Context;
}) => Record<string, unknown> | undefined | void | Promise<Record<string, unknown> | undefined | void>;
export type BeforeToolCallback = SingleBeforeToolCallback | SingleBeforeToolCallback[];

/** 第 13 回: 道具の結果が出た後に動く関数。オブジェクトを返すと、もとの結果と差し替わる（本物の 608〜616 行） */
export type SingleAfterToolCallback = (params: {
  tool: BaseTool;
  args: Record<string, unknown>;
  context: Context;
  response: Record<string, unknown>;
}) => Record<string, unknown> | undefined | void | Promise<Record<string, unknown> | undefined | void>;
export type AfterToolCallback = SingleAfterToolCallback | SingleAfterToolCallback[];

/** LlmAgent を作るときに渡すもの。本物の LlmAgentConfig のうち、mini-adk で使うもの（name・description・subAgents は BaseAgentConfig から） */
export interface LlmAgentConfig extends BaseAgentConfig {
  /** 本物は名前の文字列も受け取る（登録簿から探す）。mini-adk は BaseLlm だけ */
  model: BaseLlm;
  /** 指示文。文字で渡すと、{key} を session.state の値で埋めてからモデルに渡す（第 11 回）。関数でもよい */
  instruction?: string | InstructionProvider;
  /** 第 11 回: 最後の答えの文章を、state のこの key に書く */
  outputKey?: string;
  /** 第 31 回: 'default' なら会話を全部、'none' なら今の番の発言だけを、モデルに渡す。省けば 'default'（ノードとして動くときは 'none'） */
  includeContents?: 'default' | 'none';
  tools?: BaseTool[];
  /** 第 13 回: モデルの前・後、道具の前・後に割り込む関数 */
  beforeModelCallback?: BeforeModelCallback;
  afterModelCallback?: AfterModelCallback;
  beforeToolCallback?: BeforeToolCallback;
  afterToolCallback?: AfterToolCallback;
  /** 第 14 回: true なら、モデルが親へ移すことを許さない（次の質問も、このエージェントには来なくなる。本物の 683〜691 行） */
  disallowTransferToParent?: boolean;
  /** 第 14 回: true なら、モデルが兄弟へ移すことを許さない */
  disallowTransferToPeers?: boolean;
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

/**
 * after のコールバックが差し替えた返事に、もとの返事にしか無い項目（使用量）を引き継ぐ。差し替えた側にあれば、それを残す。
 * 本物の inheritUnsetModelFields（444〜458 行）。本物は partial・turnComplete・modelVersion なども引き継ぐ。
 */
function inheritUnsetModelFields(original: LlmResponse, replacement: LlmResponse): LlmResponse {
  if (replacement.usageMetadata === undefined && original.usageMetadata !== undefined) {
    return { ...replacement, usageMetadata: original.usageMetadata };
  }
  return replacement;
}

/** LlmAgent に付ける印（本物の 1037〜1051 行。instanceof でなく印で見分ける） */
const LLM_AGENT_SIGNATURE_SYMBOL = Symbol.for('google.adk.llmAgent');

/** LlmAgent か */
export function isLlmAgent(obj: unknown): obj is LlmAgent {
  return (
    typeof obj === 'object' &&
    obj !== null &&
    LLM_AGENT_SIGNATURE_SYMBOL in obj &&
    (obj as Record<symbol, unknown>)[LLM_AGENT_SIGNATURE_SYMBOL] === true
  );
}

export class LlmAgent extends BaseAgent {
  /** maxLlmCalls の既定（本物の createRunConfig と同じ 500） */
  static readonly DEFAULT_MAX_LLM_CALLS = createRunConfig().maxLlmCalls;

  readonly [LLM_AGENT_SIGNATURE_SYMBOL] = true;
  readonly model: BaseLlm;
  readonly instruction: string | InstructionProvider;
  readonly outputKey?: string;
  includeContents: 'default' | 'none';
  /** 第 31 回: includeContents を、使う人が自分で書いたか */
  readonly includeContentsExplicit: boolean;
  readonly tools: BaseTool[];
  readonly beforeModelCallback?: BeforeModelCallback;
  readonly afterModelCallback?: AfterModelCallback;
  readonly beforeToolCallback?: BeforeToolCallback;
  readonly afterToolCallback?: AfterToolCallback;
  readonly disallowTransferToParent: boolean;
  readonly disallowTransferToPeers: boolean;

  constructor(config: LlmAgentConfig) {
    // 第 33 回: ノードの中で待ったなら、返事が来たとき、もう 1 回動く（本物の 1147 行）
    super({ ...config, rerunOnResume: config.rerunOnResume ?? true });
    this.model = config.model;
    this.instruction = config.instruction ?? '';
    this.outputKey = config.outputKey;
    this.includeContents = config.includeContents ?? 'default';
    this.includeContentsExplicit = config.includeContents !== undefined;
    this.tools = config.tools ?? [];
    this.beforeModelCallback = config.beforeModelCallback;
    this.afterModelCallback = config.afterModelCallback;
    this.beforeToolCallback = config.beforeToolCallback;
    this.afterToolCallback = config.afterToolCallback;
    this.disallowTransferToParent = config.disallowTransferToParent ?? false;
    this.disallowTransferToPeers = config.disallowTransferToPeers ?? false;
  }

  /** 1 つでも配列でも、無くても、配列に直す（本物の 1426〜1434 行） */
  private static normalizeCallbackArray<T>(callback?: T | T[]): T[] {
    if (!callback) {
      return [];
    }
    if (Array.isArray(callback)) {
      return callback;
    }
    return [callback];
  }

  get canonicalBeforeModelCallbacks(): SingleBeforeModelCallback[] {
    return LlmAgent.normalizeCallbackArray(this.beforeModelCallback);
  }

  get canonicalAfterModelCallbacks(): SingleAfterModelCallback[] {
    return LlmAgent.normalizeCallbackArray(this.afterModelCallback);
  }

  get canonicalBeforeToolCallbacks(): SingleBeforeToolCallback[] {
    return LlmAgent.normalizeCallbackArray(this.beforeToolCallback);
  }

  get canonicalAfterToolCallbacks(): SingleAfterToolCallback[] {
    return LlmAgent.normalizeCallbackArray(this.afterToolCallback);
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

  /** 入口。箱が来たら BaseAgent の runAsync へ。第 11 回までの渡し方なら、箱を作ってから回す */
  override async *runAsync(parentContext: InvocationContext | RunAsyncParams): AsyncGenerator<Event, void, void> {
    if (!(parentContext instanceof InvocationContext)) {
      yield* this.runWithoutRunner(parentContext);
      return;
    }
    yield* super.runAsync(parentContext);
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
      // 第 17 回: 細切れは足さない（Runner の processAndAppendEvent と同じ）
      if (!session && !event.partial) {
        context.session.events.push(event);
      }
      yield event;
    }
  }

  /** 第 31 回: ノードとして動かされたとき。入力を発言にし、答えを出力にする */
  protected override async *runImpl(ctx: NodeContext, nodeInput: unknown): AsyncGenerator<Event, void, void> {
    yield* runLlmAgentAsNode(this, ctx, nodeInput);
  }

  /** ループ。一歩（モデルを 1 回呼ぶ）ずつ進み、最後の出来事が「最後の答え」なら止まる */
  protected override async *runAsyncImpl(context: InvocationContext): AsyncGenerator<Event, void, void> {
    // 第 28 回: 控えがあれば、続き。ほかの係に移した後で止まっていたなら、その係の続きを回す
    const agentState = this.loadAgentState(context);
    const agentToTransfer = agentState && this.getSubagentToResume(context);
    if (agentToTransfer) {
      yield* this.resumeSubagent(context, agentToTransfer, agentState);
      return;
    }

    let paused = false;
    while (true) {
      if (context.abortSignal?.aborted) {
        return;
      }

      let lastEvent: Event | undefined = undefined;
      let stepTransferred = false;
      const pauseTracker = new PauseTracker();
      for await (const event of this.runOneStepAsync(context)) {
        if (context.abortSignal?.aborted) {
          return;
        }
        lastEvent = event;
        // 自分の出来事に transferToAgent があれば、この一歩で移した（本物は枝も見る。isOwnBranchEvent）
        if (event.author === this.name && event.actions.transferToAgent) {
          stepTransferred = true;
        }
        this.maybeSaveOutputToState(event);
        // 第 27 回: 流す前に、答えの出ていない呼び出しを覚える。ここでは止めない（道具は、この後に動く）
        pauseTracker.observe(context, event);
        yield event;
      }

      // 第 28 回: セッションに残った呼び出しにも、答えが無いものがあるか（続きから始めて、何も流さなかったとき）
      const trailingPaused = hasPausedTrailingEvent(context);
      if (pauseTracker.shouldPause || trailingPaused) {
        paused = true;
      }

      if (!lastEvent || context.endInvocation || pauseTracker.shouldPause || trailingPaused) {
        break;
      }

      // 移したなら、相手がもう答えている。自分はモデルを呼び直さない
      if (stepTransferred || isFinalResponse(lastEvent)) {
        break;
      }

      // 第 17 回: 細切れのまま終わった（束ねた返事が来なかった）。モデルを呼び直さずに止める
      if (lastEvent.partial) {
        console.warn('The last event is partial, which is not expected.');
        break;
      }
    }

    // 第 27 回: 止まっただけなら、「終わった」とは書かない
    if (paused || context.abortSignal?.aborted) {
      return;
    }

    if (context.isResumable) {
      context.setAgentState(this.name, { endOfAgent: true });
      yield this.createAgentStateEvent(context);
    }
  }

  /**
   * 第 28 回: 前の実行で移した先の係を、同じ箱で続きから回す（本物の 1629〜1688 行）。
   * 相手がまた止まったら、自分の控えを戻して止まる。最後まで終わったら、自分も「終わった」と書く。
   */
  private async *resumeSubagent(
    context: InvocationContext,
    agentToTransfer: BaseAgent,
    agentState: BaseAgentState,
  ): AsyncGenerator<Event, void, void> {
    const pauseTracker = new PauseTracker();
    // 相手が自分に移し戻してきたら、ふつうのループを回せるように、いったん控えを消す
    context.setAgentState(this.name);
    for await (const event of agentToTransfer.runAsync(context)) {
      if (context.abortSignal?.aborted) {
        return;
      }
      pauseTracker.observe(context, event);
      yield event;
      if (context.abortSignal?.aborted) {
        return;
      }
    }

    const ended = (name: string) => Object.hasOwn(context.endOfAgents, name) && context.endOfAgents[name];
    if (pauseTracker.shouldPause || (!ended(agentToTransfer.name) && isLastBranchEventPaused(context))) {
      if (!Object.hasOwn(context.agentStates, this.name) && !ended(this.name)) {
        context.setAgentState(this.name, { agentState });
      }
      return;
    }

    if (context.isResumable && !ended(this.name)) {
      context.setAgentState(this.name, { endOfAgent: true });
      yield this.createAgentStateEvent(context);
    }
  }

  /** 第 28 回: 続きを回す相手。自分の呼び出しへの返事が届いたのなら、自分（undefined）。前に移した記録があれば、その相手（本物の 3007〜3063 行） */
  private getSubagentToResume(context: InvocationContext): BaseAgent | undefined {
    const events = context.getEvents({ currentInvocation: true, currentBranch: true });
    const lastEvent = events.findLast((event) => !isContentlessUserEvent(event));
    if (!lastEvent) {
      return undefined;
    }

    if (lastEvent.author === this.name) {
      return this.getTransferToAgentOrNone(context, lastEvent);
    }

    if (lastEvent.author === 'user' && getFunctionResponses(lastEvent).length > 0) {
      const functionCallEvent = findMatchingFunctionCall(context.getEvents({ currentInvocation: true }), lastEvent);
      if (!functionCallEvent) {
        throw new Error(`No agent to transfer to for resuming agent from function response ${this.name}`);
      }
      if (functionCallEvent.author === this.name) {
        return undefined;
      }
    }

    for (const event of events.toReversed()) {
      if (event.actions.transferToAgent === this.name) {
        return undefined;
      }
      const agent = this.getTransferToAgentOrNone(context, event);
      if (agent) {
        return agent;
      }
    }
    return undefined;
  }

  /** 自分が transfer_to_agent で移した出来事なら、その相手（本物の 3065〜3088 行） */
  private getTransferToAgentOrNone(context: InvocationContext, event: Event): BaseAgent | undefined {
    const targetAgent = event.actions.transferToAgent;
    if (targetAgent === undefined || event.author !== this.name || targetAgent === this.name) {
      return undefined;
    }
    const transferred = getFunctionResponses(event).some((response) => response.name === 'transfer_to_agent');
    return transferred ? this.getAgentByName(context, targetAgent) : undefined;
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
    // 第 28 回: まだ答えの無い呼び出しが残っていれば、モデルを呼ばない（本物の 2483〜2495・2562〜2567 行）
    if (hasPausedTrailingEvent(invocationContext)) {
      return;
    }

    // 一歩ごとに、依頼を新しく作る（本物も 2497〜2501 行で毎回作る）
    // contents は、セッションの出来事の列から組み直す（本物の CONTENT_REQUEST_PROCESSOR）
    // 第 31 回: includeContents が 'none' なら、今の番の発言だけ（本物の content_request_processor.ts 171〜189 行）
    const readContents = this.includeContents === 'default' ? getContents : getCurrentTurnContents;
    const llmRequest: LlmRequest = {
      // 第 14 回: 自分の名前を渡す。ほかのエージェントの発言は「For context:」の user の発言に直る
      // 第 15 回: 今の枝も渡す。ParallelAgent の兄弟の枝の出来事は入らない
      contents: readContents(invocationContext.session.events, this.name, invocationContext.branch),
      toolsDict: Object.create(null) as Record<string, BaseTool>,
      config: {},
    };
    // 指示文の {key} を埋めて、依頼に入れる（本物の INSTRUCTIONS_LLM_REQUEST_PROCESSOR の 139〜154 行）
    if (this.instruction) {
      const instructionWithState = await processAgentInstruction(this, invocationContext);
      appendInstructions(llmRequest, [instructionWithState]);
    }
    // 第 14 回: 移せる相手がいれば、指示文と transfer_to_agent の道具を足す（本物では係の列の最後。llm_agent.ts 1237 行）
    for await (const event of AGENT_TRANSFER_LLM_REQUEST_PROCESSOR.runAsync(invocationContext, llmRequest)) {
      yield event;
    }
    // もとになる出来事。id・author・actions は、ここで決まる
    const modelResponseEvent = createEvent({
      invocationId: invocationContext.invocationId,
      author: this.name,
      branch: invocationContext.branch,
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
      for await (const llmResponse of this.callLlmAsync(invocationContext, llmRequest, modelResponseEvent)) {
        for await (const event of this.postprocess(
          invocationContext,
          llmRequest,
          llmResponse,
          modelResponseEvent,
        )) {
          // 第 17 回: 1 つの返事の細切れは、同じ id。partial でない出来事の後で、次の返事のために id を作り直す
          if (!event.partial) {
            modelResponseEvent.id = createNewEventId();
          }
          yield event;
        }
      }
    };

    for await (const event of this.runAndHandleError(
      responsesGenerator.call(this),
      invocationContext,
      llmRequest,
      modelResponseEvent,
    )) {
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
    const functionCalls = getFunctionCalls(mergedEvent);
    if (functionCalls.length > 0) {
      populateClientFunctionCallId(mergedEvent);
      // 第 26 回: 長く走る道具の呼び出しなら、その id を印として付ける（本物の 2843〜2847 行）。細切れには付けない
      if (!mergedEvent.partial) {
        mergedEvent.longRunningToolIds = Array.from(
          getLongRunningFunctionCalls(functionCalls, llmRequest.toolsDict ?? {}),
        );
      }
    }
    yield mergedEvent;

    if (getFunctionCalls(mergedEvent).length === 0) {
      return;
    }

    // 第 17 回: 細切れはセッションに足されず、最後の出来事が同じ関数呼び出しを繰り返すので、道具を動かすのは最後の出来事だけ
    if (mergedEvent.partial) {
      return;
    }

    for await (const event of this.handleFunctionCallsPostprocess({
      invocationContext,
      functionCallEvent: mergedEvent,
      llmRequest,
    })) {
      yield event;
    }
  }

  /** 道具を動かし、結果の出来事を返す。結果に transferToAgent があれば、その相手を同じ箱で回し、出来事をそのまま流す */
  private async *handleFunctionCallsPostprocess({
    invocationContext,
    functionCallEvent,
    llmRequest,
  }: {
    invocationContext: InvocationContext;
    functionCallEvent: Event;
    llmRequest: LlmRequest;
  }): AsyncGenerator<Event, void, void> {
    const functionResponseEvent = await handleFunctionCallsAsync({
      invocationContext,
      functionCallEvent,
      toolsDict: llmRequest.toolsDict ?? {},
      beforeToolCallbacks: this.canonicalBeforeToolCallbacks,
      afterToolCallbacks: this.canonicalAfterToolCallbacks,
    });
    if (!functionResponseEvent || invocationContext.abortSignal?.aborted) {
      return;
    }

    yield functionResponseEvent;

    // 道具が移す相手を書いていたら、その相手を回す
    const nextAgentName = functionResponseEvent.actions.transferToAgent;
    if (nextAgentName) {
      const nextAgent = this.getAgentByName(invocationContext, nextAgentName);
      for await (const event of nextAgent.runAsync(invocationContext)) {
        if (invocationContext.abortSignal?.aborted) {
          return;
        }

        yield event;
      }
    }
  }

  /** 名前からエージェントを探す。まず移せる相手から、無ければ木の根から深さ優先で。どこにも無ければ投げる */
  private getAgentByName(invocationContext: InvocationContext, agentName: string): BaseAgent {
    for (const target of getTransferTargets(this)) {
      if (target.name === agentName) {
        return target;
      }
    }

    const rootAgent = requireAgent(invocationContext).rootAgent;
    const agentToRun = rootAgent.findAgent(agentName);
    if (!agentToRun) {
      throw new Error(`Agent ${agentName} not found in the agent tree.`);
    }
    return agentToRun;
  }

  /** モデルを 1 回呼ぶ。前と後に、コールバックを呼ぶ。回数を数えるのは、前のコールバックが何も返さなかったときだけ */
  protected async *callLlmAsync(
    invocationContext: InvocationContext,
    llmRequest: LlmRequest,
    modelResponseEvent: Event,
  ): AsyncGenerator<LlmResponse, void, void> {
    const beforeModelResponse = await this.handleBeforeModelCallback(invocationContext, llmRequest, modelResponseEvent);
    if (invocationContext.abortSignal?.aborted) {
      return;
    }
    if (beforeModelResponse) {
      yield beforeModelResponse;
      return;
    }

    invocationContext.incrementLlmCallCount();

    // 第 17 回: SSE なら、細切れで返してもらう（stream = true）
    for await (const llmResponse of this.model.generateContentAsync(
      llmRequest,
      /* stream= */ invocationContext.runConfig?.streamingMode === StreamingMode.SSE,
      invocationContext.abortSignal,
    )) {
      if (invocationContext.abortSignal?.aborted) {
        return;
      }
      const alteredLlmResponse = await this.handleAfterModelCallback(invocationContext, llmResponse, modelResponseEvent);
      if (invocationContext.abortSignal?.aborted) {
        return;
      }
      yield alteredLlmResponse ?? llmResponse;
    }
  }

  /** モデルの前。先にプラグイン（第 22 回）、次にコールバックを前から順に呼び、はじめに返ってきた返事を返す。誰も返さなければ undefined */
  private async handleBeforeModelCallback(
    invocationContext: InvocationContext,
    llmRequest: LlmRequest,
    modelResponseEvent: Event,
  ): Promise<LlmResponse | undefined> {
    const callbackContext = new Context({ invocationContext, eventActions: modelResponseEvent.actions });

    // プラグインが先。返事があれば、コールバックは呼ばない（本物の 3249〜3261 行）
    const beforeModelCallbackResponse = await invocationContext.pluginManager.runBeforeModelCallback({
      callbackContext,
      llmRequest,
    });
    if (invocationContext.abortSignal?.aborted) {
      return undefined;
    }
    if (beforeModelCallbackResponse) {
      return beforeModelCallbackResponse;
    }

    for (const callback of this.canonicalBeforeModelCallbacks) {
      const callbackResponse = await callback({ context: callbackContext, request: llmRequest });
      if (callbackResponse) {
        return callbackResponse;
      }
    }
    return undefined;
  }

  /** モデルの後。差し替えの返事があれば、もとの返事の使用量を引き継いで返す。本物は引数を 1 つのオブジェクトで受け取る */
  private async handleAfterModelCallback(
    invocationContext: InvocationContext,
    llmResponse: LlmResponse,
    modelResponseEvent: Event,
  ): Promise<LlmResponse | undefined> {
    const callbackContext = new Context({ invocationContext, eventActions: modelResponseEvent.actions });

    // プラグインが先（本物の 3349〜3374 行）
    const afterModelCallbackResponse = await invocationContext.pluginManager.runAfterModelCallback({
      callbackContext,
      llmResponse,
    });
    if (invocationContext.abortSignal?.aborted) {
      return undefined;
    }
    if (afterModelCallbackResponse) {
      return inheritUnsetModelFields(llmResponse, afterModelCallbackResponse);
    }

    for (const callback of this.canonicalAfterModelCallbacks) {
      const callbackResponse = await callback({ context: callbackContext, response: llmResponse });
      if (callbackResponse) {
        return inheritUnsetModelFields(llmResponse, callbackResponse);
      }
    }
    return undefined;
  }

  /**
   * 包んだ流れが Error を投げたら、errorCode・errorMessage の出来事にする（本物の 3413〜3484 行）。
   * 第 22 回: 先にプラグインに聞き、返事があれば、それを出来事にする。本物は、プラグインの返事をそのまま流す（3446 行）
   */
  protected async *runAndHandleError(
    responseGenerator: AsyncGenerator<Event, void, void>,
    invocationContext: InvocationContext,
    llmRequest: LlmRequest,
    modelResponseEvent: Event,
  ): AsyncGenerator<Event, void, void> {
    try {
      for await (const response of responseGenerator) {
        yield response;
      }
    } catch (modelError: unknown) {
      if (!(modelError instanceof Error)) {
        throw modelError;
      }
      const onModelErrorCallbackResponse = await invocationContext.pluginManager.runOnModelErrorCallback({
        callbackContext: new Context({ invocationContext, eventActions: modelResponseEvent.actions }),
        llmRequest,
        error: modelError,
      });
      if (onModelErrorCallbackResponse) {
        yield createEvent({ ...modelResponseEvent, ...onModelErrorCallbackResponse });
        return;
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
