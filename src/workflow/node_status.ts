// 第 30 回: ノードの状態の名前。
// 本物では adk-js/core/src/workflow/node_status.ts の enum NodeStatus（14〜29 行）。番号も同じ。
// 本物との違い: 本物は enum。mini-adk は、Node.js が型を外すだけで動かすので（enum は外せない）、同じ名前のオブジェクトと型にした。
export const NodeStatus = {
  /** まだ、動かす用意が無い */
  INACTIVE: 0,
  /** 動かせる（v2.6.0 の本物の TypeScript では、書く所も読む所も無い） */
  PENDING: 1,
  /** 動いている */
  RUNNING: 2,
  /** うまく終わった */
  COMPLETED: 3,
  /** 待っている（人の返事など） */
  WAITING: 4,
  /** 失敗した */
  FAILED: 5,
  /** 取り消された（PENDING と同じく、書く所も読む所も無い） */
  CANCELLED: 6,
} as const;
export type NodeStatus = (typeof NodeStatus)[keyof typeof NodeStatus];
