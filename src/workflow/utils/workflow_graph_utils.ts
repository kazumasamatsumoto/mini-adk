// 第 29 回: 辺の列に書かれたものを、ノードに直す。
// 本物では adk-js/core/src/workflow/utils/workflow_graph_utils.ts の isPlainObject（68〜74 行）・isNodeLike（81〜87 行）・buildNode（97〜147 行）。
//
// 本物との違い: 本物は、関数を FunctionNode に、道具を ToolNode に直す係（node_builders.ts の NODE_BUILDERS）を順に試す。
// 名前などの上書き（node(ノード, { name })）と、並べて動かす包み（parallelWorker）もある。mini-adk は、まだノードと 'START' だけ。
import { START, isBaseNode } from '../base_node.ts';
import type { BaseNode } from '../base_node.ts';
import type { NodeLike } from '../graph.ts';

/** { } で書いた、ただのオブジェクトか（札 → 行き先の表を、ノードと見分ける） */
export function isPlainObject(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** ノードに直せるものか */
export function isNodeLike(value: unknown): value is NodeLike {
  return value === 'START' || isBaseNode(value);
}

/** ノードに直す。ノードは、そのまま返す（写さない。同じものかどうかで見分けるため） */
export function buildNode(nodeLike: NodeLike): BaseNode {
  if (nodeLike === 'START') {
    return START;
  }
  if (isBaseNode(nodeLike)) {
    return nodeLike;
  }
  throw new Error(`buildNode: unsupported node-like value of type ${typeof nodeLike}.`);
}
