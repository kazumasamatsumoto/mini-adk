// 第 29 回: 使う人が書いた辺の列（鎖と、札 → 行き先の表）を、辺（Edge）の列にほどく。
// 本物では adk-js/core/src/workflow/utils/graph_parser.ts の parseEdgeItems（215〜230 行）→ processChain（198〜212 行）
//   → processRoutingMapEdge（153〜177 行）・processUnconditionalEdge（179〜196 行）。
//
// 第 31 回: 関数も書けるようになったので、同じ関数を 2 回書いても 1 つのノードになるよう、直した結果を覚えておく
// （nodeMap。本物の getOrBuildNode 110〜129 行）。
import type { BaseNode } from '../base_node.ts';
import { Edge, isEdge } from '../graph.ts';
import type { ChainElement, EdgeItem, NodeLike, RouteValue, RoutingMap } from '../graph.ts';
import { buildNode, isNodeLike, isPlainObject } from './workflow_graph_utils.ts';

/** 第 31 回: もとのもの → 直したノード */
type NodeMap = Map<unknown, BaseNode>;

/** 第 31 回: もう直してあれば、それを返す。無ければ、直して覚える */
function getOrBuildNode(nodeLike: NodeLike, nodeMap: NodeMap): BaseNode {
  const built = nodeMap.get(nodeLike) ?? buildNode(nodeLike);
  nodeMap.set(nodeLike, built);
  return built;
}

/** オブジェクトのキーは、いつも文字になる。数や true・false に見えるものは、元の型に戻す */
function normalizeRouteKey(routeKey: string): RouteValue {
  if (/^-?\d+$/.test(routeKey)) {
    return Number(routeKey);
  }
  if (routeKey === 'true' || routeKey === 'false') {
    return routeKey === 'true';
  }
  return routeKey;
}

/** 鎖の 1 つ分を、ノードの列にする。[a, b] は 2 つ、表は、その行き先の全部 */
function flattenElement(element: ChainElement): NodeLike[] {
  if (isPlainObject(element)) {
    return Object.values(element as RoutingMap).flat() as NodeLike[];
  }
  return [element].flat() as NodeLike[];
}

/** 次が、札 → 行き先の表のとき。札ごとに、札の付いた辺を作る */
function processRoutingMapEdge(fromEl: ChainElement, toEl: RoutingMap, nodeMap: NodeMap, out: Edge[]): void {
  if (isPlainObject(fromEl)) {
    throw new Error(
      'Consecutive routing maps are not allowed in a chain. Split them into separate edge items.',
    );
  }
  const routeKeys = Object.keys(toEl);
  if (routeKeys.length === 0) {
    throw new Error('Routing map must not be empty. Provide at least one route -> node mapping.');
  }
  for (const routeKey of routeKeys) {
    const targets = [toEl[routeKey]!].flat();
    if (!targets.every(isNodeLike)) {
      throw new Error(`Invalid routing map value for route ${routeKey}.`);
    }
    for (const fromNode of flattenElement(fromEl)) {
      for (const toNode of targets) {
        out.push(new Edge(getOrBuildNode(fromNode, nodeMap), getOrBuildNode(toNode, nodeMap), normalizeRouteKey(routeKey)));
      }
    }
  }
}

/** 次が、ノードのとき。いつも通る辺（札は null）を作る */
function processUnconditionalEdge(fromEl: ChainElement, toEl: ChainElement, nodeMap: NodeMap, out: Edge[]): void {
  for (const fromNode of flattenElement(fromEl)) {
    for (const toNode of flattenElement(toEl)) {
      out.push(new Edge(getOrBuildNode(fromNode, nodeMap), getOrBuildNode(toNode, nodeMap), null));
    }
  }
}

/** 鎖を、隣どうしの 2 つずつに分ける */
function processChain(chain: ChainElement[], nodeMap: NodeMap, out: Edge[]): void {
  for (let i = 0; i < chain.length - 1; i++) {
    const fromEl = chain[i]!;
    const toEl = chain[i + 1]!;
    if (isPlainObject(toEl)) {
      processRoutingMapEdge(fromEl, toEl as RoutingMap, nodeMap, out);
    } else {
      processUnconditionalEdge(fromEl, toEl, nodeMap, out);
    }
  }
}

/** 入口。1 行ずつほどいて、辺の列を返す */
export function parseEdgeItems(edgeItems: EdgeItem[]): Edge[] {
  const nodeMap: NodeMap = new Map();
  const out: Edge[] = [];
  for (const item of edgeItems) {
    if (isEdge(item)) {
      out.push(new Edge(getOrBuildNode(item.fromNode, nodeMap), getOrBuildNode(item.toNode, nodeMap), item.route));
    } else if (Array.isArray(item)) {
      processChain(item, nodeMap, out);
    } else {
      throw new Error(`Invalid edge item type: ${typeof item}`);
    }
  }
  return out;
}
