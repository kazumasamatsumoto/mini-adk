// 第 31 回: ノードでないものを、ノードに直す係の列。
// 本物では adk-js/core/src/workflow/node_builders.ts の NODE_BUILDERS（50〜53 行）。
//
// エージェントを直す係は無い。エージェントは、もうノードだから（agents/base_agent.ts）。
// 第 32 回: 並べて動かす包みを作る PARALLEL_WORKER_FACTORY（59〜62 行）を足した。
// 本物との違い: 道具（BaseTool）を ToolNode に直す係（32〜35 行）は、まだ無い。
import type { NodeLike } from './graph.ts';
import type { BaseNode } from './base_node.ts';
import { FunctionNode } from './nodes/function_node.ts';
import type { FunctionNodeHandler } from './nodes/function_node.ts';
import { ParallelWorker } from './nodes/parallel_worker.ts';
import type { BuildNodeOptions } from './utils/workflow_graph_utils.ts';

/** 直せるかを見て（match）、直す（build） */
export interface NodeBuilder {
  match(value: unknown): boolean;
  build(value: NodeLike, options: BuildNodeOptions): BaseNode;
}

/** 関数を、FunctionNode に直す。名前は、関数の名前か、渡した name */
const FUNCTION_BUILDER: NodeBuilder = {
  match: (value) => typeof value === 'function',
  build: (value, options) => {
    const handler = value as FunctionNodeHandler;
    const name = options.name ?? handler.name;
    if (!name) {
      throw new Error('node(): the wrapped function has no name; pass {name} explicitly.');
    }
    return new FunctionNode(name, handler, options);
  },
};

/** 前から順に試し、はじめに合ったものを使う */
export const NODE_BUILDERS: readonly NodeBuilder[] = [FUNCTION_BUILDER];

/** 第 32 回: できたノードを、並べて動かす包みに入れる */
export const PARALLEL_WORKER_FACTORY = (inner: BaseNode, options: { maxParallelWorkers?: number }): BaseNode => new ParallelWorker(inner, options);
