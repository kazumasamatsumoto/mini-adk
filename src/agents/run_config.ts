// 第 12 回: 1 回の実行の設定 RunConfig と、既定の値を入れる createRunConfig（第 7 回の llm_agent.ts から移した）。
// 本物では adk-js/core/src/agents/run_config.ts の interface RunConfig と createRunConfig（292〜333 行）。
// 本物の RunConfig には、声・ストリーミング・pauseOnToolCalls なども入る。mini-adk は maxLlmCalls だけ。

/** 1 回の実行の設定 */
export interface RunConfig {
  /** モデルを呼ぶ回数の上限。0 以下なら上限なし（本物の既定も 500） */
  maxLlmCalls?: number;
}

/** 渡さなかった項目に、既定の値を入れる */
export function createRunConfig(params: RunConfig = {}): RunConfig & { maxLlmCalls: number } {
  return { ...params, maxLlmCalls: params.maxLlmCalls ?? 500 };
}
