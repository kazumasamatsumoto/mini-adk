// 第 36 回: 1 回の頼みを動かす間の、情報の箱。届いた頼み（requestContext）と、ADK の会話（userId・sessionId など）を、1 つに持つ。
// 本物では adk-js/core/src/a2a/executor_context.ts の ExecutorContext（15〜27 行）と createExecutorContext（37〜58 行）。
// 本物との違い: 頼みに付いた追加の情報（a2aMetadata）は無い。
import type { Event } from '../events/event.ts';
import type { Content } from '../genai_types.ts';
import type { Session } from '../sessions/session.ts';
import type { RequestContext } from './server/default_request_handler.ts';

export interface ExecutorContext {
  userId: string;
  sessionId: string;
  appName: string;
  readonlyState: Record<string, unknown>;
  events: Event[];
  userContent: Content;
  requestContext: RequestContext;
}

export function createExecutorContext({
  session,
  userContent,
  requestContext,
}: {
  session: Session;
  userContent: Content;
  requestContext: RequestContext;
}): ExecutorContext {
  return {
    userId: session.userId,
    sessionId: session.id,
    appName: session.appName,
    readonlyState: session.state,
    events: session.events,
    userContent,
    requestContext,
  };
}
