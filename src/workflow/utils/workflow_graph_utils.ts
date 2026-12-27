// 第 29 回: 辺の列に書かれたものを、ノードに直す。
// 本物では adk-js/core/src/workflow/utils/workflow_graph_utils.ts の isPlainObject（68〜74 行）・isNodeLike（81〜87 行）・buildNode（97〜147 行）。
//
// 第 31 回: ノードでないものは、直す係の列（node_builders.ts の NODE_BUILDERS）を順に試す。名前などの上書き（cloneWithOverrides。216〜257 行）も足した。
//
// 本物との違い: 並べて動かす包み（parallelWorker）は無い。
import { START, isBaseNode } from '../base_node.ts';
import type { BaseNode } from '../base_node.ts';
import type { BaseNodeConfig } from '../base_node.ts';
import type { NodeLike } from '../graph.ts';
import { NODE_BUILDERS } from '../node_builders.ts';

/** 第 31 回: ノードに直すときに、付けられる設定 */
export type BuildNodeOptions = Partial<BaseNodeConfig>;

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
  return value === 'START' || isBaseNode(value) || NODE_BUILDERS.some((builder) => builder.match(value));
}

/** ノードに直す。ノード（エージェントも）は、上書きが無ければ、そのまま返す（写さない。同じものかどうかで見分けるため） */
export function buildNode(nodeLike: NodeLike, options: BuildNodeOptions = {}): BaseNode {
  if (nodeLike === 'START') {
    return START;
  }
  if (isBaseNode(nodeLike)) {
    return cloneWithOverrides(nodeLike, options);
  }
  for (const builder of NODE_BUILDERS) {
    if (builder.match(nodeLike)) {
      return builder.build(nodeLike, options);
    }
  }
  throw new Error(`buildNode: unsupported node-like value of type ${typeof nodeLike}.`);
}

/** 第 31 回: 設定を替えた写しを作る。もとのノードは、ほかのグラフも使っているかもしれないので、書き換えない。写しは浅い */
function cloneWithOverrides(node: BaseNode, options: BuildNodeOptions): BaseNode {
  const overrides = Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined));
  if (Object.keys(overrides).length === 0) {
    return node;
  }
  if (typeof overrides.name === 'string') {
    overrides.name = overrides.name.trim();
    if (!overrides.name) {
      throw new Error('Node name must be a non-empty string.');
    }
  }
  return Object.assign(Object.create(Object.getPrototypeOf(node)), node, overrides) as BaseNode;
}
