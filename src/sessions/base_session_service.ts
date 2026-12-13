// 第 9 回: セッションをしまう係の土台 BaseSessionService。
// 本物では adk-js/core/src/sessions/base_session_service.ts の abstract class BaseSessionService（107〜235 行）と
// upsertSessionEvent（241〜248 行）。
//
// 本物との違い: 本物の appendEvent は、ストリーミングの途中の出来事（partial）を足さずに返し（171〜173 行）、
// 状態の temp: で始まる項目を出来事から外し（trimTempDeltaState）、書き込みの順を確かめてから state に書く。
// mini-adk の出来事にはまだ partial が無く（第 17 回）、状態の決まり（temp:・app:・user:）は第 11 回なので、
// ここでは stateDelta をそのまま state に書くだけにした。listSessions は作っていない。
import type { Event } from '../events/event.ts';
import type { CompositeSessionKey, Session } from './session.ts';

/** getSession で、どの出来事を取り出すか */
export interface GetSessionConfig {
  /** 最後の n 個だけ */
  numRecentEvents?: number;
  /** この時刻（ミリ秒）より前の出来事を落とす */
  afterTimestamp?: number;
}

/** createSession に渡すもの */
export interface CreateSessionRequest {
  appName: string;
  userId: string;
  /** はじめの状態 */
  state?: Record<string, unknown>;
  /** セッションの id。無ければ作る */
  sessionId?: string;
}

/** getSession に渡すもの */
export interface GetSessionRequest extends CompositeSessionKey {
  config?: GetSessionConfig;
}

/** deleteSession に渡すもの */
export type DeleteSessionRequest = CompositeSessionKey;

/** appendEvent に渡すもの */
export interface AppendEventRequest {
  /** 出来事を足すセッション */
  session: Session;
  /** 足す出来事 */
  event: Event;
}

export abstract class BaseSessionService {
  /** セッションを作って、しまう */
  abstract createSession(request: CreateSessionRequest): Promise<Session>;

  /** セッションを取り出す。無ければ undefined */
  abstract getSession(request: GetSessionRequest): Promise<Session | undefined>;

  /** セッションを取り出す。無ければ作る */
  async getOrCreateSession(request: CreateSessionRequest): Promise<Session> {
    if (!request.sessionId) {
      return this.createSession(request);
    }
    const session = await this.getSession({
      appName: request.appName,
      userId: request.userId,
      sessionId: request.sessionId,
    });
    if (session) {
      return session;
    }
    return this.createSession(request);
  }

  /** セッションを消す */
  abstract deleteSession(request: DeleteSessionRequest): Promise<void>;

  /** 渡されたセッションに、出来事を 1 つ足す。足した出来事を返す */
  async appendEvent({ session, event }: AppendEventRequest): Promise<Event> {
    this.updateSessionState({ session, event });
    upsertSessionEvent(session, event);
    return event;
  }

  /** 出来事の actions.stateDelta を、セッションの state に書く */
  private updateSessionState({ session, event }: AppendEventRequest): void {
    if (!event.actions || !event.actions.stateDelta) {
      return;
    }
    for (const [key, value] of Object.entries(event.actions.stateDelta)) {
      session.state[key] = value;
    }
  }
}

/** 同じ id の出来事があれば置き換え、無ければ後ろに足す */
export function upsertSessionEvent(session: Session, event: Event): void {
  const index = session.events.findIndex((e) => e.id === event.id);
  if (index >= 0) {
    session.events[index] = event;
  } else {
    session.events.push(event);
  }
}
