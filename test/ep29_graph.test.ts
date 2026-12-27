import { afterEach, describe, expect, test, vi } from 'vitest';
import { BaseNode, DEFAULT_ROUTE, Edge, Graph, START, createGraphFromEdgeItems, logger } from '../src/index.ts';
import type { EdgeItem } from '../src/index.ts';
import { isBaseNode } from '../src/workflow/base_node.ts';
import { isEdge } from '../src/workflow/graph.ts';
import { parseEdgeItems } from '../src/workflow/utils/graph_parser.ts';
import { buildNode, isNodeLike, isPlainObject } from '../src/workflow/utils/workflow_graph_utils.ts';

// 第 29 回「ワークフローとは何か」。ノード（BaseNode）と、辺（Edge）と、その表（Graph）。
// 本物は adk-js/core/src/workflow/base_node.ts・graph.ts・utils/graph_parser.ts・utils/graph_validation.ts・utils/workflow_graph_utils.ts。
// 確かめる中身は、本物のテスト core/test/workflow/graph_test.ts・graph_parser_test.ts・graph_validation_test.ts・base_node_test.ts・
// workflow_graph_utils_test.ts の同じ場合に合わせた。ノードの中身（runImpl）は動かさない（動かす係は第 30 回）。

/** 名前だけのノード。中身が呼ばれたら、投げる */
class TestNode extends BaseNode {
  constructor(name: string) {
    super({ name });
  }
  // eslint-disable-next-line require-yield
  protected async *runImpl(): AsyncGenerator<never, void, void> {
    throw new Error('このテストでは、ノードを動かさない');
  }
}
const n = (name: string) => new TestNode(name);

/** 辺を 'a->b:札' の文字にする */
const edgeStrings = (edges: Edge[]) =>
  edges.map((e) => `${e.fromNode.name}->${e.toNode.name}${e.route === null ? '' : `:${JSON.stringify(e.route)}`}`);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('BaseNode', () => {
  test('名前の前後の空白を取り、説明は省けば空の文字列', () => {
    const node = n('  check ');
    expect(node.name).toBe('check');
    expect(node.description).toBe('');
  });

  test.each(['', '   ', undefined])('名前が %j なら投げる', (name) => {
    expect(() => n(name as string)).toThrow('Node name must be a non-empty string.');
  });

  test('isBaseNode は、ノードと START を見分ける', () => {
    expect(isBaseNode(n('a'))).toBe(true);
    expect(isBaseNode(START)).toBe(true);
    for (const other of [{}, null, 'START', { name: 'a' }]) {
      expect(isBaseNode(other)).toBe(false);
    }
  });

  test('START の名前は __START__。中身を動かすと投げる', async () => {
    expect(START.name).toBe('__START__');
    const run = (START as unknown as { runImpl(): AsyncGenerator }).runImpl();
    await expect(run.next()).rejects.toThrow('START node is never executed.');
  });
});

describe('辺の列に書けるもの', () => {
  test('isPlainObject は、{ } だけを表と見る', () => {
    expect(isPlainObject({ a: 1 })).toBe(true);
    expect(isPlainObject(Object.create(null))).toBe(true);
    for (const other of [[], null, 'a', 1, n('a')]) {
      expect(isPlainObject(other)).toBe(false);
    }
  });

  test('buildNode は、START を入口のノードに直し、ノードは同じものを返す', () => {
    const a = n('a');
    expect(buildNode('START')).toBe(START);
    expect(buildNode(a)).toBe(a);
    expect(isNodeLike('START')).toBe(true);
    expect(isNodeLike(a)).toBe(true);
  });

  // 第 31 回: 関数は、ノードに直せるようになった（ep31 のテスト）。直せないものの例を、数に替えた
  test('直せないもの（数）は投げる', () => {
    expect(isNodeLike(1)).toBe(false);
    expect(() => buildNode(1 as never)).toThrow('unsupported node-like value of type number');
  });
});

describe('parseEdgeItems', () => {
  test('鎖は、隣どうしの辺になる', () => {
    expect(edgeStrings(parseEdgeItems([['START', n('a'), n('b'), n('c')]]))).toEqual(['__START__->a', 'a->b', 'b->c']);
  });

  test('配列は、分かれる辺と、集まる辺になる', () => {
    expect(edgeStrings(parseEdgeItems([['START', [n('a'), n('b')], n('c')]]))).toEqual([
      '__START__->a',
      '__START__->b',
      'a->c',
      'b->c',
    ]);
  });

  test('札 → 行き先の表は、札の付いた辺になる', () => {
    expect(edgeStrings(parseEdgeItems([[n('a'), { question: n('b'), statement: n('c') }]]))).toEqual([
      'a->b:"question"',
      'a->c:"statement"',
    ]);
  });

  test('数と true・false の札は、元の型に戻す', () => {
    expect(edgeStrings(parseEdgeItems([[n('a'), { 1: n('b'), true: n('c'), '1a': n('d') }]]))).toEqual([
      'a->b:1',
      'a->c:true',
      'a->d:"1a"',
    ]);
  });

  test('1 つの札に、行き先を 2 つ書ける', () => {
    expect(edgeStrings(parseEdgeItems([[n('a'), { retry: [n('b'), n('c')] }]]))).toEqual(['a->b:"retry"', 'a->c:"retry"']);
  });

  test('DEFAULT_ROUTE も、札の 1 つとして辺になる', () => {
    expect(edgeStrings(parseEdgeItems([[n('a'), { ok: n('b'), [DEFAULT_ROUTE]: n('c') }]]))).toEqual([
      'a->b:"ok"',
      'a->c:"__DEFAULT__"',
    ]);
  });

  test('表の後ろにノードを続けると、行き先の全部から、そのノードへ', () => {
    expect(edgeStrings(parseEdgeItems([[n('a'), { x: n('b'), y: n('c') }, n('d')]]))).toEqual([
      'a->b:"x"',
      'a->c:"y"',
      'b->d',
      'c->d',
    ]);
  });

  test('辺そのものも書ける', () => {
    expect(edgeStrings(parseEdgeItems([new Edge(n('a'), n('b'), 'go')]))).toEqual(['a->b:"go"']);
  });

  test('表を 2 つ続ける・空の表・ノードでない行き先・知らない形は投げる', () => {
    expect(() => parseEdgeItems([[n('a'), { x: n('b') }, { y: n('c') }]])).toThrow('Consecutive routing maps');
    expect(() => parseEdgeItems([[n('a'), {}]])).toThrow('must not be empty');
    expect(() => parseEdgeItems([[n('a'), { x: 'b' as never }]])).toThrow('Invalid routing map value for route x.');
    expect(() => parseEdgeItems(['a' as never])).toThrow('Invalid edge item type: string');
  });
});

describe('Graph', () => {
  test('isEdge は、辺だけを見分ける', () => {
    expect(isEdge(new Edge(n('a'), n('b')))).toBe(true);
    for (const other of [{}, null, n('a'), 'a->b']) {
      expect(isEdge(other)).toBe(false);
    }
  });

  test('ノードは、辺に出てきた順に、同じものは 1 回だけ集める', () => {
    const [a, b, c] = [n('a'), n('b'), n('c')];
    const graph = createGraphFromEdgeItems([
      ['START', a, b],
      [a, c],
    ]);
    expect(graph.nodes).toEqual([START, a, b, c]);
  });

  test('終わりのノードは、出ていく辺の無いもの。確かめるまでは空', () => {
    const [a, b, c] = [n('a'), n('b'), n('c')];
    const graph = new Graph(parseEdgeItems([['START', a, { x: b, y: c }]]));
    expect([...graph.terminalNodeNames]).toEqual([]);
    graph.validate();
    expect([...graph.terminalNodeNames]).toEqual(['b', 'c']);
  });
});

describe('Graph.getNextPendingNodes', () => {
  const [a, b, c, d] = [n('a'), n('b'), n('c'), n('d')];

  test('札の無い辺は、いつも全部通る', () => {
    const graph = new Graph([new Edge(a, b), new Edge(a, c)]);
    expect(graph.getNextPendingNodes('a', undefined)).toEqual(['b', 'c']);
    expect(graph.getNextPendingNodes('a', 'x')).toEqual(['b', 'c']);
  });

  test('札のある辺は、合うものだけ通る', () => {
    const graph = new Graph([new Edge(a, b, 'x'), new Edge(a, c, 'y')]);
    expect(graph.getNextPendingNodes('a', 'x')).toEqual(['b']);
    expect(graph.getNextPendingNodes('a', 'y')).toEqual(['c']);
  });

  test('札が 2 つなら、合う行き先の全部へ', () => {
    const graph = new Graph([new Edge(a, b, 'x'), new Edge(a, c, 'y'), new Edge(a, d, 'z')]);
    expect(graph.getNextPendingNodes('a', ['x', 'z'])).toEqual(['b', 'd']);
  });

  test('辺の札が列なら、どれか 1 つ合えば通る', () => {
    const graph = new Graph([new Edge(a, b, ['x', 'y'])]);
    expect(graph.getNextPendingNodes('a', 'y')).toEqual(['b']);
  });

  test('数・true の札は、文字にして比べる', () => {
    const graph = new Graph([new Edge(a, b, 2), new Edge(a, c, true)]);
    expect(graph.getNextPendingNodes('a', 2)).toEqual(['b']);
    expect(graph.getNextPendingNodes('a', '2')).toEqual(['b']);
    expect(graph.getNextPendingNodes('a', true)).toEqual(['c']);
    expect(graph.getNextPendingNodes('a', 'true')).toEqual(['c']);
  });

  test('DEFAULT_ROUTE の辺は、ほかの札に合わなかったときだけ通る。札を出さなかったときも通る', () => {
    const debug = vi.spyOn(logger, 'debug').mockImplementation(() => {});
    const graph = new Graph([new Edge(a, d, DEFAULT_ROUTE), new Edge(a, b, 'x')]);
    expect(graph.getNextPendingNodes('a', 'x')).toEqual(['b']);
    expect(graph.getNextPendingNodes('a', 'unknown')).toEqual(['d']);
    expect(graph.getNextPendingNodes('a', undefined)).toEqual(['d']);
    expect(debug).not.toHaveBeenCalled();
  });

  test('札がどの辺にも合わなければ、空。投げずに、記録だけ残す', () => {
    const debug = vi.spyOn(logger, 'debug').mockImplementation(() => {});
    const graph = new Graph([new Edge(a, b, 'x'), new Edge(a, c, 'y')]);
    expect(graph.getNextPendingNodes('a', 'z')).toEqual([]);
    expect(debug).toHaveBeenCalledOnce();
    expect(debug.mock.calls[0]![0]).toBe(
      `Node 'a' emitted route "z", which matches no outgoing edge, so this branch stops here. Edges from this node are keyed to: "x", "y".`,
    );
  });

  test('記録しない場合: 終わりのノード・札を出していない・true の辺だけのときの false', () => {
    const debug = vi.spyOn(logger, 'debug').mockImplementation(() => {});
    const graph = new Graph([new Edge(a, b, true), new Edge(b, c, 'x')]);
    expect(graph.getNextPendingNodes('c', 'anything')).toEqual([]);
    expect(graph.getNextPendingNodes('b', null)).toEqual([]);
    expect(graph.getNextPendingNodes('b', [])).toEqual([]);
    expect(graph.getNextPendingNodes('a', false)).toEqual([]);
    expect(graph.getNextPendingNodes('a', 'false')).toEqual([]);
    expect(debug).not.toHaveBeenCalled();
    // true の辺が無いのに false を出したら、書き間違いかもしれないので残す
    expect(graph.getNextPendingNodes('b', false)).toEqual([]);
    expect(debug).toHaveBeenCalledOnce();
  });
});

describe('確かめ（createGraphFromEdgeItems は、作るときに確かめる）', () => {
  const rejects = (edges: EdgeItem[], message: string | RegExp) =>
    expect(() => createGraphFromEdgeItems(edges)).toThrow(message);

  test('1. 名前が重なっている', () => {
    const dup = n('dup');
    rejects([['START', dup, n('dup')]], 'Duplicate node names found: ["dup"]');
  });

  test('2. 入口が無い', () => {
    rejects([[n('a'), n('b')]], "START node (name: '__START__') not found");
  });

  test('3. 入口から出る辺に、札がある', () => {
    rejects([['START', { go: n('a') }]], 'Edges from START must not have routes (edge to a has route go)');
  });

  test('4. 入口から着けないノードがある・入口に戻る辺がある', () => {
    rejects([['START', n('a')], [n('orphan'), n('b')]], 'unreachable from START: ["b","orphan"]');
    rejects([['START', n('a'), 'START']], 'START node must not have incoming edges.');
  });

  test('5. 同じ辺が 2 つある。札が違えば、同じ行き先でもよい', () => {
    const [a, b] = [n('a'), n('b')];
    rejects([['START', a, b], [a, b]], 'Duplicate edge found: from=a, to=b, so');
    rejects([['START', a], new Edge(a, b, ['x', 'y']), new Edge(a, b, 'y')], 'route="y"');
    const graph = createGraphFromEdgeItems([['START', a, { approve: b, escalate: b }]]);
    expect(graph.getNextPendingNodes('a', 'approve')).toEqual(['b']);
    expect(() => createGraphFromEdgeItems([['START', a, b], new Edge(a, b, 'retry')])).not.toThrow();
  });

  test('6. DEFAULT_ROUTE が 2 つある・ほかの札と混ざっている', () => {
    const a = n('a');
    rejects([['START', a, { [DEFAULT_ROUTE]: n('b') }], new Edge(a, n('c'), DEFAULT_ROUTE)], 'Multiple DEFAULT_ROUTE edges');
    rejects([['START', a], new Edge(a, n('b'), ['x', DEFAULT_ROUTE])], 'cannot be combined with other routes');
  });

  test('7. 札の無い辺だけの輪がある。札があれば、戻る辺を書ける', () => {
    const [a, b, done] = [n('a'), n('b'), n('done')];
    rejects([['START', a, b], [b, a]], 'Unconditional cycle detected: a -> b -> a');
    const graph = createGraphFromEdgeItems([['START', a, b], [b, { again: a, [DEFAULT_ROUTE]: done }]]);
    expect(graph.getNextPendingNodes('b', 'again')).toEqual(['a']);
    expect([...graph.terminalNodeNames]).toEqual(['done']);
  });

  test('8. ノード自身が、出ていく辺を断れる', () => {
    class OnlyYes extends TestNode {
      override validateOutgoingEdges(edges: readonly Edge[]): void {
        if (edges.some((edge) => edge.route !== 'yes')) {
          throw new Error(`${this.name} は 'yes' しか出さない`);
        }
      }
    }
    rejects([['START', new OnlyYes('ask'), { no: n('b') }]], "ask は 'yes' しか出さない");
    expect(() => createGraphFromEdgeItems([['START', new OnlyYes('ask'), { yes: n('b') }]])).not.toThrow();
  });
});
