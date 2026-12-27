// 第 36 回: 届いた頼みを、自分のエージェントの Runner に渡し、流れてくる出来事を A2A の知らせに直す係。ここが、受ける側の中心。
// 第 37 回: 関数呼び出し・関数の結果・ファイル・考えの途中も載せ、出来事のメモ（metadata）も付けて返すようにした。
// 本物では adk-js/core/src/a2a/agent_executor.ts の A2AAgentExecutor（107〜317 行）・convertAdkEventToA2AEvent（319〜359 行）・resolveA2aUserId（374〜387 行）・getAdkSession（392〜412 行）。
//
// 本物との違い:
//   - 認証が無いので、使う人の名前は、いつも A2A_USER_<会話の番号>
//   - 割り込み（beforeExecuteCallback など）と、変換の差し替え（a2aPartConverter など）は無い
//   - 人への確認が残っている会話に、返事の無い頼みが来たら止める所（getUnansweredRequestEvent。155〜175 行）は無い
//   - 遠くから届いた頼みだという印（remoteDelivered。208 行）は付けない
//   - 細切れ（partial）は届かない。Runner を、既定の届け方（NONE）で回すため。本物は SSE で回す
//   - 仕事の途中で止める cancelTask は無い（本物も「まだ」と投げる。259〜261 行）
import type { Event } from '../events/event.ts';
import { Runner } from '../runner/runner.ts';
import type { RunnerConfig } from '../runner/runner.ts';
import type { BaseSessionService } from '../sessions/base_session_service.ts';
import type { Session } from '../sessions/session.ts';
import { getErrorMessage } from '../utils/error_utils.ts';
import { createTask, createTaskArtifactUpdateEvent, createTaskFailedEvent, createTaskWorkingEvent } from './a2a_event.ts';
import { getFinalTaskStatusUpdate } from './event_processor_utils.ts';
import { createExecutorContext } from './executor_context.ts';
import type { ExecutorContext } from './executor_context.ts';
import { getA2AEventMetadata, getA2ASessionMetadata } from './metadata_converter_utils.ts';
import { toA2AParts, toGenAIContent } from './part_converter_utils.ts';
import type { AgentExecutor, ExecutionEventBus, RequestContext } from './server/default_request_handler.ts';
import type { TaskArtifactUpdateEvent } from './types.ts';

export interface AgentExecutorConfig {
  /** 回す係。作り方（RunnerConfig）を渡してもよい */
  runner: Runner | RunnerConfig;
}

export class A2AAgentExecutor implements AgentExecutor {
  private readonly runner: Runner;

  constructor({ runner }: AgentExecutorConfig) {
    this.runner = runner instanceof Runner ? runner : new Runner(runner);
  }

  async execute(ctx: RequestContext, eventBus: ExecutionEventBus): Promise<void> {
    const { taskId, contextId } = ctx;
    const userContent = toGenAIContent(ctx.userMessage);

    const userId = resolveA2aUserId(ctx);
    const sessionId = contextId;
    const { sessionService, appName } = this.runner;
    const session = await getAdkSession(userId, sessionId, sessionService, appName);
    const executorContext = createExecutorContext({ session, userContent, requestContext: ctx });
    const metadata = getA2ASessionMetadata(executorContext);

    try {
      if (!ctx.task) {
        eventBus.publish(createTask({ taskId, contextId, message: ctx.userMessage, metadata }));
      }
      eventBus.publish(createTaskWorkingEvent({ taskId, contextId, metadata }));

      const adkEvents: Event[] = [];
      for await (const adkEvent of this.runner.runAsync({ userId, sessionId, newMessage: userContent })) {
        adkEvents.push(adkEvent);
        const a2aEvent = convertAdkEventToA2AEvent(adkEvent, executorContext);
        if (a2aEvent) {
          eventBus.publish(a2aEvent);
        }
      }

      eventBus.publish(getFinalTaskStatusUpdate(adkEvents, executorContext));
    } catch (e) {
      const error = new Error(`Agent run failed: ${getErrorMessage(e)}`);
      eventBus.publish(createTaskFailedEvent({ taskId, contextId, error, metadata }));
    }
  }
}

/** ADK の出来事 1 つを、できたもの 1 つに直す。中身が無ければ、何も返さない */
function convertAdkEventToA2AEvent(
  adkEvent: Event,
  executorContext: ExecutorContext,
): TaskArtifactUpdateEvent | undefined {
  const parts = toA2AParts(adkEvent.content?.parts, adkEvent.longRunningToolIds);
  if (parts.length === 0) {
    return undefined;
  }
  const { taskId, contextId } = executorContext.requestContext;
  return createTaskArtifactUpdateEvent({
    taskId,
    contextId,
    parts,
    metadata: getA2AEventMetadata(adkEvent, executorContext),
    append: adkEvent.partial,
    lastChunk: !adkEvent.partial,
  });
}

/** だれとして動かすか。認証が無いので、会話ごとに名前を作る */
export function resolveA2aUserId(ctx: RequestContext): string {
  return `A2A_USER_${ctx.contextId}`;
}

/** 会話を取り出す。無ければ、作る */
async function getAdkSession(
  userId: string,
  sessionId: string,
  sessionService: BaseSessionService,
  appName: string,
): Promise<Session> {
  const session = await sessionService.getSession({ appName, userId, sessionId });
  if (session) {
    return session;
  }
  return sessionService.createSession({ appName, userId, sessionId });
}
