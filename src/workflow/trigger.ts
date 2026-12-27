// 第 32 回: 「次はこのノードを、この入力で動かす」という、整理券 1 枚（ノードの出す「札」（route）とは別のもの）。
// 本物では adk-js/core/src/workflow/trigger.ts の interface Trigger（14〜26 行）。
// 作るのも、取り出すのも、Workflow（workflow.ts の pushTrigger と popTrigger）。
// 本物との違い: 会話の範囲（isolationScope）は無い。
export interface Trigger {
  /** ノードに渡す入力 */
  input?: unknown;
  /** 自分だけの枝で動かすか。いくつもへ分かれるときに true */
  useSubBranch?: boolean;
  /** 前のノードから受け継ぐ枝 */
  branch?: string;
}
