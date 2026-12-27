// 第 29 回: 辺の列に書かれたものを、ノードに直す。
// 本物では adk-js/core/src/workflow/utils/workflow_graph_utils.ts の isPlainObject（68〜74 行）・isNodeLike（81〜87 行）・buildNode（97〜147 行）。
//
// 第 31 回: ノードでないものは、直す係の列（node_builders.ts の NODE_BUILDERS）を順に試す。名前などの上書き（cloneWithOverrides。216〜257 行）も足した。
//
// 第 32 回: 並べて動かす包み（parallelWorker・maxParallelWorkers。101〜124 行）を足した。中のノードを直す所は、本物と同じく buildInnerNode（128〜147 行）に分けた。
import { START, isBaseNode } from '../base_node.ts';
import type { BaseNode } from '../base_node.ts';
import type { BaseNodeConfig } from '../base_node.ts';
import type { NodeLike } from '../graph.ts';
import { NODE_BUILDERS, PARALLEL_WORKER_FACTORY } from '../node_builders.ts';
import { prepareRetryConfig } from '../retry_config.ts';

/** 第 31 回: ノードに直すときに、付けられる設定 */
export type BuildNodeOptions = Partial<BaseNodeConfig> & {
  /** 第 32 回: 列の 1 つずつに、並べて動かす包み（ParallelWorker）に入れるか */
  parallelWorker?: boolean;
  /** 第 32 回: 同時に動かす数。parallelWorker のときだけ */
  maxParallelWorkers?: number;
};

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

/** ノードに直す。parallelWorker なら、直したものを包む。名前や時間の決まりは、中のノードに付く */
export function buildNode(nodeLike: NodeLike, options: BuildNodeOptions = {}): BaseNode {
  const { parallelWorker, maxParallelWorkers, ...nodeOptions } = options;
  if (maxParallelWorkers !== undefined && !parallelWorker) {
    throw new Error('maxParallelWorkers can only be set when parallelWorker is true.');
  }
  const built = buildInnerNode(nodeLike, nodeOptions);
  if (parallelWorker) {
    if (nodeLike === 'START') {
      throw new Error('ParallelWorker cannot wrap a START node.');
    }
    return PARALLEL_WORKER_FACTORY(built, { maxParallelWorkers });
  }
  return built;
}

/** ノード（エージェントも）は、上書きが無ければ、そのまま返す（写さない。同じものかどうかで見分けるため） */
function buildInnerNode(nodeLike: NodeLike, options: Partial<BaseNodeConfig>): BaseNode {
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
function cloneWithOverrides(node: BaseNode, options: Partial<BaseNodeConfig>): BaseNode {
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
  // 第 34 回: 作るときに 1 回だけ直したものも、合わせて直す（本物の 249〜255 行）
  const prepared = options.retryConfig ? { preparedRetryConfig: prepareRetryConfig(options.retryConfig) } : {};
  return Object.assign(Object.create(Object.getPrototypeOf(node)), node, overrides, prepared) as BaseNode;
}
