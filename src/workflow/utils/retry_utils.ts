// 第 34 回: やり直すかと、何秒待つかを決める関数。どちらも、控えの attemptCount（何回目の挑戦か）を読むだけで、書かない。
// 本物では adk-js/core/src/workflow/utils/retry_utils.ts の errorNames（28〜39 行）・shouldRetryNode（67〜90 行）・getRetryDelaySeconds（108〜135 行）。
// 本物との違い: 失敗の出来事に名前を書くための errorName（46〜52 行）は無い。
import type { NodeState } from '../node_state.ts';
import type { PreparedRetryConfig } from '../retry_config.ts';

const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_INITIAL_DELAY_SECONDS = 1.0;
const DEFAULT_MAX_DELAY_SECONDS = 60.0;
const DEFAULT_BACKOFF_FACTOR = 2.0;
const DEFAULT_JITTER = 1.0;

/** 投げられたものの名前。クラスの名前と、name に書いた名前の、両方 */
export function errorNames(error: unknown): string[] {
  if (error instanceof Error) {
    return [...new Set([error.constructor?.name, error.name].filter(Boolean))];
  }
  if (typeof error === 'object' && error !== null) {
    return [error.constructor?.name ?? 'Object'];
  }
  return [typeof error];
}

export interface ShouldRetryNodeParams {
  error: unknown;
  retryConfig: PreparedRetryConfig;
  /** 今の控え。attemptCount は、今失敗した回（1 から） */
  nodeState: NodeState;
}

/** もう 1 回、やってよいか */
export function shouldRetryNode({ error, retryConfig, nodeState }: ShouldRetryNodeParams): boolean {
  if (nodeState.attemptCount >= (retryConfig.maxAttempts ?? DEFAULT_MAX_ATTEMPTS)) {
    return false;
  }
  const { exceptions } = retryConfig;
  return exceptions === undefined || errorNames(error).some((name) => exceptions.includes(name));
}

export interface GetRetryDelaySecondsParams {
  retryConfig: PreparedRetryConfig;
  nodeState: NodeState;
  /** 0 以上 1 未満の乱数。テストで、決まった値にするため */
  randomFn?: () => number;
}

/** 次の挑戦まで、何秒待つか。失敗するたびに backoffFactor 倍になり、jitter の分だけ前後にずれる */
export function getRetryDelaySeconds({ retryConfig, nodeState, randomFn = Math.random }: GetRetryDelaySecondsParams): number {
  const initialDelay = retryConfig.initialDelay ?? DEFAULT_INITIAL_DELAY_SECONDS;
  const maxDelay = retryConfig.maxDelay ?? DEFAULT_MAX_DELAY_SECONDS;
  const backoffFactor = retryConfig.backoffFactor ?? DEFAULT_BACKOFF_FACTOR;
  const jitter = retryConfig.jitter ?? DEFAULT_JITTER;

  let delay = initialDelay * Math.pow(backoffFactor, Math.max(0, nodeState.attemptCount - 1));
  if (jitter > 0) {
    // いちばん長くずれても、上限を超えないように、先に短くしておく
    delay = Math.min(delay, maxDelay / (1 + jitter));
    const span = jitter * delay;
    delay = Math.max(0, delay - span + randomFn() * 2 * span);
  }
  return Math.min(delay, maxDelay);
}
