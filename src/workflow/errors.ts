// 第 30 回: ノードを動かしているときのエラー。
// 本物では adk-js/core/src/workflow/errors.ts の NodeTimeoutError（48〜65 行）・NodeReportedError（108〜134 行）・InvocationAbortedError（148〜154 行）。
// 第 31 回: 入力や出力の形が違うときの NodeSchemaValidationError（198〜229 行）を足した。
// 見分けるのは、名前（name）で。本物と同じ。
// 本物との違い: ctx.runNode の子が待ちに入ったときの NodeInterruptedError・子が失敗したときの DynamicNodeFailError は、まだ無い。

/** 決めた時間（timeout）の内に、終わらなかった */
export class NodeTimeoutError extends Error {
  readonly nodeName: string;
  readonly timeout: number;

  constructor(options: { nodeName: string; timeout: number }) {
    super(`Node '${options.nodeName}' timed out after ${options.timeout} seconds.`);
    this.name = 'NodeTimeoutError';
    this.nodeName = options.nodeName;
    this.timeout = options.timeout;
  }
}

export function isNodeTimeoutError(e: unknown): e is NodeTimeoutError {
  return e instanceof Error && e.name === 'NodeTimeoutError';
}

/** 投げずに、エラーの出来事を出して、何も残さずに終わった */
export class NodeReportedError extends Error {
  readonly code: string;
  readonly nodeName: string;

  constructor(options: { nodeName: string; errorCode?: string; errorMessage?: string }) {
    const code = options.errorCode ?? 'UNKNOWN_ERROR';
    const detail = options.errorMessage ?? code;
    super(`Node '${options.nodeName}' failed: ${code === 'UNKNOWN_ERROR' ? detail : `${code}: ${detail}`}`);
    this.name = 'NodeReportedError';
    this.code = code;
    this.nodeName = options.nodeName;
  }
}

export function isNodeReportedError(e: unknown): e is NodeReportedError {
  return e instanceof Error && e.name === 'NodeReportedError';
}

/** ノードの失敗ではなく、外から止められた */
export class InvocationAbortedError extends Error {
  constructor(message = 'Invocation aborted.') {
    super(message);
    this.name = 'InvocationAbortedError';
  }
}

export function isInvocationAbortedError(e: unknown): e is InvocationAbortedError {
  return e instanceof Error && e.name === 'InvocationAbortedError';
}

/** 第 31 回: 入力か出力が、決めた形に合わない。もとのエラー（どの項目か）は cause に残す */
export class NodeSchemaValidationError extends Error {
  readonly nodeName: string;
  readonly direction: 'input' | 'output';

  constructor(options: { nodeName: string; direction: 'input' | 'output'; cause: unknown }) {
    const detail = options.cause instanceof Error ? options.cause.message : String(options.cause);
    super(`Node '${options.nodeName}' ${options.direction} does not match its ${options.direction}Schema: ${detail}`, { cause: options.cause });
    this.name = 'NodeSchemaValidationError';
    this.nodeName = options.nodeName;
    this.direction = options.direction;
  }
}

export function isNodeSchemaValidationError(e: unknown): e is NodeSchemaValidationError {
  return e instanceof Error && e.name === 'NodeSchemaValidationError';
}
