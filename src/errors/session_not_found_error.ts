// 第 10 回: セッションが見つからないときのエラー。
// 本物では adk-js/core/src/errors/session_not_found_error.ts の class SessionNotFoundError（10〜18 行）。

/** セッションが見つからない（Runner.runAsync が、取り出せなかったときに投げる） */
export class SessionNotFoundError extends Error {
  constructor(message = 'Session not found.') {
    super(message);
    this.name = 'SessionNotFoundError';
  }
}
