// 第 34 回: 失敗したノードを、何回・どれだけ待って・どの失敗のときに、やり直すか。
// 本物では adk-js/core/src/workflow/retry_config.ts の RetryConfig（20〜57 行）・normalizeRetryExceptions（66〜85 行）・prepareRetryConfig（113〜122 行）。
//
// ここにあるのは、設定の形だけ。やり直すかを決めるのは utils/retry_utils.ts、実際にやり直すのは node_runner.ts。

/** exceptions に書ける、エラーのクラス */
export type ErrorClass = new (...args: never[]) => Error;

/** 待つ時間は、どれも秒。省いた項目は、utils/retry_utils.ts の既定になる */
export interface RetryConfig {
  /** 全部で何回まで動かすか。はじめの 1 回も数える。0 か 1 なら、やり直さない。省けば 5 */
  maxAttempts?: number;
  /** はじめのやり直しまでに待つ時間。省けば 1 秒 */
  initialDelay?: number;
  /** 待つ時間の上限。省けば 60 秒 */
  maxDelay?: number;
  /** 失敗するたびに、待つ時間を何倍にするか。省けば 2 */
  backoffFactor?: number;
  /** 待つ時間を、どれだけばらつかせるか。省けば 1、ばらつかせないなら 0 */
  jitter?: number;
  /** やり直すエラー。名前でも、クラスでもよい。省けば、どのエラーでも */
  exceptions?: Array<string | ErrorClass> | null;
}

/** エラーのクラスを、名前の文字に直したもの。ノードを作るときに、1 回だけ直す */
export interface PreparedRetryConfig extends Omit<RetryConfig, 'exceptions'> {
  /** undefined なら、どのエラーでもやり直す */
  readonly exceptions?: readonly string[];
}

export function normalizeRetryExceptions(exceptions?: Array<string | ErrorClass> | null): string[] | undefined {
  return exceptions?.map((item) => {
    if (typeof item === 'string') {
      return item;
    }
    if (typeof item === 'function' && item.name) {
      return item.name;
    }
    throw new Error(`exceptions must contain error class names (string) or error classes, got: ${String(item)}`);
  });
}

/** 書き間違いは、ここで投げる。ノードが失敗してから気づくと、もとの失敗が隠れてしまうため */
export function prepareRetryConfig(config: RetryConfig): PreparedRetryConfig {
  return { ...config, exceptions: normalizeRetryExceptions(config.exceptions) };
}
