// 第 24 回: やり直しのプラグインの部品。結果に付ける印・どこまでを 1 続きと数えるか・失敗を数える係。
// 本物では adk-js/core/src/plugins/_reflect_retry_utils.ts（304 行）。
//
// 本物との違い:
// - 止まった実行（人の返事を待っている所）かを調べる isPausedInvocation（35〜147 行）は、止める仕組みがまだ無いので作っていない。
// - 本物の TrackingScope は TypeScript の enum。mini-adk は node で型を外してそのまま動かすので、同じ名前のオブジェクトと型にした
//   （値と使い方は同じ。第 17 回の StreamingMode と同じやり方）。

/** このプラグインが作った結果に付ける印（response_type の値） */
export const REFLECT_AND_RETRY_RESPONSE_TYPE = 'ERROR_HANDLED_BY_REFLECT_AND_RETRY_PLUGIN';
export const GLOBAL_SCOPE_KEY = '__global_reflect_and_retry_scope__';

/** どこまでを 1 続きと数えるか */
export const TrackingScope = {
  /** 1 回の実行の中だけ */
  INVOCATION: 'invocation',
  /** 実行をまたいで、ずっと */
  GLOBAL: 'global',
} as const;
export type TrackingScope = (typeof TrackingScope)[keyof typeof TrackingScope];

/** 名前（道具やモデル）から、続けて失敗した回数を引く表 */
export type PerItemFailuresCounter = Map<string, number>;

/** 失敗の中身と助言を入れた、道具の結果。モデルが読むので、項目の名前は snake_case（本物と同じ） */
export interface ToolFailureResponse {
  response_type: string;
  error_type: string;
  error_details: string;
  retry_count: number;
  reflection_guidance: string;
  [key: string]: unknown;
}

/** 数を分ける鍵。INVOCATION なら実行の id、GLOBAL なら決まった 1 つ */
export function resolveScopeKey(scope: TrackingScope, invocationId?: string): string {
  if (scope === TrackingScope.INVOCATION) {
    if (!invocationId) {
      throw new Error('invocationId must be provided for INVOCATION scope');
    }
    return invocationId;
  } else if (scope === TrackingScope.GLOBAL) {
    return GLOBAL_SCOPE_KEY;
  }
  throw new Error(`Unknown scope: ${scope}`);
}

/** 0 以上の整数でなければ投げる */
export function validateMaxRetries(maxRetries: number): number {
  if (!Number.isInteger(maxRetries) || maxRetries < 0) {
    throw new RangeError('maxRetries must be a non-negative integer.');
  }
  return maxRetries;
}

/** 失敗を数える係。鍵 → 名前 → 回数 の 2 段の表を持ち、読み書きは 1 つずつ順に行う */
export class ScopedFailureTracker {
  private readonly scopedFailureCounters = new Map<string, PerItemFailuresCounter>();
  private lockPromise: Promise<void> = Promise.resolve();

  /** 順番を待ち、終わったら呼ぶ関数（release）を返す */
  private async acquireLock(): Promise<() => void> {
    let release: () => void = () => {};
    const nextLock = new Promise<void>((resolve) => {
      release = resolve;
    });
    const currentLock = this.lockPromise;
    this.lockPromise = this.lockPromise.then(() => nextLock);
    await currentLock;
    return release;
  }

  /** 1 つ足して、足した後の数を返す */
  async increment(scopeKey: string, itemName: string): Promise<number> {
    const release = await this.acquireLock();
    try {
      let counter = this.scopedFailureCounters.get(scopeKey);
      if (!counter) {
        counter = new Map<string, number>();
        this.scopedFailureCounters.set(scopeKey, counter);
      }
      const current = (counter.get(itemName) ?? 0) + 1;
      counter.set(itemName, current);
      return current;
    } finally {
      release();
    }
  }

  /** その名前の数を消す */
  async reset(scopeKey: string, itemName: string): Promise<void> {
    const release = await this.acquireLock();
    try {
      const counter = this.scopedFailureCounters.get(scopeKey);
      if (counter) {
        counter.delete(itemName);
        if (counter.size === 0) {
          this.scopedFailureCounters.delete(scopeKey);
        }
      }
    } finally {
      release();
    }
  }

  /** 今の数 */
  async getCount(scopeKey: string, itemName: string): Promise<number> {
    const release = await this.acquireLock();
    try {
      return this.scopedFailureCounters.get(scopeKey)?.get(itemName) ?? 0;
    } finally {
      release();
    }
  }

  /** その鍵の数を、全部消す */
  async clearScope(scopeKey: string): Promise<void> {
    const release = await this.acquireLock();
    try {
      this.scopedFailureCounters.delete(scopeKey);
    } finally {
      release();
    }
  }
}
