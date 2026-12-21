// 第 12 回: 1 回の実行の設定 RunConfig と、既定の値を入れる createRunConfig（第 7 回の llm_agent.ts から移した）。
// 本物では adk-js/core/src/agents/run_config.ts の interface RunConfig と createRunConfig（292〜333 行）。
// 本物の RunConfig には、声・pauseOnToolCalls なども入る。mini-adk は maxLlmCalls と streamingMode だけ。
//
// 第 17 回: 返事の届け方 StreamingMode（本物の 23〜37 行）と streamingMode（77 行）、BIDI を断る validateStreamingMode（335〜341 行）を足した。
// 本物の StreamingMode は TypeScript の enum。mini-adk は node で型を外してそのまま動かす（enum は外せない）ので、
// 同じ名前のオブジェクトと型にした。値（'none'・'sse'・'bidi'）と使い方（StreamingMode.SSE）は本物と同じ。

/** 返事の届け方 */
export const StreamingMode = {
  /** 1 回の返事を、できあがってから 1 つの出来事で届ける */
  NONE: 'none',
  /** 返事を細切れ（partial の出来事）で届け、最後に全部の文章の出来事を届ける */
  SSE: 'sse',
  /** 予約。声の会話（本物の Runner.runLive）用で、createRunConfig は断る */
  BIDI: 'bidi',
} as const;
export type StreamingMode = (typeof StreamingMode)[keyof typeof StreamingMode];

/** 1 回の実行の設定 */
export interface RunConfig {
  /** モデルを呼ぶ回数の上限。0 以下なら上限なし（本物の既定も 500） */
  maxLlmCalls?: number;
  /** 第 17 回: 返事の届け方。既定は NONE */
  streamingMode?: StreamingMode;
}

/** 渡さなかった項目に、既定の値を入れる。BIDI なら投げる */
export function createRunConfig(params: RunConfig = {}): RunConfig & { maxLlmCalls: number; streamingMode: StreamingMode } {
  validateStreamingMode(params.streamingMode);
  return {
    streamingMode: StreamingMode.NONE,
    ...params,
    maxLlmCalls: params.maxLlmCalls ?? 500,
  };
}

/** BIDI は、ここでは使えない（本物と同じ文で投げる） */
function validateStreamingMode(streamingMode?: StreamingMode): void {
  if (streamingMode === StreamingMode.BIDI) {
    throw new Error('StreamingMode.BIDI is not supported; use StreamingMode.SSE.');
  }
}
