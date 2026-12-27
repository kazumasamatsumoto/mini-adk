// 第 10 回: 全部をつなぐ係 Runner。
// 本物では adk-js/core/src/runner/runner.ts の class Runner:
//   runAsync（391〜402 行）→ runAsyncInternal（404〜593 行）→ resolveSession（316〜325 行）でセッションを取り出す
//   → setupContextForNewInvocation → handleNewMessage → appendNewMessageToSession（651〜704 行）で質問を足す
//   → runAsyncWithPlugins（944〜1020 行）→ runRoot（1162〜1171 行）が agent.runAsync を回し
//   → processAndAppendEvent（1179〜1222 行）で出来事を足してから yield する。
//
// 本物との違い: ファイル（artifact）・記憶（memory）・圧縮（compaction）・
// 実行の記録（telemetry）・道具の後片付け（close）は作っていない。
// 第 11 回: 状態の変更（stateDelta）を、質問と一緒に渡せるようにした。質問の出来事の actions に載り、appendEvent が state に移す。
// 第 12 回: 1 回の実行の箱 InvocationContext を作り（本物の 595〜649・805〜813 行）、質問を足す所・エージェント・出来事を足す所に渡す。
// 第 14 回: 回すのは、渡されたエージェント（木の根）とは限らない。質問を足したあと、determineAgentForResumption で、
// 最後に話したエージェントを選ぶ（本物の 826〜832 行 → 1619 行〜）。根の agent は BaseAgent にした。
// 第 17 回: ストリーミングの途中の出来事（partial）は、セッションに足さずに yield だけする（processAndAppendEvent）。
// 第 22 回: プラグインを束ねる係 PluginManager を持ち、5 か所で呼ぶ。
//   質問が届いたとき … handleNewMessage（本物の 728〜792 行）
//   回す前 … runAsyncWithPlugins（944〜1020 行）　出来事が流れるたび … processAndAppendEvent（1179〜1222 行）
//   回した後 … finishRun（1054〜1093 行）　失敗したとき … notifyRunError（1133〜1148 行）。この 2 つは runWithPluginLifecycle（1023〜1052 行）から
// 第 27 回: 止まるための設定 resumabilityConfig を受け取り、1 回の実行の箱に入れる（本物の 293・645 行）。止まる所を決めるのは、エージェントの側。
//   係の進み具合だけの出来事（agentState・endOfAgent）は、次の質問の受け手を選ぶときに飛ばす（1693〜1700 行の isAgentStateCheckpointEvent）。
// 第 28 回: 止まった実行を、続きから動かす。入口は同じ runAsync。newMessage が関数の返事（functionResponse）なら:
//   返事の id から、もとの呼び出しの実行の id を探し（resolveInvocationId。本物の 1916〜2025 行）、
//   同じ実行の id で箱を作り、返事をセッションに足し、控えを組み立て直してから回す（setupContextForResumedInvocation。850〜927 行）。
//   設定が無いときも、返事は、呼び出したエージェントに届く（determineAgentForResumption の Case 1。1624〜1680 行）。ただし、上の係の続きには戻らない。
// 第 33 回: ワークフロー（Workflow）も、根として渡せる（runRoot。1162〜1171 行）。人への頼みの返事が届いたら、聞いた実行と同じ id で動かす。
//   本物は、ワークフローでは番ごとに新しい id にする（465〜492 行）。1 つの実行の範囲を、id ではなく、待ちで終わったかどうかで決めるため（mini-adk は、id で決める）。
import { isBaseAgent } from '../agents/base_agent.ts';
import type { BaseAgent } from '../agents/base_agent.ts';
import { findEventByFunctionCallId, findMatchingFunctionCall, getConflictingFunctionResponseAuthors } from '../agents/functions.ts';
import { InvocationContext, newInvocationContextId, requireAgent } from '../agents/invocation_context.ts';
import { isLlmAgent } from '../agents/llm_agent.ts';
import { createRunConfig } from '../agents/run_config.ts';
import type { RunConfig } from '../agents/run_config.ts';
import type { ResumabilityConfig } from '../apps/resumability_config.ts';
import { SessionNotFoundError } from '../errors/session_not_found_error.ts';
import { createEvent, getFunctionCalls, getFunctionResponses, isContentlessUserEvent } from '../events/event.ts';
import type { Event } from '../events/event.ts';
import { createEventActions } from '../events/event_actions.ts';
import type { Content, FunctionResponse } from '../genai_types.ts';
import type { BasePlugin } from '../plugins/base_plugin.ts';
import { PluginManager } from '../plugins/plugin_manager.ts';
import type { BaseSessionService } from '../sessions/base_session_service.ts';
import type { Session } from '../sessions/session.ts';
import { isInvocationCancellation, toError } from '../utils/error_utils.ts';
import { logger } from '../utils/logger.ts';
import { runNodeAsInvocation } from '../workflow/run_node_as_invocation.ts';
import type { RunnableRoot } from '../workflow/run_node_as_invocation.ts';

/** Runner を作るときに渡すもの。本物の RunnerConfig（126〜201 行）のうち、mini-adk で使うもの */
export interface RunnerConfig {
  /** アプリの名前。セッションを引く表の 1 段目 */
  appName: string;
  /** 回すエージェント（木の根）。第 33 回: ワークフローでもよい */
  agent: RunnableRoot;
  /** セッションをしまう係 */
  sessionService: BaseSessionService;
  /** 無いセッションを渡されたら作るか。既定は false（エラーにする） */
  autoCreateSession?: boolean;
  /** 第 22 回: この Runner が回す、どのエージェントにも効かせるプラグイン。渡した順に呼ばれる */
  plugins?: BasePlugin[];
  /** 第 27 回: 答えを待つ間は止まるか。省けば、止まらない（本物の 177 行） */
  resumabilityConfig?: ResumabilityConfig;
}

/** Runner.runAsync に渡すもの（本物の 391〜400 行のうち、customMetadata を除いたもの） */
export interface RunnerRunAsyncParams {
  userId: string;
  sessionId: string;
  /** 1 回の実行の id。無ければ作る。第 28 回: 止まった実行の id を渡すと、その続き。関数の返事を渡すなら、省いてよい（id から探す） */
  invocationId?: string;
  /** 質問。第 28 回: 待っていた関数の返事（functionResponse）も、ここに入れる。続きから動かすときに invocationId を渡せば、省ける */
  newMessage?: Content;
  /** 第 11 回: 質問と一緒に入れる、状態の変更 */
  stateDelta?: Record<string, unknown>;
  runConfig?: RunConfig;
  abortSignal?: AbortSignal;
}

/** Runner.runEphemeral に渡すもの */
export interface RunEphemeralParams {
  userId: string;
  newMessage: Content;
  runConfig?: RunConfig;
}

export class Runner {
  readonly appName: string;
  readonly agent: RunnableRoot;
  readonly sessionService: BaseSessionService;
  readonly autoCreateSession: boolean;
  readonly pluginManager: PluginManager;
  readonly resumabilityConfig?: ResumabilityConfig;

  constructor(input: RunnerConfig) {
    if (!input.agent) {
      throw new Error('agent must be provided in runner constructor');
    }
    this.appName = input.appName;
    this.agent = input.agent;
    this.sessionService = input.sessionService;
    this.autoCreateSession = input.autoCreateSession ?? false;
    this.pluginManager = new PluginManager(input.plugins ?? []);
    this.resumabilityConfig = input.resumabilityConfig;
  }

  /** セッションを引く。autoCreateSession なら、無ければ作る */
  private async resolveSession(userId: string, sessionId: string): Promise<Session | undefined> {
    const key = { appName: this.appName, userId, sessionId };
    if (this.autoCreateSession && this.appName) {
      return this.sessionService.getOrCreateSession(key);
    }
    return this.sessionService.getSession(key);
  }

  /** 使い捨てのセッションを作って回し、終わったら（途中で止めても）消す */
  async *runEphemeral(params: RunEphemeralParams): AsyncGenerator<Event, void, undefined> {
    const session = await this.sessionService.createSession({
      appName: this.appName,
      userId: params.userId,
    });
    const sessionId = session.id;

    try {
      yield* this.runAsync({
        userId: params.userId,
        sessionId,
        newMessage: params.newMessage,
        runConfig: params.runConfig,
      });
    } finally {
      await this.sessionService.deleteSession({
        appName: this.appName,
        userId: params.userId,
        sessionId,
      });
    }
  }

  /** 入口。セッションを取り出し、質問を足し、エージェントを回して、出来事を足しては yield する */
  async *runAsync(params: RunnerRunAsyncParams): AsyncGenerator<Event, void, undefined> {
    const { userId, sessionId } = params;
    const runConfig = createRunConfig(params.runConfig);
    let newMessage = params.newMessage;
    if (newMessage && newMessage.role !== 'user') {
      newMessage = { ...newMessage, role: 'user' };
    }

    // 1. セッションを取り出す（写し）
    const session = await this.resolveSession(userId, sessionId);

    if (params.abortSignal?.aborted) {
      return;
    }

    if (!session) {
      throw new SessionNotFoundError(`Session not found: ${sessionId} (appName=${this.appName}, userId=${userId})`);
    }
    let invocationId = params.invocationId;
    if (!invocationId && !newMessage) {
      throw new Error(
        `Running an agent requires either a newMessage or an invocationId to resume a previous invocation. Session: ${sessionId}, User: ${userId}`,
      );
    }

    // 2. この実行の箱を 1 つ作り、質問を、user の出来事にして足す
    const setup = { session, runConfig, stateDelta: params.stateDelta, abortSignal: params.abortSignal };
    let invocationContext: InvocationContext | undefined;
    let isResumed = false;
    if (!isBaseAgent(this.agent)) {
      if (!newMessage) {
        throw new Error(`Running a workflow requires a newMessage. Session: ${sessionId}, User: ${userId}`);
      }
      // 第 33 回: 頼みへの返事なら、聞いた実行と同じ id。ふつうの文章なら、新しい実行
      invocationId = resolveInvocationId({ session, newMessage, invocationId: undefined });
      invocationContext = await this.setupContextForNewInvocation({ ...setup, newMessage, invocationId });
    } else if (!this.resumabilityConfig?.isResumable) {
      if (!newMessage) {
        throw new Error(`Running an agent requires a newMessage or a resumable app. Session: ${sessionId}, User: ${userId}`);
      }
      // 第 28 回: 設定が無くても、関数の返事なら、もとの呼び出しと同じ実行の id にする（見つからなければ、新しい実行）
      const resolvedInvocationId = resolveInvocationIdFromFunctionResponses({ session, newMessage, strict: false });
      if (resolvedInvocationId !== undefined) {
        warnIfInvocationIdIgnored(invocationId, resolvedInvocationId);
        invocationId = resolvedInvocationId;
      }
      invocationContext = await this.setupContextForNewInvocation({ ...setup, newMessage, invocationId });
    } else {
      // 第 28 回: 続きから動かせる Runner。返事の id から、どの実行の続きかを探す
      invocationId = resolveInvocationId({ session, newMessage, invocationId });
      if (invocationId) {
        invocationContext = await this.setupContextForResumedInvocation({ ...setup, newMessage, invocationId });
        isResumed = true;
      } else if (newMessage) {
        invocationContext = await this.setupContextForNewInvocation({ ...setup, newMessage });
      }
    }
    if (!invocationContext) {
      return;
    }

    // 第 28 回: 続きのはずが、もう「終わった」と書かれていたら、何も動かさない（本物の 569〜578 行）
    const activeAgentName = invocationContext.agent?.name;
    if (isResumed && activeAgentName && Object.hasOwn(invocationContext.endOfAgents, activeAgentName) && invocationContext.endOfAgents[activeAgentName]) {
      return;
    }

    // 3. プラグインの割り込みで包んで、エージェントを回す
    yield* this.runWithPluginLifecycle({
      invocationContext,
      execute: () => this.runAsyncWithPlugins(invocationContext),
    });
  }

  /** 新しい質問の箱を作る。質問を足し、誰に回すかを決める（本物の 794〜848 行） */
  private async setupContextForNewInvocation(params: SetupContextParams & { newMessage: Content }): Promise<InvocationContext | undefined> {
    const initialContext = this.createInvocationContext({ ...params, userContent: params.newMessage });
    const invocationContext = await this.handleNewMessage({
      newMessage: params.newMessage,
      invocationContext: initialContext,
      stateDelta: params.stateDelta,
    });
    if (!invocationContext) {
      return undefined;
    }

    if (!isBaseAgent(this.agent)) {
      return invocationContext;
    }
    // 第 14 回: 誰に回すかを決める。最後に話したエージェントが、親に戻れるなら、その人に（本物の 828〜832 行）
    // 第 28 回: 関数の返事なら、その関数を呼んだエージェントに
    invocationContext.agent = this.determineAgentForResumption(invocationContext.session, this.agent);
    if (invocationContext.agent !== this.agent) {
      restoreBranchFromHistory(
        invocationContext,
        invocationContext.agent,
        resolveInvocationIdFromFunctionResponses({ session: params.session, newMessage: params.newMessage, strict: false }),
      );
    }
    return invocationContext;
  }

  /**
   * 第 28 回: 止まった実行の、続きの箱を作る（本物の 850〜927 行）。
   * 同じ実行の id で箱を作り、返事をセッションに足し、出来事から控えを組み立て直す。根の係の控えがあれば、根から回す。
   */
  private async setupContextForResumedInvocation(
    params: SetupContextParams & { newMessage?: Content; invocationId: string },
  ): Promise<InvocationContext | undefined> {
    if (params.session.events.length === 0) {
      throw new Error(`Session ${params.session.id} has no events to resume.`);
    }

    const userMessage = params.newMessage ?? findUserMessageForInvocation(params.session.events, params.invocationId);
    if (!userMessage) {
      throw new Error(`No user message available for resuming invocation: ${params.invocationId}`);
    }

    let invocationContext = this.createInvocationContext({ ...params, userContent: userMessage });
    if (params.newMessage) {
      const handledContext = await this.handleNewMessage({
        newMessage: params.newMessage,
        invocationContext,
        stateDelta: params.stateDelta,
      });
      if (!handledContext) {
        return undefined;
      }
      invocationContext = handledContext;
    } else if (params.stateDelta) {
      await this.appendStateDeltaEvent(invocationContext, params.stateDelta);
      if (invocationContext.abortSignal?.aborted) {
        return undefined;
      }
    }

    invocationContext.populateInvocationAgentStates();

    if (isBaseAgent(this.agent) && !Object.hasOwn(invocationContext.endOfAgents, this.agent.name)) {
      invocationContext.agent = this.determineAgentForResumption(invocationContext.session, this.agent);
      if (invocationContext.agent !== this.agent) {
        restoreBranchFromHistory(invocationContext, invocationContext.agent, invocationContext.invocationId);
      }
    }
    return invocationContext;
  }

  /** 第 28 回: 状態の変更だけを、中身の無い user の出来事で足す（本物の 706〜726 行） */
  private async appendStateDeltaEvent(invocationContext: InvocationContext, stateDelta: Record<string, unknown>): Promise<void> {
    await this.sessionService.appendEvent({
      session: invocationContext.session,
      event: createEvent({
        invocationId: invocationContext.invocationId,
        author: 'user',
        actions: createEventActions({ stateDelta }),
      }),
    });
  }

  /** 第 22 回: 質問が届いた。プラグインが返せば差し替えてから、セッションに足す。途中で止められたら undefined */
  private async handleNewMessage(params: {
    newMessage: Content;
    invocationContext: InvocationContext;
    stateDelta?: Record<string, unknown>;
  }): Promise<InvocationContext | undefined> {
    const { invocationContext, stateDelta } = params;
    let message = params.newMessage;

    // 第 28 回: 同じ実行に、もう質問があるなら、2 つ目の質問は足さない。関数の返事は、足す（本物の 738〜762 行）
    if (
      getFunctionResponsesFromContent(message).length === 0 &&
      findUserMessageForInvocation(invocationContext.session.events, invocationContext.invocationId)
    ) {
      logger.warn(
        `Invocation ${invocationContext.invocationId} already has a user message; skipping duplicate user message append.`,
      );
      if (stateDelta) {
        await this.appendStateDeltaEvent(invocationContext, stateDelta);
        if (invocationContext.abortSignal?.aborted) {
          return undefined;
        }
      }
      return invocationContext;
    }

    const pluginUserMessage = await this.pluginManager.runOnUserMessageCallback({
      userMessage: message,
      invocationContext,
    });
    if (invocationContext.abortSignal?.aborted) {
      return undefined;
    }

    let updatedContext = invocationContext;
    if (pluginUserMessage) {
      message = pluginUserMessage;
      updatedContext = invocationContext.clone({ userContent: message });
    }

    await this.appendNewMessageToSession({
      newMessage: message,
      invocationContext: updatedContext,
      stateDelta,
    });
    if (updatedContext.abortSignal?.aborted) {
      return undefined;
    }

    return updatedContext;
  }

  /** 第 22 回: 回す前に、プラグインに聞く。値が返れば、それを答えにして終わる。返らなければ、エージェントを回す */
  private async *runAsyncWithPlugins(invocationContext: InvocationContext): AsyncGenerator<Event, void, void> {
    const beforeRunCallbackResponse = await this.pluginManager.runBeforeRunCallback({ invocationContext });
    if (invocationContext.abortSignal?.aborted) {
      return;
    }

    if (beforeRunCallbackResponse) {
      const earlyExitEvent = createEvent({
        invocationId: invocationContext.invocationId,
        author: 'model',
        content: beforeRunCallbackResponse,
      });
      const outputEvent = await this.processAndAppendEvent({ invocationContext, event: earlyExitEvent });
      if (invocationContext.abortSignal?.aborted) {
        return;
      }

      yield outputEvent;
    } else {
      // エージェントに箱を渡して回し、出来事を 1 つ受けるたびに足してから yield する
      for await (const event of this.runRoot(invocationContext)) {
        if (invocationContext.abortSignal?.aborted) {
          break;
        }

        const outputEvent = await this.processAndAppendEvent({ invocationContext, event });
        if (invocationContext.abortSignal?.aborted) {
          break;
        }

        yield outputEvent;
      }
    }
  }

  /** 第 33 回: 渡されたものを回す。エージェントなら runAsync、ワークフローなら runNodeAsInvocation（本物の 1162〜1171 行） */
  private runRoot(invocationContext: InvocationContext): AsyncGenerator<Event, void, void> {
    return isBaseAgent(this.agent)
      ? requireAgent(invocationContext).runAsync(invocationContext)
      : runNodeAsInvocation(this.agent, invocationContext);
  }

  /** 第 22 回: 実行を包む。投げたら onRunError、投げなければ afterRun。受け取る側が途中でやめたときも afterRun */
  private async *runWithPluginLifecycle({
    invocationContext,
    execute,
  }: {
    invocationContext: InvocationContext;
    execute: () => AsyncGenerator<Event, void, void>;
  }): AsyncGenerator<Event, void, void> {
    let failed = false;
    let completed = false;
    try {
      yield* execute();
      completed = true;
    } catch (error) {
      if (!isInvocationCancellation(error, invocationContext.abortSignal)) {
        failed = true;
        await this.notifyRunError(invocationContext, error);
      }
      throw error;
    } finally {
      if (!failed) {
        await this.finishRun({ invocationContext, closingEarly: !completed });
      }
    }
  }

  /** 第 22 回: 回し終わった。afterRun が投げたら onRunError に知らせる。途中でやめた後なら、投げずに書くだけ */
  private async finishRun({
    invocationContext,
    closingEarly,
  }: {
    invocationContext: InvocationContext;
    closingEarly: boolean;
  }): Promise<void> {
    try {
      await this.pluginManager.runAfterRunCallback({ invocationContext });
    } catch (error) {
      await this.notifyRunError(invocationContext, error);
      if (!closingEarly) {
        throw error;
      }
      console.error(`afterRunCallback failed while closing invocation ${invocationContext.invocationId}.`, error);
    }
  }

  /** 第 22 回: 実行の失敗を、プラグイン全員に知らせる */
  private async notifyRunError(invocationContext: InvocationContext, error: unknown): Promise<void> {
    await this.pluginManager.runOnRunErrorCallback({ invocationContext, error: toError(error) });
  }

  /** 次に回すエージェントを決める（本物の 1338〜1347 行） */
  private determineAgentForResumption(session: Session, rootAgent: BaseAgent): BaseAgent {
    return determineAgentForResumption(session, rootAgent, this.resumabilityConfig);
  }

  /** 1 回の実行の箱を作る（本物の 595〜649 行） */
  private createInvocationContext(params: {
    session: Session;
    runConfig: RunConfig;
    invocationId?: string;
    userContent?: Content;
    abortSignal?: AbortSignal;
  }): InvocationContext {
    const { session, runConfig, userContent, abortSignal } = params;
    return new InvocationContext({
      sessionService: this.sessionService,
      invocationId: params.invocationId || newInvocationContextId(),
      agent: isBaseAgent(this.agent) ? this.agent : undefined,
      session,
      userContent,
      runConfig,
      pluginManager: this.pluginManager,
      abortSignal,
      resumabilityConfig: this.resumabilityConfig,
    });
  }

  /** 質問を、author が user の出来事にして、セッションに足す */
  private async appendNewMessageToSession(params: {
    newMessage: Content;
    invocationContext: InvocationContext;
    stateDelta?: Record<string, unknown>;
  }): Promise<void> {
    const { newMessage, invocationContext, stateDelta } = params;
    if (!newMessage.parts?.length) {
      throw new Error('No parts in the newMessage.');
    }

    const event = createEvent({
      invocationId: invocationContext.invocationId,
      author: 'user',
      actions: stateDelta ? createEventActions({ stateDelta }) : undefined,
      content: newMessage,
    });
    stampEventBranchFromMatchingCall(invocationContext, event);
    await this.sessionService.appendEvent({
      session: invocationContext.session,
      event,
    });
  }

  /**
   * 出来事をセッションに足し、足した出来事を返す（invocationId が無ければ入れる）。第 17 回: partial は足さない（本物の 1212〜1220 行）。
   * 第 22 回: 足す前に、プラグインに見せる。返せば差し替えるが、id・実行の id・時刻は、もとの出来事のもの（本物の 1193〜1208 行）
   */
  private async processAndAppendEvent(params: {
    invocationContext: InvocationContext;
    event: Event;
  }): Promise<Event> {
    const { invocationContext, event } = params;
    const sourceEvent = event.invocationId ? event : { ...event, invocationId: invocationContext.invocationId };
    const modifiedEvent = await this.pluginManager.runOnEventCallback({
      invocationContext,
      event: sourceEvent,
    });
    const partial = modifiedEvent?.partial ?? sourceEvent.partial;
    const outputEvent = modifiedEvent
      ? {
          ...modifiedEvent,
          id: sourceEvent.id,
          invocationId: sourceEvent.invocationId,
          timestamp: sourceEvent.timestamp,
          author: modifiedEvent.author || sourceEvent.author,
          branch: modifiedEvent.branch ?? sourceEvent.branch,
          ...(partial !== undefined ? { partial } : {}),
        }
      : sourceEvent;
    if (!outputEvent.partial) {
      await this.sessionService.appendEvent({
        session: invocationContext.session,
        event: outputEvent,
      });
    }
    return outputEvent;
  }
}

/** 箱を作る 2 つの関数に、共通で渡すもの */
interface SetupContextParams {
  session: Session;
  runConfig: RunConfig;
  invocationId?: string;
  stateDelta?: Record<string, unknown>;
  abortSignal?: AbortSignal;
}

/** 発言の中の、関数の返事を全部取り出す（本物の 1893〜1906 行） */
function getFunctionResponsesFromContent(content?: Content): FunctionResponse[] {
  return content?.parts?.flatMap((part) => part.functionResponse ?? []) ?? [];
}

/** 渡された実行の id と、返事から探した実行の id が違えば、警告する（使うのは、探した方） */
function warnIfInvocationIdIgnored(invocationId: string | undefined, resolvedInvocationId: string | undefined): void {
  if (invocationId && resolvedInvocationId && invocationId !== resolvedInvocationId) {
    logger.warn(
      `Provided invocationId ${invocationId} is ignored because newMessage has a function response with invocationId ${resolvedInvocationId}.`,
    );
  }
}

/**
 * 第 28 回: 関数の返事の id と、セッションの関数呼び出しの id を合わせて、どの実行の続きかを探す（本物の 1916〜1982 行）。
 * 見つからない・2 つ以上の実行にまたがるとき、strict なら投げ、そうでなければ undefined。
 */
function resolveInvocationIdFromFunctionResponses({
  session,
  newMessage,
  strict,
}: {
  session: Session;
  newMessage: Content;
  strict: boolean;
}): string | undefined {
  const pendingIds = new Set(getFunctionResponsesFromContent(newMessage).flatMap((response) => response.id ?? []));
  if (pendingIds.size === 0) {
    return undefined;
  }

  const invocationIds = new Set<string>();
  const missingInvocationIdCallIds: string[] = [];
  for (let i = session.events.length - 1; i >= 0 && pendingIds.size > 0; i--) {
    const event = session.events[i]!;
    for (const functionCall of getFunctionCalls(event)) {
      if (functionCall.id && pendingIds.has(functionCall.id)) {
        if (event.invocationId) {
          invocationIds.add(event.invocationId);
        } else {
          missingInvocationIdCallIds.push(functionCall.id);
        }
        pendingIds.delete(functionCall.id);
      }
    }
  }

  let problem: string | undefined;
  if (pendingIds.size > 0) {
    problem =
      `Function call not found for function response IDs: ${[...pendingIds].join(', ')}. ` +
      'Ensure each function response ID matches an existing function call in the session history.';
  } else if (missingInvocationIdCallIds.length > 0) {
    problem = `Function call event for function response IDs (${missingInvocationIdCallIds.join(', ')}) has no invocationId; cannot resolve a single invocation to resume.`;
  } else if (invocationIds.size > 1) {
    problem =
      `Function responses resolve to multiple invocations: ${[...invocationIds].join(', ')}. ` +
      'All function responses in a single message must belong to the same invocation.';
  }
  if (problem) {
    if (strict) {
      throw new Error(problem);
    }
    return undefined;
  }
  return invocationIds.values().next().value;
}

/** 第 28 回: どの実行の続きか。関数の返事なら、返事の id から探す。ふつうの文章なら、渡された id のまま（無ければ、新しい実行）（本物の 1988〜2025 行） */
function resolveInvocationId({
  session,
  newMessage,
  invocationId,
}: {
  session: Session;
  newMessage: Content | undefined;
  invocationId: string | undefined;
}): string | undefined {
  const functionResponses = getFunctionResponsesFromContent(newMessage);
  if (!newMessage || functionResponses.length === 0) {
    return invocationId;
  }
  if (functionResponses.some((response) => !response.id)) {
    throw new Error('Function response id is required to resume an invocation.');
  }

  const resolvedInvocationId = resolveInvocationIdFromFunctionResponses({ session, newMessage, strict: true });
  warnIfInvocationIdIgnored(invocationId, resolvedInvocationId);
  return resolvedInvocationId ?? invocationId;
}

/** 第 28 回: その実行を始めた質問（関数の返事ではない、user の発言）を探す（本物の 2137〜2152 行） */
function findUserMessageForInvocation(events: readonly Event[], invocationId: string): Content | undefined {
  return events.find(
    (event) =>
      event.invocationId === invocationId &&
      event.author === 'user' &&
      event.content?.parts?.length &&
      getFunctionResponses(event).length === 0,
  )?.content;
}

/** 第 28 回: 関数の返事の出来事に、もとの呼び出しと同じ枝を付ける。2 つ以上の枝にまたがるなら、付けない（本物の 2161〜2197 行） */
function stampEventBranchFromMatchingCall(invocationContext: InvocationContext, event: Event): void {
  const invocationEvents = invocationContext.getEvents({ currentInvocation: true });
  const matchedBranches = new Set<string | undefined>();
  for (const response of getFunctionResponses(event)) {
    const functionCallEvent = response.id ? findEventByFunctionCallId(invocationEvents, response.id) : undefined;
    if (functionCallEvent) {
      matchedBranches.add(functionCallEvent.branch);
    }
  }
  if (matchedBranches.size === 1) {
    event.branch = matchedBranches.values().next().value;
  }
}

/** 第 28 回: 根でないエージェントから始めるとき、その人が前にいた枝に戻す（本物の 2238〜2273 行。本物は、道具の枝を飛ばす） */
function restoreBranchFromHistory(invocationContext: InvocationContext, agent: BaseAgent, invocationId?: string): void {
  const event = invocationContext.session.events.findLast(
    (event) => event.branch && event.author === agent.name && (invocationId === undefined || event.invocationId === invocationId),
  );
  if (event) {
    invocationContext.branch = event.branch;
  }
}

/**
 * 第 14 回: 次の質問を、どのエージェントに回すか。出来事を後ろから見て、user でない、木の中のエージェントの出来事を探す。
 * 根なら根。根でなければ、isRoutableLlmAgent（自分と上の全員が LlmAgent で、親に戻れる）のときだけ、その人。どれでもなければ根。
 * 本物では runner/runner.ts の determineAgentForResumption（1619〜1723 行）。
 * 第 28 回: その前に、最後の出来事が関数の返事なら、その関数を呼んだエージェントを選ぶ（Case 1。1624〜1680 行）。答えを待っているのは、その人だから。
 *   user が送った返事なら、いつでも。エージェントが書いた結果なら、isResumable のときだけ。
 * 本物は、中止の出来事も飛ばす（1649・1696 行）。係の進み具合だけの出来事は、第 27 回から飛ばす（1697 行）。
 */
export function determineAgentForResumption(
  session: Session,
  rootAgent: BaseAgent,
  resumabilityConfig?: ResumabilityConfig,
): BaseAgent {
  // Case 1: 最後の出来事が関数の返事なら、その関数を呼んだエージェント
  const lastIndex = session.events.findLastIndex((event) => !isContentlessUserEvent(event));
  const effectiveEvents = session.events.slice(0, lastIndex + 1);
  const functionCallEvent = findMatchingFunctionCall(effectiveEvents);
  const isResumable = Boolean(resumabilityConfig?.isResumable);
  if (functionCallEvent?.author && (isResumable || effectiveEvents.at(-1)?.author === 'user')) {
    const conflictingAuthors = getConflictingFunctionResponseAuthors(effectiveEvents);
    if (conflictingAuthors && isResumable) {
      throw new Error(
        'Function responses in the last event resolve to function calls from more than one agent ' +
          `(at least "${conflictingAuthors[0]}" and "${conflictingAuthors[1]}"); cannot determine a single agent to resume.`,
      );
    }
    const resumedAgent = conflictingAuthors ? undefined : rootAgent.findAgent(functionCallEvent.author);
    if (resumedAgent) {
      return resumedAgent;
    }
  }

  // Case 2: 後ろから見て、最後に話した、移せるエージェント
  for (let i = session.events.length - 1; i >= 0; i--) {
    const event = session.events[i]!;
    if (event.author === 'user' || !event.author || isAgentStateCheckpointEvent(event)) {
      continue;
    }

    if (event.author === rootAgent.name) {
      return rootAgent;
    }

    const agent = rootAgent.findSubAgent(event.author);
    if (!agent) {
      // 木に無い名前の出来事は飛ばす（本物は警告を出す）
      continue;
    }
    if (isRoutableLlmAgent(agent)) {
      return agent;
    }
  }
  // Case 3: 根
  return rootAgent;
}

/** 第 27 回: 係の進み具合だけを載せた、中身の無い出来事か（本物の 1730〜1735 行） */
function isAgentStateCheckpointEvent(event: Event): boolean {
  return (event.actions.agentState != null || Boolean(event.actions.endOfAgent)) && !event.content?.parts?.length;
}

/**
 * このエージェントから、木の上へ移っていけるか。自分と上の全員が LlmAgent で、誰も disallowTransferToParent でないこと。
 * 本物では runner/runner.ts の isRoutableLlmAgent（1780〜1792 行）。
 */
export function isRoutableLlmAgent(agentToRun: BaseAgent): boolean {
  let agent: BaseAgent | undefined = agentToRun;
  while (agent) {
    if (!isLlmAgent(agent)) {
      return false;
    }
    if (agent.disallowTransferToParent) {
      return false;
    }
    agent = agent.parentAgent;
  }
  return true;
}
