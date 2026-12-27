// 第 31 回: 関数・エージェント・ノードを、ノードに直す入口 node()。名前や形の決まりを付けたいときに使う。
// 本物では adk-js/core/src/workflow/node.ts の node（31〜33 行）。
// 本物との違い: 継いで使う WorkflowNode（49〜68 行）は無い。
import type { BaseNode } from './base_node.ts';
import type { NodeLike } from './graph.ts';
import { buildNode } from './utils/workflow_graph_utils.ts';
import type { BuildNodeOptions } from './utils/workflow_graph_utils.ts';

export type NodeOptions = BuildNodeOptions;

export function node(nodeLike: NodeLike, options: NodeOptions = {}): BaseNode {
  return buildNode(nodeLike, options);
}
