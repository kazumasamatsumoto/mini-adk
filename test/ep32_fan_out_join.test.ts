import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { describe, expect, test } from 'vitest';
import {
  AsyncQueue,
  DEFAULT_ROUTE,
  Edge,
  FunctionNode,
  InvocationContext,
  JoinNode,
  LlmAgent,
  NodeContext,
  ParallelWorker,
  ScriptedLlm,
  Workflow,
  createEvent,
  createSession,
  node,
} from '../src/index.ts';
import type { BaseNode, Event, RouteValue } from '../src/index.ts';
import { BranchPath, branchPathFromString, commonPrefixOf, commonPrefixOfPaths, createSubBranch } from '../src/workflow/branch_path.ts';
import { buildNode } from '../src/workflow/utils/workflow_graph_utils.ts';
import { isParallelWorker } from '../src/workflow/nodes/parallel_worker.ts';
import { isWorkflow } from '../src/workflow/workflow.ts';

// 第 32 回「枝分かれと合流」。
// 本物は adk-js/core/src/workflow/workflow.ts・branch_path.ts・trigger.ts・nodes/join_node.ts・nodes/parallel_worker.ts。
// 確かめる中身は、本物のテスト core/test/workflow/workflow_test.ts・routing_test.ts・join_node_test.ts・parallel_test.ts・
// parallel_worker_test.ts・branch_path_test.ts・workflow_advanced_test.ts の同じ場合に合わせた（人の返事・再開・やり直しは無い）。

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const createIc = (abortSignal?: AbortSignal) =>
  new InvocationContext({ invocationId: 'inv-1', session: createSession({ id: 's1', appName: 'app', userId: 'u', state: {} }), abortSignal });

/** ノードかワークフローを 1 つ動かし、流れた出来事と、出力を返す。失敗したら投げる */
async function drive(target: BaseNode, input?: unknown, ic = createIc()) {
  const channel = new AsyncQueue<Event>();
  const root = new NodeContext({ invocationContext: ic, channel, nodePath: '', runId: 'root' });
  const events: Event[] = [];
  let ctx: NodeContext | undefined;
  const settle = root.runNode(target, input).then(
    (child) => {
      ctx = child;
      channel.close();
    },
    (err) => channel.fail(err),
  );
  for await (const event of channel) {
    events.push(event);
  }
  await settle;
  return { events, ctx: ctx!, output: ctx!.output };
}

const fn = (name: string, handler: (ctx: NodeContext, input: any) => unknown) => new FunctionNode(name, handler);
const echo = (name: string) => fn(name, (_ctx, input) => `${name}(${input})`);
const emit = (name: string, route: RouteValue | RouteValue[]) => fn(name, () => createEvent({ route, output: 'msg' }));
const capture = (name: string, received: unknown[]) =>
  fn(name, (_ctx, input) => {
    received.push(input);
    return undefined;
  });

describe('Workflow: 順に進める', () => {
  test('入力を先頭に渡し、出力を次に渡す', async () => {
    const step = (name: string) => fn(name, (_ctx, input) => `${input}->${name}`);
    const wf = new Workflow({ name: 'seq', edges: [['START', step('A'), step('B'), step('C')]] });
    const { output, events } = await drive(wf, 'INIT');
    expect(output).toBe('INIT->A->B->C');
    expect(events.map((e) => e.output)).toEqual(['INIT->A', 'INIT->A->B', 'INIT->A->B->C']);
    expect(events.map((e) => e.nodeInfo?.path)).toEqual(['seq.A', 'seq.B', 'seq.C']);
  });

  test('関数とエージェントを、そのまま並べられる', async () => {
    const writer = new LlmAgent({ name: 'writer', model: new ScriptedLlm({ responses: [{ content: { role: 'model', parts: [{ text: 'はい' }] } }] }) });
    function sign(_ctx: NodeContext, text: string) {
      return `${text}。`;
    }
    expect((await drive(new Workflow({ name: 'wf', edges: [['START', writer, sign]] }), '頼む')).output).toBe('はい。');
  });

  test('edges が無ければ投げる。つなぎ方がおかしければ、作るときに投げる', () => {
    expect(() => new Workflow({ name: 'wf', edges: [] })).toThrow('requires "edges"');
    const [a, b] = [echo('a'), echo('b')];
    expect(() => new Workflow({ name: 'wf', edges: [['START', a], [a, b], [b, a]] })).toThrow(/cycle/i);
  });

  test('Workflow もノード。別の Workflow の中に置ける', async () => {
    const inner = new Workflow({ name: 'inner', edges: [['START', echo('x')]] });
    const outer = new Workflow({ name: 'outer', edges: [['START', inner, echo('y')]] });
    const { output, events } = await drive(outer, 'in');
    expect(output).toBe('y(x(in))');
    expect(events[0]!.nodeInfo?.path).toBe('outer.inner.x');
    expect(isWorkflow(inner)).toBe(true);
    expect(isWorkflow(echo('x'))).toBe(false);
  });
});

describe('次に進むノードを、札で選ぶ', () => {
  test('札の合う方だけへ進む', async () => {
    const build = (route: RouteValue) => {
      const router = emit('router', route);
      return new Workflow({ name: 'wf', edges: [['START', router], [router, { ok: echo('a'), ng: echo('b') }]] });
    };
    expect((await drive(build('ok'))).output).toBe('a(msg)');
    expect((await drive(build('ng'))).output).toBe('b(msg)');
  });

  test('数・真偽の札も、文字にして比べる', async () => {
    const [router, bool] = [emit('router', 2), emit('router', true)];
    expect((await drive(new Workflow({ name: 'wf', edges: [['START', router], [router, { 1: echo('a'), 2: echo('b') }]] }))).output).toBe('b(msg)');
    expect((await drive(new Workflow({ name: 'wf', edges: [['START', bool], [bool, { true: echo('yes'), false: echo('no') }]] }))).output).toBe('yes(msg)');
  });

  test('辺に札をいくつも付けると、どれかに合えば進む', async () => {
    const router = emit('router', 3);
    const wf = new Workflow({ name: 'wf', edges: [['START', router], new Edge(router, echo('target'), [2, 3]), new Edge(router, echo('other'), 9)] });
    expect((await drive(wf)).output).toBe('target(msg)');
  });

  test('どれにも合わなければ DEFAULT_ROUTE へ。合えば行かない', async () => {
    const build = (route: string) => {
      const router = emit('router', route);
      return new Workflow({ name: 'wf', edges: [['START', router], [router, { known: echo('a'), [DEFAULT_ROUTE]: echo('fb') }]] });
    };
    expect((await drive(build('known'))).output).toBe('a(msg)');
    expect((await drive(build('unknown'))).output).toBe('fb(msg)');
  });

  test('1 つの札から、いくつもへ進んで、合流する', async () => {
    const router = emit('router', 'go');
    const [a, b] = [echo('a'), echo('b')];
    const wf = new Workflow({ name: 'wf', edges: [['START', router], [router, { go: [a, b] }], [[a, b], new JoinNode({ name: 'join' })]] });
    expect((await drive(wf)).output).toEqual({ a: 'a(msg)', b: 'b(msg)' });
  });

  test('札をいくつも出すと、合う方の全部へ進む。出していない札へは進まない', async () => {
    const router = emit('router', ['a', 'b']);
    const [a, b, c] = [echo('a'), echo('b'), echo('c')];
    const wf = new Workflow({ name: 'wf', edges: [['START', router], [router, { a, b, c }], [[a, b], new JoinNode({ name: 'join' })]] });
    const { output, events } = await drive(wf);
    expect(output).toEqual({ a: 'a(msg)', b: 'b(msg)' });
    expect(events.some((e) => e.author === 'c')).toBe(false);
  });
});

describe('並べて動かして、合流する', () => {
  test('JoinNode は、受け取ったものをそのまま出す。前の全員を待つ印が付いている', async () => {
    const join = new JoinNode({ name: 'join' });
    expect(join.requiresAllPredecessors).toBe(true);
    expect(echo('a').requiresAllPredecessors).toBe(false);
    expect((await drive(join, { a: 1, b: 2 })).output).toEqual({ a: 1, b: 2 });
  });

  test('同時に動かし、全員が終わってから、1 回だけ次へ進む。並びは、終わった順ではなく辺の順', async () => {
    const log: string[] = [];
    const slow = (name: string, ms: number) =>
      fn(name, async (_ctx, input) => {
        log.push(`${name} 始`);
        await sleep(ms);
        log.push(`${name} 終`);
        return `${name}(${input})`;
      });
    const received: unknown[] = [];
    const wf = new Workflow({
      name: 'wf',
      edges: [['START', [slow('a', 60), slow('b', 5), slow('c', 30)], new JoinNode({ name: 'join' }), capture('after', received)]],
    });
    await drive(wf, 'x');
    expect(log).toEqual(['a 始', 'b 始', 'c 始', 'b 終', 'c 終', 'a 終']);
    expect(received).toEqual([{ a: 'a(x)', b: 'b(x)', c: 'c(x)' }]);
    expect(Object.keys(received[0] as object)).toEqual(['a', 'b', 'c']);
  });

  test('JoinNode を挟まないと、次のノードは、来た数だけ動く', async () => {
    const received: unknown[] = [];
    await drive(new Workflow({ name: 'wf', edges: [['START', [echo('a'), echo('b'), echo('c')], capture('after', received)]] }), 'x');
    expect(received).toEqual(['a(x)', 'b(x)', 'c(x)']);
  });

  test('動いている間に届いた分は、順番待ちに積まれ、同じノードが同時に 2 つ動くことは無い', async () => {
    let [active, peak] = [0, 0];
    const after = fn('after', async () => {
      peak = Math.max(peak, ++active);
      await sleep(5);
      active--;
    });
    const { events } = await drive(new Workflow({ name: 'wf', edges: [['START', [echo('a'), echo('b'), echo('c')], after]] }), 'x');
    expect(peak).toBe(1);
    expect(events.map((e) => e.author)).toEqual(['a', 'b', 'c']);
  });

  test('出力の無いまま終わっても、合流は待たない。値が undefined になる', async () => {
    const silent = fn('silent', () => undefined);
    const { output } = await drive(new Workflow({ name: 'wf', edges: [['START', [echo('a'), silent], new JoinNode({ name: 'join' })]] }), 'x');
    expect(output).toStrictEqual({ a: 'a(x)', silent: undefined });
  });

  test('前の 1 つが別の道へ行くと、合流は動かない。エラーにもならない', async () => {
    const [others, received]: [unknown[], unknown[]] = [[], []];
    const [a, b] = [emit('a', 'away'), echo('b')];
    const join = new JoinNode({ name: 'join' });
    const wf = new Workflow({
      name: 'wf',
      edges: [['START', [a, b]], [a, { to_join: join, away: capture('other', others) }], [b, join, capture('after', received)]],
    });
    const { output } = await drive(wf, 'x');
    expect(others).toEqual(['msg']);
    expect(received).toEqual([]);
    expect(output).toBeUndefined();
  });

  test('終わりのノードが 2 つ、出力を残すと投げる', async () => {
    await expect(drive(new Workflow({ name: 'wf', edges: [['START', [echo('a'), echo('b')]]] }), 'x')).rejects.toThrow('multiple terminal nodes produced output (2)');
  });

  test('ノードの名前が __proto__ でも、ただの項目になる', async () => {
    const { output } = await drive(new Workflow({ name: 'wf', edges: [['START', [fn('__proto__', () => ({ polluted: true })), echo('a')], new JoinNode({ name: 'join' })]] }), 'x');
    expect(Object.getPrototypeOf(output)).toBe(Object.prototype);
    expect(Object.hasOwn(output as object, '__proto__')).toBe(true);
    expect('polluted' in (output as object)).toBe(false);
  });
});

describe('輪の中の合流', () => {
  /** 決めた回数だけ again を出す */
  const checker = (inputs: unknown[], times: number) =>
    fn('check', (_ctx, input) => {
      inputs.push(input);
      return inputs.length < times ? createEvent({ route: 'again' }) : null;
    });

  test('回るたびに、前の全員がもう 1 回終わるのを待つ', async () => {
    const inputs: unknown[] = [];
    const a = fn('a', () => `A${inputs.length + 1}`);
    const b = fn('b', () => `B${inputs.length + 1}`);
    const check = checker(inputs, 2);
    await drive(new Workflow({ name: 'wf', edges: [['START', a, b], [[a, b], new JoinNode({ name: 'join' }), check], [check, { again: a }]] }));
    expect(inputs).toEqual([{ a: 'A1', b: 'B1' }, { a: 'A2', b: 'B2' }]);
  });

  test('2 回目に出力が無ければ、前の回の値は残らない', async () => {
    const inputs: unknown[] = [];
    const a = fn('a', () => (inputs.length ? undefined : 'A1'));
    const b = fn('b', () => `B${inputs.length + 1}`);
    const check = checker(inputs, 2);
    await drive(new Workflow({ name: 'wf', edges: [['START', a, b], [[a, b], new JoinNode({ name: 'join' }), check], [check, { again: a }]] }));
    expect(inputs[1]).toStrictEqual({ a: undefined, b: 'B2' });
  });

  test('輪の外の準備は、1 回終われば、毎回そろったことになる', async () => {
    const inputs: unknown[] = [];
    const setup = fn('setup', () => 'config');
    const body = fn('body', () => `B${inputs.length + 1}`);
    const check = checker(inputs, 3);
    await drive(new Workflow({ name: 'wf', edges: [['START', setup, body], [[setup, body], new JoinNode({ name: 'join' }), check], [check, { again: body }]] }));
    expect(inputs).toEqual([1, 2, 3].map((n) => ({ setup: 'config', body: `B${n}` })));
  });

  test('届いた後で、もう 1 回動いている前のノードがあれば、終わるまで待つ', async () => {
    let [aRuns, bRuns] = [0, 0];
    const received: unknown[] = [];
    const a = fn('a', async () => {
      if (++aRuns === 2) {
        await sleep(5);
      }
      return `A${aRuns}`;
    });
    const b = fn('b', () => createEvent({ output: `B${++bRuns}`, route: bRuns === 1 ? 'retry' : 'to_join' }));
    const restart = fn('restart', () => null);
    const join = new JoinNode({ name: 'join' });
    await drive(
      new Workflow({ name: 'wf', edges: [['START', [a, b]], [a, join], [b, { to_join: join, retry: restart }], [restart, [a, b]], [join, capture('after', received)]] }),
    );
    expect(received).toEqual([{ a: 'A2', b: 'B2' }]);
  });

  test('輪の後ろの合流は、1 回だけ動く', async () => {
    let bRuns = 0;
    const received: unknown[] = [];
    const a = echo('a');
    const c = fn('c', () => 'C');
    const b = fn('b', () => createEvent({ output: `B${++bRuns}`, route: bRuns < 3 ? 'again' : 'done' }));
    await drive(new Workflow({ name: 'wf', edges: [['START', [a, c]], [a, b], [b, { again: a }], [[b, c], new JoinNode({ name: 'join' }), capture('after', received)]] }));
    expect(bRuns).toBe(3);
    expect(received).toEqual([{ b: 'B1', c: 'C' }]);
  });
});

describe('同時に動かす数と、失敗', () => {
  test('maxConcurrency より多くは、同時に動かさない', async () => {
    let [active, peak] = [0, 0];
    const slow = (name: string) =>
      fn(name, async () => {
        peak = Math.max(peak, ++active);
        await sleep(5);
        active--;
        return name;
      });
    const wf = new Workflow({ name: 'wf', maxConcurrency: 2, edges: [['START', ['a', 'b', 'c', 'd'].map(slow), new JoinNode({ name: 'join' })]] });
    expect((await drive(wf)).output).toEqual({ a: 'a', b: 'b', c: 'c', d: 'd' });
    expect(peak).toBe(2);
  });

  test('maxConcurrency は、1 以上の整数だけ', () => {
    for (const maxConcurrency of [0, 1.5]) {
      expect(() => new Workflow({ name: 'wf', edges: [['START', echo('a')]], maxConcurrency })).toThrow(/positive integer/);
    }
  });

  test('1 つが投げると、動いている兄弟に合図が届き、次へは進まず、同じエラーを投げる', async () => {
    let cancelled = false;
    const received: unknown[] = [];
    const patient = fn('patient', async (ctx) => {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 2000);
        ctx.abortSignal?.addEventListener('abort', () => {
          cancelled = true;
          clearTimeout(timer);
          resolve();
        });
      });
    });
    const boom = fn('boom', async () => {
      await sleep(5);
      throw new Error('boom');
    });
    await expect(drive(new Workflow({ name: 'wf', edges: [['START', [patient, boom], new JoinNode({ name: 'join' }), capture('after', received)]] }))).rejects.toThrow('boom');
    expect(cancelled).toBe(true);
    expect(received).toEqual([]);
  });

  test('外から止める合図は、動いているノードに届く', async () => {
    const controller = new AbortController();
    let seen = false;
    const wait = fn('wait', async (ctx) => {
      const heard = new Promise<void>((resolve) => ctx.abortSignal!.addEventListener('abort', () => resolve()));
      controller.abort();
      await heard;
      seen = true;
    });
    await drive(new Workflow({ name: 'wf', edges: [['START', wait]] }), undefined, createIc(controller.signal));
    expect(seen).toBe(true);
  });

  test('待ちに入ったノードがあれば、次へ進まず、待っている id を、自分のものとして返す', async () => {
    const received: unknown[] = [];
    const ask = fn('ask', () => createEvent({ longRunningToolIds: ['q-1'] }));
    const { ctx, output } = await drive(new Workflow({ name: 'wf', edges: [['START', [ask, echo('b')], new JoinNode({ name: 'join' }), capture('after', received)]] }), 'x');
    expect(ctx.interruptIds).toEqual(['q-1']);
    expect(output).toBeUndefined();
    expect(received).toEqual([]);
  });
});

describe('枝の名前', () => {
  test('BranchPath: . で区切り、名前@番号 を足す。もとは変えない', () => {
    expect(branchPathFromString(undefined).getSegments()).toEqual([]);
    expect(branchPathFromString('a.b@1.c').getSegments()).toEqual(['a', 'b@1', 'c']);
    const base = new BranchPath(['a']);
    expect(base.append('x', '1').toString()).toBe('a.x@1');
    expect(base.append('x').toString()).toBe('a.x');
    expect(base.toString()).toBe('a');
  });

  test('createSubBranch と commonPrefixOf', () => {
    expect(createSubBranch('parent', { name: 'child', runId: '1' })).toBe('parent.child@1');
    expect(createSubBranch(undefined, { name: 'agent' })).toBe('agent');
    expect(commonPrefixOf(['a@1.b@2', 'a@1.c@3'])).toBe('a@1');
    expect(commonPrefixOf(['a@1', 'b@1'])).toBe('');
    expect(commonPrefixOf(['ab.c', 'a.c'])).toBe('');
    expect(commonPrefixOf([])).toBe('');
    expect(commonPrefixOfPaths([]).getSegments()).toEqual([]);
  });

  const branches = (events: Event[]) => Object.fromEntries(events.map((e) => [e.author, e.branch]));

  test('分かれた先は、名前@回数 の枝で動く。その先も同じ枝。合流すると、根に戻る', async () => {
    const [first, a, b, a2, join, last] = [echo('first'), echo('a'), echo('b'), echo('a2'), new JoinNode({ name: 'join' }), echo('last')];
    const { events } = await drive(new Workflow({ name: 'wf', edges: [['START', first, [a, b]], [a, a2, join], [b, join, last]] }), 'x');
    expect(branches(events)).toEqual({ first: undefined, a: 'a@1', b: 'b@1', a2: 'a@1', join: undefined, last: undefined });
  });

  test('1 つへ進むだけなら、枝は付かない', async () => {
    const { events } = await drive(new Workflow({ name: 'wf', edges: [['START', echo('a'), echo('b')]] }), 'x');
    expect(branches(events)).toEqual({ a: undefined, b: undefined });
  });

  test('枝の中の Workflow が分かれると、枝の名前が伸びる。中の合流は、外の枝に戻る', async () => {
    const inner = new Workflow({ name: 'inner', edges: [['START', [echo('x'), echo('y')], new JoinNode({ name: 'innerJoin' })]] });
    const { events } = await drive(new Workflow({ name: 'wf', edges: [['START', [inner, echo('b')], new JoinNode({ name: 'join' })]] }), 'in');
    expect(branches(events)).toEqual({ x: 'inner@1.x@1', y: 'inner@1.y@1', innerJoin: 'inner@1', b: 'b@1', join: undefined });
  });

  test('枝の付いたノードの先で、もう 1 度分かれても、枝の名前は増えない（本物の node_runner.ts 158〜165 行と同じ）', async () => {
    const [a, b, c, d] = [echo('a'), echo('b'), echo('c'), echo('d')];
    const { events } = await drive(new Workflow({ name: 'wf', edges: [['START', [a, b]], [a, [c, d]], [[b, c, d], new JoinNode({ name: 'join' })]] }), 'x');
    expect(branches(events)).toEqual({ a: 'a@1', b: 'b@1', c: 'a@1', d: 'a@1', join: undefined });
  });
});

describe('ParallelWorker: 1 つのノードを、列の数だけ動かす', () => {
  const double = (_ctx: NodeContext, n: number) => n * 2;

  test('列の 1 つずつに動かし、並びのまま、列で返す', async () => {
    const jitter = fn('jitter', async (_ctx, n: number) => {
      await sleep(n);
      return n * 10;
    });
    expect((await drive(new ParallelWorker(jitter), [20, 1, 10])).output).toEqual([200, 10, 100]);
    expect((await drive(new ParallelWorker(double), [1, 2])).output).toEqual([2, 4]);
  });

  test('列でなければ、1 つだけの列とみなす。空の列には、空の列', async () => {
    expect((await drive(new ParallelWorker(double), 5)).output).toEqual([10]);
    expect((await drive(new ParallelWorker(double), [])).output).toEqual([]);
  });

  test('同時に動かすのは maxParallelWorkers まで。省けば 8 つ', async () => {
    let [active, peak] = [0, 0];
    const track = fn('track', async (_ctx, n: number) => {
      peak = Math.max(peak, ++active);
      await sleep(5);
      active--;
      return n;
    });
    expect((await drive(new ParallelWorker(track, { maxParallelWorkers: 2 }), [1, 2, 3, 4, 5])).output).toEqual([1, 2, 3, 4, 5]);
    expect(peak).toBe(2);
    peak = 0;
    await drive(new ParallelWorker(track), Array.from({ length: 20 }, (_, i) => i));
    expect(peak).toBe(8);
    expect(() => new ParallelWorker(track, { maxParallelWorkers: 0 })).toThrow(/greater than or equal to 1/);
  });

  test('1 つが投げると、残りに手を付けず、はじめのエラーを投げる。undefined を投げても、失敗', async () => {
    const started: number[] = [];
    const boom = fn('boom', (_ctx, n: number) => {
      started.push(n);
      if (n === 2) {
        throw new Error('boom at 2');
      }
      return n;
    });
    await expect(drive(new ParallelWorker(boom, { maxParallelWorkers: 1 }), [1, 2, 3, 4])).rejects.toThrow('boom at 2');
    expect(started).toEqual([1, 2]);
    const bare = fn('bare', () => {
      throw undefined;
    });
    let rejected = false;
    await drive(new ParallelWorker(bare), [1]).catch(() => (rejected = true));
    expect(rejected).toBe(true);
  });

  test('1 つが待ちに入ると、列は返さず、待っている id を返す', async () => {
    const started: number[] = [];
    const ask = fn('ask', (_ctx, n: number) => {
      started.push(n);
      return n === 1 ? createEvent({ longRunningToolIds: ['q-1'] }) : n;
    });
    const { ctx, output } = await drive(new ParallelWorker(ask, { maxParallelWorkers: 1 }), [1, 2, 3]);
    expect(started).toEqual([1]);
    expect(output).toBeUndefined();
    expect(ctx.interruptIds).toEqual(['q-1']);
  });

  test('はじめから止められていれば、1 つも動かさず、何も返さない', async () => {
    let calls = 0;
    const controller = new AbortController();
    controller.abort();
    const { output } = await drive(new ParallelWorker(fn('count', () => ++calls)), [1, 2, 3], createIc(controller.signal));
    expect(calls).toBe(0);
    expect(output).toBeUndefined();
  });

  test('番号は、終わった順ではなく、列の何番目か。道と枝にも付く', async () => {
    const tag = fn('w', (ctx, item: string) => `${item}#${ctx.runId}`);
    const { output, events } = await drive(new Workflow({ name: 'wf', edges: [['START', new ParallelWorker(tag, { maxParallelWorkers: 2 })]] }), ['a', 'b', 'c']);
    expect(output).toEqual(['a#0', 'b#1', 'c#2']);
    expect(events.map((e) => `${e.nodeInfo?.path} ${e.branch}`)).toEqual(['wf.w.w@0 w@0', 'wf.w.w@1 w@1', 'wf.w.w@2 w@2', 'wf.w undefined']);
  });

  test('node(…, { parallelWorker: true }) で包める。時間の決まりは、中のノードに付く', () => {
    const wrapped = node(double, { parallelWorker: true, maxParallelWorkers: 3, timeout: 5 }) as ParallelWorker;
    expect(isParallelWorker(wrapped)).toBe(true);
    expect([wrapped.name, wrapped.maxParallelWorkers, wrapped.timeout, wrapped.inner.timeout]).toEqual(['double', 3, undefined, 5]);
    expect(() => buildNode(double, { maxParallelWorkers: 2 })).toThrow(/maxParallelWorkers can only be set/);
    expect(() => buildNode('START', { parallelWorker: true })).toThrow(/cannot wrap a START/);
    expect(isParallelWorker(node(double))).toBe(false);
  });

  /** 届いた会話の、文字だけを控えるエージェント */
  const reader = (seen: string[]) =>
    new LlmAgent({
      name: 'reader',
      model: new ScriptedLlm({ responses: Array.from({ length: 2 }, () => ({ content: { role: 'model', parts: [{ text: 'はい' }] } })) }),
      beforeModelCallback: ({ request }) => {
        seen.push(request.contents.map((c) => c.parts?.[0]?.text).join('|'));
        return undefined;
      },
    });

  test('エージェントを並べても、枝が違うので、隣の入力は読まない', async () => {
    const seen: string[] = [];
    expect((await drive(new ParallelWorker(reader(seen)), ['椅子', '机'])).output).toEqual(['はい', 'はい']);
    expect(seen).toEqual(['椅子', '机']);
  });

  test('枝を分けずに同時に動かすと、隣の入力を読んでしまう', async () => {
    const seen: string[] = [];
    const agent = reader(seen);
    await drive(
      fn('both', async (ctx) => {
        await Promise.all(['椅子', '机'].map((item) => ctx.runNode(agent, item)));
      }),
    );
    expect(seen).toEqual(['机', '机']);
  });
});

describe('実行例（examples/ep32.ts）', () => {
  const run = async (...args: string[]) => {
    const { stdout } = await promisify(execFile)(process.execPath, ['examples/ep32.ts', ...args]);
    return stdout.trimEnd().split('\n');
  };

  test('naive: 比べる係が 3 回動く', async () => {
    expect((await run('naive')).filter((line) => line.includes('比べる'))).toHaveLength(3);
  });

  test('join: 1 回だけ動く', async () => {
    const lines = (await run('join')).filter((line) => line.includes('比べる'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('"shopA"');
  });
});
