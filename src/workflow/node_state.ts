// 第 30 回: ノード 1 つの、状態の控え。
// 本物では adk-js/core/src/workflow/node_state.ts の NodeState（16〜47 行）と createNodeState（53〜62 行）。
//
// 書くのは、ノードを動かす係（node_runner.ts）ではなく、それを呼ぶ側。本物では workflow.ts。
// ノードの出力は、ここには入れない。出来事と、箱（NodeContext）が運ぶ。
// 本物との違い: 続きから動かすための resumeInputs・親の番号 parentRunId・形を見分ける isNodeState は、まだ無い。
import { NodeStatus } from './node_status.ts';

export interface NodeState {
  /** 今の状態 */
  status: NodeStatus;
  /** ノードに渡した入力 */
  input?: unknown;
  /** 何回目の挑戦か（1 から） */
  attemptCount: number;
  /** 待っている頼みの id */
  interrupts: string[];
  /** このノードを、何回動かしたか */
  runCounter: number;
  /** 今回の番号 */
  runId?: string;
}

/** 控えを作る。何も渡さなければ、INACTIVE から始まる */
export function createNodeState(partial?: Partial<NodeState>): NodeState {
  return {
    status: NodeStatus.INACTIVE,
    attemptCount: 1,
    interrupts: [],
    runCounter: 0,
    ...partial,
  };
}
