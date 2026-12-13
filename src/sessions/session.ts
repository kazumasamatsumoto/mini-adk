// 第 9 回: 会話 1 つの入れ物 Session と、それを作る createSession。
// 本物では adk-js/core/src/sessions/session.ts の interface Session（26〜58 行）と createSession（66〜80 行）。
import type { Event } from '../events/event.ts';

/** appName・userId・sessionId の 3 つで、セッションを 1 つに決める（本物の CompositeSessionKey） */
export interface CompositeSessionKey {
  appName: string;
  userId: string;
  sessionId: string;
}

/** 会話 1 つ。これまでの出来事（events）と状態（state）を持つ */
export interface Session {
  /** セッションの id */
  id: string;

  /** どのアプリのセッションか */
  appName: string;

  /** どのユーザーのセッションか */
  userId: string;

  /** セッションの状態（出来事の actions.stateDelta が書き込まれる） */
  state: Record<string, unknown>;

  /** これまでの出来事（ユーザーの質問・モデルの返事・関数呼び出しと結果など） */
  events: Event[];

  /** 最後に出来事を足した時刻（出来事の timestamp） */
  lastUpdateTime: number;
}

/** 一部だけを渡して、セッションを作る。無い項目は空で埋める */
export function createSession(
  params: Partial<Session> & {
    id: string;
    appName: string;
  },
): Session {
  return {
    id: params.id,
    appName: params.appName,
    userId: params.userId || '',
    state: params.state || {},
    events: params.events || [],
    lastUpdateTime: params.lastUpdateTime || 0,
  };
}
