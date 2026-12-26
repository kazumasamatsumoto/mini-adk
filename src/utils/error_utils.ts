// 第 22 回: 投げられたものを調べる小さな関数。Runner と BaseAgent が、失敗をプラグインに知らせるときに使う。
// 本物では adk-js/core/src/utils/error_utils.ts の toError（53〜57 行）と isInvocationCancellation（60 行〜）。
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
