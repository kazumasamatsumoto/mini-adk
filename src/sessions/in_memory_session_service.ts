// 第 9 回: セッションを、メモリの中の表にしまう InMemorySessionService。
// 本物では adk-js/core/src/sessions/in_memory_session_service.ts の class InMemorySessionService（48〜349 行）。
// しまう表は appName → userId → sessionId → Session の 3 段。どの段も Object.create(null) で作る
// （'__proto__' のような名前が来ても、Object.prototype を書き換えないように。本物の 39〜46 行の説明と同じ）。
//
// 取り出すときは、しまってあるものの写しを返す（本物は lodash の cloneDeep、mini-adk は Node の structuredClone）。
// そのため appendEvent は、渡された写しと、しまってあるものの、両方に足す（本物の 296 行と 343 行）。
//
// 本物との違い: 状態の app:・user:・temp: の扱い（appState・userState と mergeStates）は第 11 回。listSessions は作っていない。
// 警告は、本物は logger.warn、mini-adk は console.warn。
import { randomUUID } from 'node:crypto';
import type { Event } from '../events/event.ts';
import { BaseSessionService } from './base_session_service.ts';
import type {
  AppendEventRequest,
  CreateSessionRequest,
  DeleteSessionRequest,
  GetSessionRequest,
} from './base_session_service.ts';
import { createSession } from './session.ts';
import type { Session } from './session.ts';

export class InMemorySessionService extends BaseSessionService {
  /** appName → userId → sessionId → Session */
  private sessions: Record<string, Record<string, Record<string, Session>>> = Object.create(null);

  async createSession({ appName, userId, state, sessionId }: CreateSessionRequest): Promise<Session> {
    const session = createSession({
      // 前後の空白は落とす。空なら作る
      id: sessionId?.trim() || randomUUID(),
      appName,
      userId,
      state: { ...state },
      events: [],
      lastUpdateTime: Date.now(),
    });

    if (!this.sessions[appName]) {
      this.sessions[appName] = Object.create(null);
    }
    // 「!」は、noUncheckedIndexedAccess の型の確認のため（すぐ上の if で入れてある）
    if (!this.sessions[appName]![userId]) {
      this.sessions[appName]![userId] = Object.create(null);
    }

    this.sessions[appName]![userId]![session.id] = session;

    return structuredClone(session);
  }

  async getSession({ appName, userId, sessionId, config }: GetSessionRequest): Promise<Session | undefined> {
    if (
      !this.sessions[appName] ||
      !this.sessions[appName][userId] ||
      !this.sessions[appName][userId][sessionId]
    ) {
      return undefined;
    }

    const session: Session = this.sessions[appName][userId][sessionId];
    const copiedSession = structuredClone(session);

    if (config) {
      if (config.numRecentEvents) {
        copiedSession.events = copiedSession.events.slice(-config.numRecentEvents);
      }
      if (config.afterTimestamp) {
        let i = copiedSession.events.length - 1;
        while (i >= 0) {
          if (copiedSession.events[i]!.timestamp < config.afterTimestamp) {
            break;
          }
          i--;
        }
        if (i >= 0) {
          copiedSession.events = copiedSession.events.slice(i + 1);
        }
      }
    }

    return copiedSession;
  }

  async deleteSession({ appName, userId, sessionId }: DeleteSessionRequest): Promise<void> {
    const session = await this.getSession({ appName, userId, sessionId });
    if (!session) {
      return;
    }
    delete this.sessions[appName]![userId]![sessionId];
  }

  override async appendEvent({ session, event }: AppendEventRequest): Promise<Event> {
    await super.appendEvent({ session, event });
    session.lastUpdateTime = event.timestamp;

    const appName = session.appName;
    const userId = session.userId;
    const sessionId = session.id;

    const warning = (message: string) => {
      console.warn(`Failed to append event to session ${sessionId}: ${message}`);
    };

    if (!this.sessions[appName]) {
      warning(`appName ${appName} not in sessions`);
      return event;
    }
    if (!this.sessions[appName][userId]) {
      warning(`userId ${userId} not in sessions[appName]`);
      return event;
    }
    if (!this.sessions[appName][userId][sessionId]) {
      warning(`sessionId ${sessionId} not in sessions[appName][userId]`);
      return event;
    }

    const storageSession: Session = this.sessions[appName][userId][sessionId];
    await super.appendEvent({ session: storageSession, event });

    storageSession.lastUpdateTime = event.timestamp;

    return event;
  }
}
