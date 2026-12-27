import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { describe, expect, test } from 'vitest';
import {
  AsyncQueue,
  BaseNode,
  InMemorySessionService,
  InvocationContext,
  NodeContext,
  NodeStatus,
  createEvent,
  createNodeState,
  createSession,
  executeChildNode,
  isEvent,
} from '../src/index.ts';
import type { BaseNodeConfig, Event } from '../src/index.ts';
import { toContent } from '../src/workflow/base_node.ts';
import {
  NodeReportedError,
  NodeTimeoutError,
  isInvocationAbortedError,
  isNodeReportedError,
  isNodeTimeoutError,
} from '../src/workflow/errors.ts';

// 第 30 回「ノードを動かす係」。1 つのノードが始まって終わるまで。
// 本物は adk-js/core/src/workflow/node_runner.ts・node_context.ts・node_state.ts・node_status.ts・base_node.ts の run と、utils/async_queue.ts。
// 確かめる中身は、本物のテスト core/test/workflow/node_execution_test.ts・foundations_test.ts・base_node_test.ts・node_error_event_test.ts・
// core/test/utils/async_queue_test.ts の同じ場合に合わせた（やり直し・枝・形の確かめは、後の回）。

/** 中身が、ただの関数のノード（本物の test_helpers.ts の FnNode） */
class FnNode extends BaseNode {
  private readonly fn: (ctx: NodeContext, input: unknown) => unknown;
  constructor(name: string, fn: (ctx: NodeContext, input: unknown) => unknown, config: Omit<BaseNodeConfig, 'name'> = {}) {
    super({ name, ...config });
    this.fn = fn;
  }
  protected async *runImpl(ctx: NodeContext, input: unknown) {
    yield await this.fn(ctx, input);
  }
}

/** 中身が、いくつも出す関数のノード */
class GenNode extends BaseNode {
  private readonly gen: (ctx: NodeContext, input: unknown) => AsyncGenerator<unknown, void, void>;
  constructor(
    name: string,
    gen: (ctx: NodeContext, input: unknown) => AsyncGenerator<unknown, void, void>,
    config: Omit<BaseNodeConfig, 'name'> = {},
  ) {
    super({ name, ...config });
    this.gen = gen;
  }
  protected runImpl(ctx: NodeContext, input: unknown) {
    return this.gen(ctx, input);
  }
}

const createIc = (state: Record<string, unknown> = {}, abortSignal?: AbortSignal) =>
  new InvocationContext({ invocationId: 'inv-1', session: createSession({ id: 's1', appName: 'app', userId: 'u', state }), abortSignal });

const createRoot = (channel: AsyncQueue<Event>, invocationContext = createIc()) =>
  new NodeContext({ invocationContext, channel, nodePath: '', runId: 'root' });

/** ノードを 1 つ動かし、流れた出来事と、返った箱か、投げられたものを集める */
async function drive(node: BaseNode, input?: unknown, ic = createIc()) {
  const channel = new AsyncQueue<Event>();
  const root = createRoot(channel, ic);
  const events: Event[] = [];
  let ctx: NodeContext | undefined;
  const settle = root.runNode(node, input).then(
    (child) => {
      ctx = child;
      channel.close();
    },
    (err) => channel.fail(err),
  );
  let thrown: unknown;
  try {
    for await (const event of channel) {
      events.push(event);
    }
  } catch (err) {
    thrown = err;
  }
  await settle;
  return { events, ctx, thrown };
}

const drain = async <T>(queue: AsyncQueue<T>): Promise<T[]> => {
  const out: T[] = [];
  for await (const item of queue) {
    out.push(item);
  }
  return out;
};

describe('AsyncQueue', () => {
  test('入れた順に受け取り、close で終わる。閉じた後に入れたものは捨てる', async () => {
    const queue = new AsyncQueue<number>();
    queue.push(1);
    queue.push(2);
    queue.close();
    queue.push(3);
    expect(await drain(queue)).toEqual([1, 2]);
  });

  test('受け取る側が先に待っていても、届く', async () => {
    const queue = new AsyncQueue<number>();
    const reading = drain(queue);
    queue.push(1);
    queue.push(2);
    queue.close();
    expect(await reading).toEqual([1, 2]);
  });

  test('fail は、たまっているものを渡し終えてから投げる。はじめの失敗が残る', async () => {
    const queue = new AsyncQueue<number>();
    queue.push(1);
    queue.fail(new Error('first'));
    queue.fail(new Error('second'));
    const iterator = queue[Symbol.asyncIterator]();
    expect(await iterator.next()).toEqual({ value: 1, done: false });
    await expect(iterator.next()).rejects.toThrow('first');
    await expect(iterator.next()).rejects.toThrow('first');
  });

  test('先に待っていた受け取る側にも、fail が届く', async () => {
    const queue = new AsyncQueue<number>();
    const pending = queue[Symbol.asyncIterator]().next();
    queue.fail(new Error('boom'));
    await expect(pending).rejects.toThrow('boom');
  });

  test('pushAndWait は、受け取る側が次をもらいに来るまで、終わらない', async () => {
    const queue = new AsyncQueue<number>();
    const iterator = queue[Symbol.asyncIterator]();
    let released = false;
    const pushed = queue.pushAndWait(1).then(() => (released = true));
    expect(await iterator.next()).toEqual({ value: 1, done: false });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(released).toBe(false);
    const next = iterator.next();
    await pushed;
    expect(released).toBe(true);
    queue.close();
    expect((await next).done).toBe(true);
  });

  test.each(['close', 'fail'] as const)('%s は、待っている pushAndWait を放す', async (how) => {
    const queue = new AsyncQueue<number>();
    const pushed = queue.pushAndWait(1);
    if (how === 'close') queue.close();
    else queue.fail(new Error('boom'));
    await expect(pushed).resolves.toBeUndefined();
    await expect(queue.pushAndWait(2)).resolves.toBeUndefined();
  });
});

describe('NodeStatus と NodeState', () => {
  test('番号は、本物と同じ', () => {
    expect(NodeStatus).toEqual({ INACTIVE: 0, PENDING: 1, RUNNING: 2, COMPLETED: 3, WAITING: 4, FAILED: 5, CANCELLED: 6 });
  });

  test('createNodeState の既定は INACTIVE・1 回目。渡したものを上に重ねる', () => {
    expect(createNodeState()).toEqual({ status: NodeStatus.INACTIVE, attemptCount: 1, interrupts: [], runCounter: 0 });
    expect(createNodeState({ status: NodeStatus.RUNNING, runId: 'r1' })).toMatchObject({ status: NodeStatus.RUNNING, attemptCount: 1, runId: 'r1' });
  });

  test('interrupts は、毎回新しい配列', () => {
    expect(createNodeState().interrupts).not.toBe(createNodeState().interrupts);
  });
});

describe('BaseNode の run: 出したものを、出来事に直す', () => {
  test('値は output と content に入った出来事になり、null と undefined は飛ばす', async () => {
    const node = new GenNode('n', async function* () {
      yield null;
      yield 'こんにちは';
      yield undefined;
      yield { price: 30000 };
    });
    const { events } = await drive(node);
    expect(events.map((e) => e.output)).toEqual(['こんにちは', { price: 30000 }]);
    expect(events[0]!.content).toEqual({ role: 'model', parts: [{ text: 'こんにちは' }] });
    expect(events[1]!.content).toEqual({ role: 'model', parts: [{ text: '{"price":30000}' }] });
    expect(events.every(isEvent)).toBe(true);
  });

  test('createEvent で作ったものは、そのまま通す。似た形のオブジェクトは、ただの値', async () => {
    const mine = createEvent({ content: { role: 'model', parts: [{ text: '途中' }] } });
    const lookalike = { id: 'x', actions: {}, timestamp: 1 };
    const { events } = await drive(new GenNode('n', async function* () {
      yield mine;
      yield lookalike;
    }));
    expect(events[0]).toBe(mine);
    expect(events[0]!.output).toBeUndefined();
    expect(events[1]!.output).toBe(lookalike);
    expect(isEvent(lookalike)).toBe(false);
  });

  test('toContent: Content はそのまま。0 と false も文字にする', () => {
    const content = { role: 'user', parts: [{ text: 'a' }] };
    expect(toContent(content)).toBe(content);
    expect(toContent(0)?.parts?.[0]?.text).toBe('0');
    expect(toContent(false)?.parts?.[0]?.text).toBe('false');
    expect(toContent(undefined)).toBeUndefined();
  });
});

describe('executeChildNode: ノードを 1 つ動かす', () => {
  test('出来事を流し、出力の入った箱を返す', async () => {
    const { events, ctx } = await drive(new FnNode('greet', (_ctx, input) => `hello ${input}`), 'world');
    expect(ctx?.output).toBe('hello world');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ author: 'greet', invocationId: 'inv-1', output: 'hello world', nodeInfo: { path: 'greet' } });
  });

  test('札（route）を控え、足りない所だけを埋める', async () => {
    const { events, ctx } = await drive(new FnNode('router', () => createEvent({ route: 'question', output: 'q' })));
    expect(ctx).toMatchObject({ route: 'question', output: 'q', interruptIds: [] });
    expect(events[0]).toMatchObject({ author: 'router', invocationId: 'inv-1', nodeInfo: { path: 'router' } });
  });

  test('ノードが自分で書いた author と invocationId は残す。path だけは、いつも書き直す', async () => {
    const node = new FnNode('n', () => createEvent({ author: 'me', invocationId: 'mine', nodeInfo: { path: 'うそ' } }));
    const { events } = await drive(node);
    expect(events[0]).toMatchObject({ author: 'me', invocationId: 'mine', nodeInfo: { path: 'n' } });
  });

  test('出力がいくつもあれば、最後のものが残る。何も出さなければ undefined', async () => {
    const many = await drive(new GenNode('n', async function* () {
      yield 1;
      yield 2;
    }));
    expect(many.ctx?.output).toBe(2);
    const none = await drive(new GenNode('n', async function* () {}));
    expect(none.ctx?.output).toBeUndefined();
    expect(none.events).toEqual([]);
  });

  test('ノードの中から、別のノードを動かせる。道は「親.子」', async () => {
    const inner = new FnNode('inner', (_ctx, input) => `inner(${input})`);
    const outer = new FnNode('outer', async (ctx, input) => `outer[${(await ctx.runNode(inner, input)).output}]`);
    const { events, ctx } = await drive(outer, 'x');
    expect(ctx?.output).toBe('outer[inner(x)]');
    expect(events.map((e) => e.nodeInfo?.path)).toEqual(['outer.inner', 'outer']);
  });

  test('nodeName と runId を渡せる', async () => {
    const channel = new AsyncQueue<Event>();
    void drain(channel);
    const child = await createRoot(channel).runNode(new FnNode('n', () => 1), undefined, { nodeName: 'other', runId: '7' });
    expect(child).toMatchObject({ nodePath: 'other', runId: '7' });
  });

  test('出来事を、受け取る側が処理し終えるまで、ノードは次へ進まない', async () => {
    const log: string[] = [];
    const node = new GenNode('n', async function* () {
      log.push('出す 1');
      yield 1;
      log.push('出す 2');
      yield 2;
      log.push('終わり');
    });
    const channel = new AsyncQueue<Event>();
    const settle = createRoot(channel).runNode(node).then(() => channel.close());
    for await (const event of channel) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      log.push(`処理 ${event.output}`);
    }
    await settle;
    expect(log).toEqual(['出す 1', '処理 1', '出す 2', '処理 2', '終わり']);
  });

  test('partial の出来事は、待たない', async () => {
    const log: string[] = [];
    const node = new GenNode('n', async function* () {
      yield createEvent({ partial: true });
      log.push('先へ進んだ');
    });
    const channel = new AsyncQueue<Event>();
    await createRoot(channel).runNode(node); // だれも受け取っていないのに、終わる
    expect(log).toEqual(['先へ進んだ']);
    channel.close();
    expect(await drain(channel)).toHaveLength(1);
  });

  test('ctx.state に書くと、session.state と、箱の stateDelta の両方に入る', async () => {
    const ic = createIc();
    const { ctx } = await drive(new FnNode('writer', (c) => void c.state.set('counter', 7)), undefined, ic);
    expect(ctx?.actions.stateDelta).toEqual({ counter: 7 });
    expect(ic.session.state).toEqual({ counter: 7 });
  });
});

describe('終わり方', () => {
  test('印（longRunningToolIds）の付いた出来事を出すと、その id が箱に残る（重なりは 1 つ）', async () => {
    const node = new GenNode('ask', async function* () {
      yield createEvent({ longRunningToolIds: ['a', 'b'] });
      yield createEvent({ longRunningToolIds: ['b'] });
    });
    const { ctx, thrown } = await drive(node);
    expect(thrown).toBeUndefined();
    expect(ctx?.interruptIds).toEqual(['a', 'b']);
  });

  test('投げたら、同じものを投げる。それまでの出来事は、もう流れている', async () => {
    const boom = new Error('boom');
    const { events, ctx, thrown } = await drive(new GenNode('n', async function* () {
      yield '途中';
      throw boom;
    }));
    expect(thrown).toBe(boom);
    expect(ctx).toBeUndefined();
    expect(events.map((e) => e.output)).toEqual(['途中']);
  });

  test('エラーの出来事を出して、何も残さなければ、投げたのと同じ', async () => {
    const { events, thrown } = await drive(new FnNode('shop', () => createEvent({ errorCode: '401', errorMessage: '入れない' })));
    expect(isNodeReportedError(thrown)).toBe(true);
    expect((thrown as NodeReportedError).message).toBe("Node 'shop' failed: 401: 入れない");
    expect((thrown as NodeReportedError).code).toBe('401');
    expect(events).toHaveLength(1);
  });

  test.each([
    ['出力', () => createEvent({ output: 0 })],
    ['札', () => createEvent({ route: false })],
    ['待っている id', () => createEvent({ longRunningToolIds: ['a'] })],
  ])('エラーの出来事を出しても、%s があれば、立ち直ったと見なす', async (_title, second) => {
    const { thrown } = await drive(new GenNode('n', async function* () {
      yield createEvent({ errorCode: '503' });
      yield second();
    }));
    expect(thrown).toBeUndefined();
  });

  test('NodeReportedError は、番号が無ければ、文だけ', () => {
    expect(new NodeReportedError({ nodeName: 'n', errorMessage: 'だめ' }).message).toBe("Node 'n' failed: だめ");
  });
});

describe('時間切れ（timeout）と中止', () => {
  test('時間を過ぎたら NodeTimeoutError。その後の出来事は流れず、ctx.abortSignal で知らせる', async () => {
    let signal: AbortSignal | undefined;
    let cleaned = false;
    const slow = new GenNode(
      'slow',
      async function* (ctx) {
        signal = ctx.abortSignal;
        try {
          yield 'early';
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 500);
            ctx.abortSignal?.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
          });
          yield 'late';
        } finally {
          cleaned = true;
        }
      },
      { timeout: 0.02 },
    );
    const { events, thrown } = await drive(slow);
    expect(isNodeTimeoutError(thrown)).toBe(true);
    expect((thrown as NodeTimeoutError).message).toBe("Node 'slow' timed out after 0.02 seconds.");
    expect(events.map((e) => e.output)).toEqual(['early']);
    expect(signal?.aborted).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(cleaned).toBe(true);
  });

  test('間に合えば、ふつうに終わる', async () => {
    const { ctx, thrown } = await drive(new FnNode('quick', () => 'ok', { timeout: 5 }));
    expect(thrown).toBeUndefined();
    expect(ctx?.output).toBe('ok');
    expect(ctx?.abortSignal).toBeUndefined();
  });

  test('timeout のあるノードを外から止めると、時間切れではなく中止', async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 10);
    const node = new FnNode('slow', () => new Promise((resolve) => setTimeout(resolve, 300)), { timeout: 10 });
    const { thrown } = await drive(node, undefined, createIc({}, controller.signal));
    expect(isInvocationAbortedError(thrown)).toBe(true);
    expect((thrown as Error).message).toContain("node 'slow'");
  });

  test('timeout の無いノードには、外の合図をそのまま見せるだけ。力ずくでは止めない', async () => {
    const controller = new AbortController();
    let seen: AbortSignal | undefined;
    const node = new FnNode('n', (ctx) => {
      seen = ctx.abortSignal;
      controller.abort();
      return '最後まで動いた';
    });
    const { ctx } = await drive(node, undefined, createIc({}, controller.signal));
    expect(seen).toBe(controller.signal);
    expect(ctx?.output).toBe('最後まで動いた');
    expect(ctx?.abortSignal).toBeUndefined();
  });
});

describe('状態（status）を書くのは、呼ぶ側', () => {
  const runWith = async (node: BaseNode) => {
    const channel = new AsyncQueue<Event>();
    void drain(channel);
    const nodeState = createNodeState({ status: NodeStatus.RUNNING, attemptCount: 3 });
    const child = await executeChildNode({ parent: createRoot(channel), node, input: 'x', nodeState }).catch(() => undefined);
    return { nodeState, child };
  };

  test.each([
    ['うまくいった', new FnNode('n', () => 'ok')],
    ['待っている', new FnNode('n', () => createEvent({ longRunningToolIds: ['a'] }))],
    ['投げた', new FnNode('n', () => { throw new Error('boom'); })],
  ])('%s: 動かす係は、渡された控えの status に触らない', async (_title, node) => {
    expect((await runWith(node)).nodeState.status).toBe(NodeStatus.RUNNING);
  });

  test('何回目かは、控えから箱に写す', async () => {
    expect((await runWith(new FnNode('n', () => 'ok'))).child?.attemptCount).toBe(3);
  });
});

describe('Session にしまってから、続きへ進む', () => {
  test('受け取る側が appendEvent すると、ノードの次の行では、もう session.events にある', async () => {
    const service = new InMemorySessionService();
    const session = await service.createSession({ appName: 'app', userId: 'u', sessionId: 's1' });
    const counts: number[] = [];
    const node = new GenNode('n', async function* (ctx) {
      yield 1;
      counts.push(ctx.session.events.length);
      yield 2;
      counts.push(ctx.session.events.length);
    });
    const channel = new AsyncQueue<Event>();
    const settle = createRoot(channel, new InvocationContext({ invocationId: 'inv-1', session })).runNode(node).then(() => channel.close());
    for await (const event of channel) {
      await service.appendEvent({ session, event });
    }
    await settle;
    expect(counts).toEqual([1, 2]);
    const stored = await service.getSession({ appName: 'app', userId: 'u', sessionId: 's1' });
    expect(stored?.events.map((e) => [e.output, e.nodeInfo?.path])).toEqual([[1, 'n'], [2, 'n']]);
  });
});

describe('実行例（npm run ep30）', () => {
  const run = async (...args: string[]) =>
    (await promisify(execFile)('node', ['examples/ep30.ts', ...args], { cwd: new URL('..', import.meta.url) })).stdout;

  test.each([
    ['done', 'COMPLETED'],
    ['wait', 'WAITING'],
    ['throw', 'FAILED'],
    ['report', 'FAILED'],
    ['recover', 'COMPLETED'],
    ['slow', 'FAILED'],
  ])('%s: 最後の状態は %s', async (mode, last) => {
    const statuses = [...(await run(mode)).matchAll(/^状態: (\w+)/gm)].map((m) => m[1]);
    expect(statuses).toEqual(['INACTIVE', 'RUNNING', last]);
  });
});
