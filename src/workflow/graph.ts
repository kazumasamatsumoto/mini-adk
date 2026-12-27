// 第 29 回: ワークフローのグラフ。ノード（仕事）と、辺（次はどこか）の表。
// 本物では adk-js/core/src/workflow/graph.ts の Edge（83〜97 行）・Graph（120〜253 行）・createGraphFromEdgeItems（264〜268 行）。
//
// 使う人が書くのは、辺の列（EdgeItem[]）。例:
//   [
//     ['START', intake, check],                       … 左から順に、必ず次へ
//     [check, { under: order, [DEFAULT_ROUTE]: approve }], … check が出した札（route）で、行き先を分ける
//   ]
// それを Edge の列に直し（utils/graph_parser.ts）、ノードを集め、つなぎ方を確かめる（utils/graph_validation.ts）。
// 動かすときは、ノードが 1 つ終わるたびに、getNextPendingNodes で「次はどこか」を引く。引く側は、第 32 回の Workflow（本物の workflow.ts 600 行）。
//
// 第 31 回: 辺の列に、関数とエージェントも、そのまま書けるようにした。
// 本物との違い: 本物は、道具（BaseTool）も書ける。
import type { BaseNode } from './base_node.ts';
import { logger } from '../utils/logger.ts';
import { parseEdgeItems } from './utils/graph_parser.ts';
import { validateGraph } from './utils/graph_validation.ts';

/** 辺に付ける目印（本物の 22 行） */
const EDGE_SIGNATURE_SYMBOL = Symbol.for('google.adk.workflow.edge');

/** 札。ノードが「どちらへ行くか」を言うときの値 */
export type RouteValue = boolean | number | string;

/** どの札にも合わなかったときに使う行き先の、札の名前 */
export const DEFAULT_ROUTE = '__DEFAULT__';

/** ノードに直せるもの。エージェントは BaseNode を継いでいるので、BaseNode に入る。関数は第 31 回から */
export type NodeLike = BaseNode | ((...args: never[]) => unknown) | 'START';

/** 第 31 回: ctx.runNode に渡せるもの。入口の目印（'START'）だけは、動かせない */
export type RunnableNode = Exclude<NodeLike, 'START'>;

/** 札 → 行き先の表。行き先を配列にすると、その全部へ進む */
export type RoutingMap = Record<string | number, NodeLike | readonly NodeLike[]>;

/** 鎖の 1 つ分 */
export type ChainElement = NodeLike | readonly NodeLike[] | RoutingMap;

/** 使う人が書く 1 行。辺そのものか、鎖（['START', a, b]） */
export type EdgeItem = Edge | ChainElement[];

/** 辺。どのノードから、どのノードへ。route が null なら、いつも通る */
export class Edge {
  readonly [EDGE_SIGNATURE_SYMBOL] = true;
  readonly fromNode: BaseNode;
  readonly toNode: BaseNode;
  readonly route: RouteValue | RouteValue[] | null;

  constructor(fromNode: BaseNode, toNode: BaseNode, route: RouteValue | RouteValue[] | null = null) {
    this.fromNode = fromNode;
    this.toNode = toNode;
    this.route = route;
  }
}

/** 辺か */
export function isEdge(value: unknown): value is Edge {
  return (
    typeof value === 'object' &&
    value !== null &&
    EDGE_SIGNATURE_SYMBOL in value &&
    value[EDGE_SIGNATURE_SYMBOL] === true
  );
}

/** ノードと辺の表。ノードは、辺に出てきた順に集める（同じものは 1 回だけ） */
export class Graph {
  readonly nodes: BaseNode[];
  readonly edges: Edge[];
  private _terminalNodeNames: ReadonlySet<string> = new Set();

  constructor(edges: Edge[]) {
    this.edges = edges;
    const seen = new Set<BaseNode>();
    for (const edge of edges) {
      seen.add(edge.fromNode);
      seen.add(edge.toNode);
    }
    this.nodes = [...seen];
  }

  /** 出ていく辺の無いノード（終わりのノード）の名前。validate が入れる */
  get terminalNodeNames(): ReadonlySet<string> {
    return this._terminalNodeNames;
  }

  /** 終わったノードの名前と、そのノードが出した札から、次に動かすノードの名前を引く */
  getNextPendingNodes(
    nodeName: string,
    routesToMatch: RouteValue | RouteValue[] | null | undefined,
  ): string[] {
    const nextPending: string[] = [];
    let matchedSpecificRoute = false;
    let defaultRouteNode: string | undefined;
    const availableRoutes: string[] = [];
    const emitted = toRouteList(routesToMatch).map(String);

    for (const edge of this.edges) {
      if (edge.fromNode.name !== nodeName) {
        continue;
      }
      if (edge.route === null) {
        // 札の無い辺は、いつも通る
        nextPending.push(edge.toNode.name);
        continue;
      }
      if (edge.route === DEFAULT_ROUTE) {
        defaultRouteNode = edge.toNode.name;
        continue;
      }

      // 札は文字にして比べる（オブジェクトのキーは、いつも文字になるため）
      const edgeRoutes = toRouteList(edge.route).map(String);
      availableRoutes.push(...edgeRoutes);
      if (emitted.some((route) => edgeRoutes.includes(route))) {
        nextPending.push(edge.toNode.name);
        matchedSpecificRoute = true;
      }
    }

    if (!matchedSpecificRoute && defaultRouteNode) {
      nextPending.push(defaultRouteNode);
    }
    if (nextPending.length === 0) {
      logUnmatchedRoute(nodeName, emitted, availableRoutes);
    }
    return nextPending;
  }

  /** つなぎ方を確かめ、終わりのノードを控える */
  validate(): void {
    this._terminalNodeNames = validateGraph(this.nodes, this.edges);
  }
}

function toRouteList(route: RouteValue | RouteValue[] | null | undefined): RouteValue[] {
  if (route === null || route === undefined) {
    return [];
  }
  return Array.isArray(route) ? route : [route];
}

/** 札を出したのに、合う辺が無かった。流れはそこで止まる。書き間違いに気付けるよう、記録だけ残す（本物の 206〜244 行） */
function logUnmatchedRoute(nodeName: string, emitted: string[], availableRoutes: string[]): void {
  if (emitted.length === 0 || availableRoutes.length === 0) {
    return;
  }
  // true の辺だけを書き、false なら止まる、という書き方は、わざとなので記録しない
  if (availableRoutes.includes('true') && emitted.every((route) => route === 'false')) {
    return;
  }
  const quote = (routes: string[]) => [...new Set(routes)].map((route) => JSON.stringify(route)).join(', ');
  logger.debug(
    `Node '${nodeName}' emitted route ${quote(emitted)}, which matches no outgoing edge, so this branch stops here. ` +
      `Edges from this node are keyed to: ${quote(availableRoutes)}.`,
  );
}

/** 使う人が書いた辺の列から、グラフを作って、確かめて、返す。おかしければ、ここで投げる */
export function createGraphFromEdgeItems(edgeItems: EdgeItem[]): Graph {
  const graph = new Graph(parseEdgeItems(edgeItems));
  graph.validate();
  return graph;
}
