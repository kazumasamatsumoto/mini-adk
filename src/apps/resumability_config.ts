// 第 27 回: 「答えを待つ間は止まる」ための設定。
// 本物では adk-js/core/src/apps/resumability_config.ts の interface ResumabilityConfig（15〜21 行）と createResumabilityConfig（29〜36 行）。
// 本物の説明では、できることは 2 つ: 1. 長く走る道具の呼び出しで、実行を止める　2. 止まった実行を、最後の出来事から続ける。
// 本物との違い: mini-adk は、まだ 1 だけ。2（続きから動かす）は作っていない。
export interface ResumabilityConfig {
  /** true なら、答えの出ていない長く走る道具の呼び出しで、エージェントが止まる */
  isResumable: boolean;
}

/** 設定を作る。何も渡さなければ isResumable は false */
export function createResumabilityConfig(params: Partial<ResumabilityConfig> = {}): ResumabilityConfig {
  return {
    isResumable: false,
    ...params,
  };
}
