// 第 29 回: グラフのつなぎ方を、動かす前に確かめる。おかしければ投げる。
// 本物では adk-js/core/src/workflow/utils/graph_validation.ts の validateGraph（237〜247 行）。確かめることも、順番も、同じ 8 つ。
import { START } from '../base_node.ts';
import type { BaseNode } from '../base_node.ts';
import { DEFAULT_ROUTE } from '../graph.ts';
import type { Edge } from '../graph.ts';

const fail = (message: string): never => {
  throw new Error(`Graph validation failed. ${message}`);
};

/** 1. 名前が重なっていないか。次のノードは名前で引くので、重なると行き先が決まらない */
function validateDuplicateNodeNames(nodes: BaseNode[]): Set<string> {
  const names = nodes.map((node) => node.name);
  const duplicates = [...new Set(names.filter((name, i) => names.indexOf(name) !== i))].sort();
  if (duplicates.length > 0) {
    fail(
      `Duplicate node names found: ${JSON.stringify(duplicates)}. ` +
        'Pass the exact same object instance to reuse a node, or give distinct nodes unique names.',
    );
  }
  return new Set(names);
}

/** 2. 入口（START）があるか */
function validateStartNode(nodeNames: Set<string>): void {
  if (!nodeNames.has(START.name)) {
    fail(`START node (name: '${START.name}') not found in graph nodes.`);
  }
}

/** 3. 入口から出る辺に、札が付いていないか。START は動かないので、札を出せない */
function validateStartEdges(edges: Edge[]): void {
  for (const edge of edges) {
    if (edge.fromNode.name === START.name && edge.route !== null) {
      fail(`Edges from START must not have routes (edge to ${edge.toNode.name} has route ${String(edge.route)}).`);
    }
  }
}

/** 4. どのノードにも、入口から着けるか。入口に戻る辺が無いか */
function validateConnectivity(edges: Edge[], nodeNames: Set<string>): void {
  const reachable = new Set<string>();
  const stack = [START.name];
  while (stack.length > 0) {
    const name = stack.pop()!;
    if (reachable.has(name)) {
      continue;
    }
    reachable.add(name);
    stack.push(...edges.filter((edge) => edge.fromNode.name === name).map((edge) => edge.toNode.name));
  }

  const unreachable = [...nodeNames].filter((name) => !reachable.has(name)).sort();
  if (unreachable.length > 0) {
    fail(`The following nodes are unreachable from START: ${JSON.stringify(unreachable)}`);
  }
  if (edges.some((edge) => edge.toNode.name === START.name)) {
    fail('START node must not have incoming edges.');
  }
}

/** 5. 同じ辺が 2 つ無いか（同じ札で、同じ行き先を 2 回動かしてしまう） */
function validateDuplicateEdges(edges: Edge[]): void {
  const seen = new Set<string>();
  for (const edge of edges) {
    const routes = edge.route === null ? [null] : [edge.route].flat().map(String);
    for (const route of routes) {
      const key = JSON.stringify([edge.fromNode.name, edge.toNode.name, route]);
      if (seen.has(key)) {
        fail(
          `Duplicate edge found: from=${edge.fromNode.name}, to=${edge.toNode.name}` +
            `${route === null ? '' : `, route=${JSON.stringify(route)}`}, so the target would be triggered twice.`,
        );
      }
      seen.add(key);
    }
  }
}

/** 6. 「どれにも合わなかったとき」の行き先が、1 つのノードに 2 つ無いか */
function validateDefaultRoutes(edges: Edge[]): void {
  const defaultRouteEdges = new Map<string, string>();
  for (const edge of edges) {
    const from = edge.fromNode.name;
    if (Array.isArray(edge.route) && edge.route.includes(DEFAULT_ROUTE)) {
      fail(
        `DEFAULT_ROUTE cannot be combined with other routes in a list (edge from=${from}, to=${edge.toNode.name}). ` +
          'Use a separate edge for DEFAULT_ROUTE.',
      );
    }
    if (edge.route === DEFAULT_ROUTE) {
      if (defaultRouteEdges.has(from)) {
        fail(`Multiple DEFAULT_ROUTE edges found from node ${from} to ${defaultRouteEdges.get(from)} and ${edge.toNode.name}`);
      }
      defaultRouteEdges.set(from, edge.toNode.name);
    }
  }
}

/** 7. 札の無い辺だけで、ぐるぐる回っていないか。出口が無く、終わらなくなる */
function detectUnconditionalCycles(edges: Edge[], nodeNames: Set<string>): void {
  const done = new Set<string>();

  const dfs = (name: string, path: string[]): void => {
    if (path.includes(name)) {
      const cycle = [...path.slice(path.indexOf(name)), name];
      fail(
        `Unconditional cycle detected: ${cycle.join(' -> ')}. ` +
          'An unconditional cycle has no exit and would loop forever; break it with at least one conditional (routed) edge.',
      );
    }
    if (done.has(name)) {
      return;
    }
    for (const edge of edges) {
      if (edge.fromNode.name === name && edge.route === null) {
        dfs(edge.toNode.name, [...path, name]);
      }
    }
    done.add(name);
  };

  for (const name of nodeNames) {
    dfs(name, []);
  }
}

/** 8. ノードごとの決まり。出ていく辺を渡して、ノード自身に確かめさせる */
function validateNodeOutgoingEdges(nodes: BaseNode[], edges: Edge[]): void {
  for (const node of nodes) {
    node.validateOutgoingEdges(edges.filter((edge) => edge.fromNode.name === node.name));
  }
}

/** 出ていく辺の無いノードが、流れの終わり */
function computeTerminalNodes(nodes: BaseNode[], edges: Edge[]): Set<string> {
  const fromNames = new Set(edges.map((edge) => edge.fromNode.name));
  return new Set(nodes.map((node) => node.name).filter((name) => name !== START.name && !fromNames.has(name)));
}

/** 確かめて、終わりのノードの名前を返す */
export function validateGraph(nodes: BaseNode[], edges: Edge[]): Set<string> {
  const nodeNames = validateDuplicateNodeNames(nodes);
  validateStartNode(nodeNames);
  validateStartEdges(edges);
  validateConnectivity(edges, nodeNames);
  validateDuplicateEdges(edges);
  validateDefaultRoutes(edges);
  detectUnconditionalCycles(edges, nodeNames);
  validateNodeOutgoingEdges(nodes, edges);
  return computeTerminalNodes(nodes, edges);
}
