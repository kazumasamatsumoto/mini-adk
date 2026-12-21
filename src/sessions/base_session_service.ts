// 第 9 回: セッションをしまう係の土台 BaseSessionService。
// 本物では adk-js/core/src/sessions/base_session_service.ts の abstract class BaseSessionService（107〜235 行）と
// upsertSessionEvent（241〜248 行）。
//
// 第 11 回: 出来事の stateDelta を state に移す所を、本物と同じ順にした。temp: を先に state に書き（applyTempState）、
// 出来事から temp: を外し（trimTempDeltaState。253〜271 行）、残りを state に書いて出来事を足す（commitEventToSession）。
// app:・user:・セッションの 3 つの状態を 1 つにする mergeStates（300〜316 行）も足した。
//
// 第 17 回: appendEvent は、ストリーミングの途中の出来事（partial）を足さずに、そのまま返す（本物の 171〜173 行）。
//
// 本物との違い: 本物の appendEvent は、書き込みの順を確かめて（shouldApplyDeltaWrite）、新しい値を古い stateDelta で巻き戻さない。
// mini-adk には書き込みの順の印が無い。listSessions は作っていない。
import type { Event } from '../events/event.ts';
import { defineStateProperty } from './internal_state.ts';
import type { CompositeSessionKey, Session } from './session.ts';
import { State } from './state.ts';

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

  /** 渡されたセッションに、出来事を 1 つ足し、その stateDelta を state に移す。足した出来事を返す */
  async appendEvent({ session, event }: AppendEventRequest): Promise<Event> {
    // 第 17 回: 細切れは足さない（state にも触れない）
    if (event.partial) {
      return event;
    }

    // temp: は、出来事から外す前に state に書く。同じ実行の間は、渡された session から読めるように
    this.applyTempState({ session, event });
    event = trimTempDeltaState(event);
    return this.commitEventToSession({ session, event });
  }

  /** temp: で始まる項目だけを、state に書く */
  protected applyTempState(request: AppendEventRequest): void {
    this.applyStateEntries(request, (key) => key.startsWith(State.TEMP_PREFIX));
  }

  /** 残りの項目を state に書き、出来事を足す */
  protected commitEventToSession({ session, event }: AppendEventRequest): Event {
    this.applyStateEntries({ session, event });
    upsertSessionEvent(session, event);
    return event;
  }

  /** 出来事の actions.stateDelta を、1 つずつ、セッションの state に書く */
  private applyStateEntries({ session, event }: AppendEventRequest, predicate?: (key: string) => boolean): void {
    if (!event.actions || !event.actions.stateDelta) {
      return;
    }
    for (const [key, value] of Object.entries(event.actions.stateDelta)) {
      if (predicate && !predicate(key)) {
        continue;
      }
      defineStateProperty(session.state, key, value);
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

/** 出来事の stateDelta から、temp: で始まる項目を外す（出来事を書き換える） */
export function trimTempDeltaState(event: Event): Event {
  if (!event.actions || !event.actions.stateDelta) {
    return event;
  }

  const filteredStateDelta: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(event.actions.stateDelta)) {
    if (!key.startsWith(State.TEMP_PREFIX)) {
      defineStateProperty(filteredStateDelta, key, value);
    }
  }
  event.actions.stateDelta = filteredStateDelta;
  return event;
}

/** アプリ・ユーザー・セッションの状態を、1 つの写しにまとめる。app: と user: は、ここで付け直す */
export function mergeStates(
  appState: Record<string, unknown> = {},
  userState: Record<string, unknown> = {},
  sessionState: Record<string, unknown> = {},
): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(sessionState)) {
    defineStateProperty(merged, k, structuredClone(v));
  }
  for (const [k, v] of Object.entries(appState)) {
    defineStateProperty(merged, State.APP_PREFIX + k, structuredClone(v));
  }
  for (const [k, v] of Object.entries(userState)) {
    defineStateProperty(merged, State.USER_PREFIX + k, structuredClone(v));
  }
  return merged;
}
