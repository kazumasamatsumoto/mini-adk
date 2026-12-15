// 第 10 回: 全部をつなぐ係 Runner。
// 本物では adk-js/core/src/runner/runner.ts の class Runner:
//   runAsync（391〜402 行）→ runAsyncInternal（404〜593 行）→ resolveSession（316〜325 行）でセッションを取り出す
//   → setupContextForNewInvocation → handleNewMessage → appendNewMessageToSession（651〜704 行）で質問を足す
//   → runAsyncWithPlugins（944〜1020 行）→ runRoot（1162〜1171 行）が agent.runAsync を回し
//   → processAndAppendEvent（1179〜1222 行）で出来事を足してから yield する。
//
// 本物との違い: プラグイン・再開（resumability）・ワークフロー・ファイル（artifact）・記憶（memory）・圧縮（compaction）・
// 実行の記録（telemetry）・道具の後片付け（close）は作っていない。実行の文脈（InvocationContext）は第 12 回なので、
// エージェントには session・invocationId・runConfig・abortSignal をそのまま渡す。
// 第 11 回: 状態の変更（stateDelta）を、質問と一緒に渡せるようにした。質問の出来事の actions に載り、appendEvent が state に移す。
import { newInvocationContextId } from '../agents/invocation_context.ts';
import type { LlmAgent, RunConfig } from '../agents/llm_agent.ts';
import { SessionNotFoundError } from '../errors/session_not_found_error.ts';
import { createEvent } from '../events/event.ts';
import type { Event } from '../events/event.ts';
import { createEventActions } from '../events/event_actions.ts';
import type { Content } from '../genai_types.ts';
import type { BaseSessionService } from '../sessions/base_session_service.ts';
import type { Session } from '../sessions/session.ts';

/** Runner を作るときに渡すもの。本物の RunnerConfig（126〜201 行）のうち、この回で使う 4 つ */
export interface RunnerConfig {
  /** アプリの名前。セッションを引く表の 1 段目 */
  appName: string;
  /** 回すエージェント */
  agent: LlmAgent;
  /** セッションをしまう係 */
  sessionService: BaseSessionService;
  /** 無いセッションを渡されたら作るか。既定は false（エラーにする） */
  autoCreateSession?: boolean;
}

/** Runner.runAsync に渡すもの（本物の 391〜400 行のうち、customMetadata を除いたもの） */
export interface RunnerRunAsyncParams {
  userId: string;
  sessionId: string;
  /** 1 回の実行の id。無ければ作る */
  invocationId?: string;
  /** 質問。本物では、止まった実行の再開のときは省けるが、mini-adk は再開を作っていないので要る */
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
  readonly agent: LlmAgent;
  readonly sessionService: BaseSessionService;
  readonly autoCreateSession: boolean;

  constructor(input: RunnerConfig) {
    if (!input.agent) {
      throw new Error('agent must be provided in runner constructor');
    }
    this.appName = input.appName;
    this.agent = input.agent;
    this.sessionService = input.sessionService;
    this.autoCreateSession = input.autoCreateSession ?? false;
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
    if (!newMessage) {
      throw new Error(`Running an agent requires a newMessage. Session: ${sessionId}, User: ${userId}`);
    }

    // 2. 質問を、user の出来事にして足す
    const invocationId = params.invocationId || newInvocationContextId();
    await this.appendNewMessageToSession({ session, invocationId, newMessage, stateDelta: params.stateDelta });
    if (params.abortSignal?.aborted) {
      return;
    }

    // 3. エージェントを回し、出来事を 1 つ受けるたびに足してから yield する
    for await (const event of this.agent.runAsync({
      session,
      invocationId,
      runConfig: params.runConfig,
      abortSignal: params.abortSignal,
    })) {
      if (params.abortSignal?.aborted) {
        break;
      }

      const outputEvent = await this.processAndAppendEvent({ session, invocationId, event });
      if (params.abortSignal?.aborted) {
        break;
      }

      yield outputEvent;
    }
  }

  /** 質問を、author が user の出来事にして、セッションに足す */
  private async appendNewMessageToSession(params: {
    session: Session;
    invocationId: string;
    newMessage: Content;
    stateDelta?: Record<string, unknown>;
  }): Promise<void> {
    const { session, invocationId, newMessage, stateDelta } = params;
    if (!newMessage.parts?.length) {
      throw new Error('No parts in the newMessage.');
    }

    const event = createEvent({
      invocationId,
      author: 'user',
      actions: stateDelta ? createEventActions({ stateDelta }) : undefined,
      content: newMessage,
    });
    await this.sessionService.appendEvent({
      session,
      event,
    });
  }

  /** 出来事をセッションに足し、足した出来事を返す（invocationId が無ければ入れる） */
  private async processAndAppendEvent(params: {
    session: Session;
    invocationId: string;
    event: Event;
  }): Promise<Event> {
    const { session, invocationId, event } = params;
    const outputEvent = event.invocationId ? event : { ...event, invocationId };
    await this.sessionService.appendEvent({
      session,
      event: outputEvent,
    });
    return outputEvent;
  }
}
