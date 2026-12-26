// 第 23 回: 記録を書く先 logger。ログのプラグイン（LoggingPlugin）が 1 行ずつ渡す相手。
// 本物では adk-js/core/src/utils/logger.ts の Logger（18〜35 行）・SimpleLogger（52〜89 行）・setLogger（111 行）・logger（167〜189 行）。
//
// 書く所（logger.info など）と、書く先（setLogger で入れたもの）を分けてある。書く先は、あとから差し替えられる。
// 本物との違い: 本物は、Node.js では winston で書く（utils/logger_node.ts）。mini-adk は、ブラウザ用と同じ SimpleLogger（console）だけ。
// 前の回までに console.warn・console.error で書いていた所は、そのままにした。

/** 記録の重さ。本物は enum。mini-adk は node で型を外して動かすので、同じ名前のオブジェクトと型にした */
export const LogLevel = { DEBUG: 0, INFO: 1, WARN: 2, ERROR: 3 } as const;
export type LogLevel = (typeof LogLevel)[keyof typeof LogLevel];

/** 書く先の形。setLogger には、この形のものなら何でも渡せる */
export interface Logger {
  log(level: LogLevel, ...args: unknown[]): void;
  debug(...args: unknown[]): void;
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
  setLogLevel(level: LogLevel): void;
}

const CONSOLE_METHOD = ['debug', 'info', 'warn', 'error'] as const;

/** 既定の書く先。重さ・時刻を付けて console に書く。境目より軽いものは書かない */
class SimpleLogger implements Logger {
  private logLevel: LogLevel = LogLevel.INFO;

  setLogLevel(level: LogLevel): void {
    this.logLevel = level;
  }

  log(level: LogLevel, ...messages: unknown[]): void {
    if (this.logLevel > level) {
      return;
    }

    const method = CONSOLE_METHOD[level];
    const timestamp = new Date().toISOString();
    console[method](`${method.toUpperCase()}: [ADK] ${timestamp} ${messages.join(' ')}`);
  }

  debug(...messages: unknown[]): void {
    this.log(LogLevel.DEBUG, ...messages);
  }

  info(...messages: unknown[]): void {
    this.log(LogLevel.INFO, ...messages);
  }

  warn(...messages: unknown[]): void {
    this.log(LogLevel.WARN, ...messages);
  }

  error(...messages: unknown[]): void {
    this.log(LogLevel.ERROR, ...messages);
  }
}

/** 何も書かない書く先。setLogger(null) のとき */
class NoOpLogger implements Logger {
  setLogLevel(): void {}
  log(): void {}
  debug(): void {}
  info(): void {}
  warn(): void {}
  error(): void {}
}

let currentLogger: Logger = new SimpleLogger();

/** 書く先を差し替える。null なら、何も書かない */
export function setLogger(customLogger: Logger | null): void {
  currentLogger = customLogger ?? new NoOpLogger();
}

/** 今の書く先 */
export function getLogger(): Logger {
  return currentLogger;
}

/** 既定の書く先に戻す */
export function resetLogger(): void {
  currentLogger = new SimpleLogger();
}

/** 書く境目を変える */
export function setLogLevel(level: LogLevel): void {
  logger.setLogLevel(level);
}

/** 書く所が使う口。呼ばれるたびに、今の書く先に渡す。だから、先に import してあっても、差し替えが効く */
export const logger: Logger = {
  setLogLevel: (level) => currentLogger.setLogLevel(level),
  log: (level, ...args) => currentLogger.log(level, ...args),
  debug: (...args) => currentLogger.debug(...args),
  info: (...args) => currentLogger.info(...args),
  warn: (...args) => currentLogger.warn(...args),
  error: (...args) => currentLogger.error(...args),
};
