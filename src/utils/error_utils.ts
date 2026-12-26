// 第 22 回: 投げられたものを調べる小さな関数。Runner と BaseAgent が、失敗をプラグインに知らせるときに使う。
// 本物では adk-js/core/src/utils/error_utils.ts の toError（53〜57 行）と isInvocationCancellation（60 行〜）。
// 第 24 回: 投げられたものを文にする getErrorMessage（本物の 118〜124 行）と、値の種類を言う describeValueType（224〜234 行）を足した。
// 本物との違い: 本物は、読むと投げる項目を持つオブジェクトにも備えている。mini-adk は、Error の cause をたどるだけ。

/** 投げられたものが Error でなければ、Error で包む（もとのものは cause に入れる） */
export function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error('Execution threw a non-Error value.', { cause: error });
}

/** 失敗ではなく、外から止めた（abort）ために投げられたものか。cause を 32 段までたどる */
export function isInvocationCancellation(error: unknown, signal?: AbortSignal): boolean {
  if (!signal?.aborted) {
    return false;
  }
  let current = error;
  for (let depth = 0; depth < 32; depth++) {
    if (Object.is(current, signal.reason)) {
      return true;
    }
    if (!(current instanceof Error)) {
      return false;
    }
    if (current.name === 'AbortError') {
      return true;
    }
    current = current.cause;
  }
  return false;
}

/** 投げられたものの文。message が文字ならそれ、ほかは String() */
export function getErrorMessage(err: unknown): string {
  const message = typeof err === 'object' && err !== null ? (err as { message?: unknown }).message : undefined;
  return typeof message === 'string' ? message : String(err);
}

/** 値の種類の名前（null・Array・number など）。渡し間違いを知らせる文に使う */
export function describeValueType(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  if (typeof value === 'object') {
    return (value as { constructor?: { name?: string } }).constructor?.name ?? 'object';
  }
  return typeof value;
}
