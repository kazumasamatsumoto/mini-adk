import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import {
  AsyncQueue,
  BaseAgent,
  BaseNode,
  FunctionNode,
  FunctionTool,
  InMemorySessionService,
  InvocationContext,
  LlmAgent,
  NodeContext,
  ScriptedLlm,
  SequentialAgent,
  createEvent,
  createGraphFromEdgeItems,
  createSession,
  node,
} from '../src/index.ts';
import type { Event, LlmAgentConfig, LlmResponse, NodeLike, RunNodeOptions } from '../src/index.ts';
import { getCurrentTurnContents } from '../src/agents/processors/content_processor_utils.ts';
import { isNodeSchemaValidationError } from '../src/workflow/errors.ts';
import { buildNode, isNodeLike } from '../src/workflow/utils/workflow_graph_utils.ts';

// 第 31 回「関数をノードにする・エージェントをノードとして動かす」。
// 本物は adk-js/core/src/workflow/nodes/function_node.ts・node_builders.ts・run_llm_agent_as_node.ts と、
// agents/base_agent.ts・llm_agent.ts の runImpl、workflow/utils/workflow_graph_utils.ts の buildNode。
// 確かめる中身は、本物のテスト core/test/workflow/function_node_test.ts・node_builders_test.ts・agent_as_node_test.ts・
// agent_node_contents_test.ts・schema_validation_test.ts の同じ場合に合わせた（認証・道具のノード・task モードは無い）。

const createIc = (state: Record<string, unknown> = {}) =>
  new InvocationContext({ invocationId: 'inv-1', session: createSession({ id: 's1', appName: 'app', userId: 'u', state }) });

/** ノードを 1 つ動かし、流れた出来事と、返った箱か、投げられたものを集める。出来事は Session にも足す（Runner の代わり） */
async function drive(nodeLike: Exclude<NodeLike, 'START'>, input?: unknown, ic = createIc(), options?: RunNodeOptions) {
  const channel = new AsyncQueue<Event>();
  const root = new NodeContext({ invocationContext: ic, channel, nodePath: '', runId: 'root' });
  const events: Event[] = [];
  let ctx: NodeContext | undefined;
  const settle = root.runNode(nodeLike, input, options).then(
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
      if (!event.partial) {
        ic.session.events.push(event);
      }
    }
  } catch (err) {
    thrown = err;
  }
  await settle;
  return { events, ctx, thrown };
}

const reply = (text: string, rest: Partial<LlmResponse> = {}): LlmResponse => ({ content: { role: 'model', parts: [{ text }] }, ...rest });
const agentOf = (responses: (LlmResponse | LlmResponse[])[], config: Partial<LlmAgentConfig> = {}) => {
  const model = new ScriptedLlm({ responses });
  return { model, agent: new LlmAgent({ name: 'writer', model, instruction: '答える', ...config }) };
};
const textsOf = (model: ScriptedLlm, i = 0) => model.requests[i]!.contents.map((c) => `${c.role}: ${c.parts?.map((p) => p.text).join('|')}`);

describe('関数を、ノードに直す（buildNode・node）', () => {
  test('名前のある関数は、その名前の FunctionNode になる', () => {
    function greet() {}
    const built = buildNode(greet);
    expect(built).toBeInstanceOf(FunctionNode);
    expect(built.name).toBe('greet');
  });

  test('名前の無い関数は、名前を渡せば直せる。渡さなければ投げる', () => {
    const anonymous = () => () => {};
    expect(node(anonymous(), { name: 'anon' }).name).toBe('anon');
    expect(() => node(anonymous())).toThrow(/no name/);
  });

  test('ノードとエージェントは、同じものを返す（包まない）', () => {
    const built = node(() => {}, { name: 'x' });
    const { agent } = agentOf([]);
    expect(node(built)).toBe(built);
    expect(node(agent)).toBe(agent);
  });

  test('関数・ノード・エージェント・START は直せる。ほかは直せない', () => {
    expect(isNodeLike(() => {})).toBe(true);
    expect(isNodeLike(agentOf([]).agent)).toBe(true);
    expect(isNodeLike('START')).toBe(true);
    expect(isNodeLike({ not: 'a node' })).toBe(false);
    expect(isNodeLike(42)).toBe(false);
    expect(() => buildNode(42 as never)).toThrow('unsupported node-like value of type number');
  });

  test('設定を上書きすると、もとは変えずに、写しを返す', () => {
    const built = node(function a() {}, { timeout: 1 });
    const copy = node(built, { name: ' b ', timeout: 5 });
    expect([built.name, built.timeout]).toEqual(['a', 1]);
    expect([copy.name, copy.timeout]).toEqual(['b', 5]);
    expect(copy).toBeInstanceOf(FunctionNode);
    expect(() => node(built, { name: '  ' })).toThrow('non-empty');
  });

  test('写しも、同じ関数を動かす', async () => {
    const copy = node(node(function a() { return 'x'; }), { name: 'b' });
    const { ctx, events } = await drive(copy);
    expect(ctx!.output).toBe('x');
    expect(events[0]!.nodeInfo?.path).toBe('b');
  });

  test('辺の列に、関数とエージェントをそのまま書ける。同じ関数を 2 回書いても、ノードは 1 つ', () => {
    function first() {}
    function last() {}
    const { agent } = agentOf([]);
    const graph = createGraphFromEdgeItems([
      ['START', first, agent],
      [agent, { ok: last, ng: first }],
    ]);
    expect(graph.nodes.map((n) => n.name)).toEqual(['__START__', 'first', 'writer', 'last']);
    expect(graph.nodes[2]).toBe(agent);
  });

  test('中身が関数でなければ投げる', () => {
    expect(() => new FunctionNode('f', 'x' as never)).toThrow(TypeError);
  });
});

describe('FunctionNode: 入力と出力', () => {
  test('1 つ目の引数は箱、2 つ目の引数が入力', async () => {
    const seen: unknown[] = [];
    await drive(function f(ctx: NodeContext, input: number) {
      seen.push(ctx instanceof NodeContext, ctx.nodePath, input);
    }, 3);
    expect(seen).toEqual([true, 'f', 3]);
  });

  test('return した値が、出力になる。約束（Promise）なら待つ', async () => {
    const double = async (_c: NodeContext, n: number) => n * 2;
    const { events, ctx } = await drive(double, 3);
    expect(ctx!.output).toBe(6);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ author: 'double', output: 6, content: { role: 'model', parts: [{ text: '6' }] } });
  });

  test.each([
    ['ふつうの generator', function* gen() { yield 'a'; yield 'b'; }],
    ['async の generator', async function* gen() { yield 'a'; yield 'b'; }],
  ])('%s は、出すたびに 1 つの出来事。出力は最後のもの', async (_name, gen) => {
    const { events, ctx } = await drive(gen);
    expect(events.map((e) => e.output)).toEqual(['a', 'b']);
    expect(ctx!.output).toBe('b');
  });

  test('配列は、1 つの値として扱う（1 つずつに、ばらさない）', async () => {
    const { events, ctx } = await drive(function list() { return ['a', 'b']; });
    expect(events).toHaveLength(1);
    expect(ctx!.output).toEqual(['a', 'b']);
  });

  test('Content は、出来事の中身になる。出力には入らない', async () => {
    const { events, ctx } = await drive(function c() { return { role: 'model', parts: [{ text: 'hi' }] }; });
    expect(events[0]!.content?.parts?.[0]?.text).toBe('hi');
    expect(events[0]!.output).toBeUndefined();
    expect(ctx!.output).toBeUndefined();
  });

  test('出来事は、そのまま流れる。output と route が、箱に入る', async () => {
    const { events, ctx } = await drive(function e() { return createEvent({ output: 'x', route: 'ok' }); });
    expect([ctx!.output, ctx!.route]).toEqual(['x', 'ok']);
    expect(events[0]!.content).toBeUndefined();
  });

  test.each([null, undefined])('%s なら、出来事は無い', async (value) => {
    const { events, ctx } = await drive(function nothing() { return value; });
    expect(events).toEqual([]);
    expect(ctx!.output).toBeUndefined();
  });

  test('関数が投げれば、ノードの失敗', async () => {
    const { thrown } = await drive(function bad() { throw new Error('だめ'); });
    expect((thrown as Error).message).toBe('だめ');
  });
});

describe('FunctionNode: ctx.state に書いたもの', () => {
  test('次の出来事に、1 回だけ載る', async () => {
    const { events } = await drive(function* w(ctx: NodeContext) {
      ctx.state.set('k', 1);
      yield 'a';
      yield 'b';
      ctx.state.set('k', 2);
      yield 'c';
    });
    expect(events.map((e) => e.actions.stateDelta)).toEqual([{ k: 1 }, {}, { k: 2 }]);
  });

  test('何も返さなくても、書いたものがあれば、中身の無い出来事で運ぶ', async () => {
    const { events, ctx } = await drive(function w(ctx: NodeContext) { ctx.state.set('k', 1); });
    expect(events).toHaveLength(1);
    expect(events[0]!.content).toBeUndefined();
    expect(events[0]!.actions.stateDelta).toEqual({ k: 1 });
    expect(ctx!.output).toBeUndefined();
  });

  test('最後の値を出した後に書いたものも、運ぶ', async () => {
    const { events, ctx } = await drive(function* w(ctx: NodeContext) {
      yield 'a';
      ctx.state.set('late', true);
    });
    expect(events.map((e) => e.actions.stateDelta)).toEqual([{}, { late: true }]);
    expect(ctx!.output).toBe('a');
  });

  test('出来事に自分で書いた変更が、ctx.state より優先。箱からも、その値が読める', async () => {
    let read: unknown;
    const { events } = await drive(function* w(ctx: NodeContext) {
      ctx.state.set('k', 'ctx');
      yield createEvent({ output: 'x', actions: { stateDelta: { k: 'event', other: 1 } } });
      read = ctx.state.get('k');
    });
    expect(events).toHaveLength(1);
    expect(events[0]!.actions.stateDelta).toEqual({ k: 'event', other: 1 });
    expect(read).toBe('event');
  });

  test('__proto__ という名前でも、ただの項目として運ぶ', async () => {
    const { events } = await drive(function p(ctx: NodeContext) { ctx.state.set('__proto__', { polluted: true }); });
    const delta = events[0]!.actions.stateDelta;
    expect(Object.hasOwn(delta, '__proto__')).toBe(true);
    expect('polluted' in {}).toBe(false);
  });

  test('同じノードを 2 回動かしても、前の回の控えを引きずらない', async () => {
    const w = node(function w(ctx: NodeContext) { ctx.state.set('k', 1); });
    const first = await drive(w);
    const second = await drive(w);
    expect([first, second].map((r) => r.events[0]!.actions.stateDelta)).toEqual([{ k: 1 }, { k: 1 }]);
  });
});

describe('入力と出力の形（inputSchema・outputSchema）', () => {
  const order = z.object({ price: z.number(), count: z.number().default(1) });

  test('合えば、直した値が入る（既定の値も）', async () => {
    const total = node((_c: NodeContext, o: z.infer<typeof order>) => o.price * o.count, { name: 'total', inputSchema: order });
    expect((await drive(total, { price: 5 })).ctx!.output).toBe(5);
  });

  test('入力が合わなければ、関数を動かさずに投げる', async () => {
    let ran = false;
    const total = node(() => { ran = true; }, { name: 'total', inputSchema: order });
    const { thrown } = await drive(total, { price: '高い' });
    expect(isNodeSchemaValidationError(thrown)).toBe(true);
    expect((thrown as Error).message).toContain("Node 'total' input does not match its inputSchema");
    expect(ran).toBe(false);
  });

  test('出力が合わなければ、流さずに投げる。出来事の output も確かめる', async () => {
    for (const bad of [() => 'x', () => createEvent({ output: 'x' })]) {
      const { thrown, events } = await drive(node(bad, { name: 'n', outputSchema: z.number() }));
      expect((thrown as Error).message).toContain("Node 'n' output does not match its outputSchema");
      expect(events).toEqual([]);
    }
  });

  test('Content は、確かめずに通す', async () => {
    const content = { role: 'user', parts: [{ text: 'hi' }] };
    const n = node((_c: NodeContext, input: unknown) => createEvent({ output: input }), { name: 'n', inputSchema: order, outputSchema: order });
    expect((await drive(n, content)).ctx!.output).toEqual(content);
  });

  test('継いだだけのノードでも、値の出力を確かめる', async () => {
    class N extends BaseNode {
      protected async *runImpl() { yield 'x'; }
    }
    expect((await drive(new N({ name: 'n', outputSchema: z.number() }))).thrown).toBeInstanceOf(Error);
  });
});

describe('LlmAgent を、ノードとして動かす', () => {
  test('エージェントは、ノード', () => {
    const { agent } = agentOf([], { timeout: 5 });
    expect(agent).toBeInstanceOf(BaseNode);
    expect(agent.timeout).toBe(5);
  });

  test('入力が user の発言になり、最後の文章が出力になる', async () => {
    const { agent, model } = agentOf([reply('ありがとう')]);
    const { events, ctx } = await drive(agent, '椅子を 2 つ');
    expect(textsOf(model)).toEqual(['user: 椅子を 2 つ']);
    expect(ctx!.output).toBe('ありがとう');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ author: 'writer', output: 'ありがとう', nodeInfo: { path: 'writer', messageAsOutput: true } });
  });

  test('文字でない入力は、JSON の文字にする。Content は、役だけを user にする', async () => {
    const { agent, model } = agentOf([reply('a'), reply('b')]);
    await drive(agent, { total: 60000 });
    await drive(agent, { role: 'model', parts: [{ text: 'そのまま' }] });
    expect(textsOf(model, 0)).toEqual(['user: {"total":60000}']);
    expect(textsOf(model, 1)).toEqual(['user: そのまま']);
  });

  test('入力は、動いている間だけ Session にあり、終わると消える。しまう係にも残らない', async () => {
    const service = new InMemorySessionService();
    const session = await service.createSession({ appName: 'app', userId: 'u', sessionId: 's1' });
    const ic = new InvocationContext({ invocationId: 'inv-1', session });
    let during: string[] = [];
    const { agent } = agentOf([reply('答え')], {
      beforeModelCallback: ({ context }) => { during = context.session.events.map((e) => `${e.author}`); },
    });
    const channel = new AsyncQueue<Event>();
    const root = new NodeContext({ invocationContext: ic, channel, nodePath: '', runId: 'root' });
    const settle = root.runNode(agent, '入力').finally(() => channel.close());
    for await (const event of channel) {
      await service.appendEvent({ session, event });
    }
    await settle;
    expect(during).toEqual(['user']);
    expect(session.events.map((e) => e.author)).toEqual(['writer']);
    const stored = await service.getSession({ appName: 'app', userId: 'u', sessionId: 's1' });
    expect(stored!.events.map((e) => e.author)).toEqual(['writer']);
  });

  test('途中で投げても、入力は消える', async () => {
    const ic = createIc();
    const { agent } = agentOf([], {
      beforeModelCallback: () => { throw new Error('だめ'); },
    });
    await drive(agent, '入力', ic);
    expect(ic.session.events.filter((e) => e.author === 'user')).toEqual([]);
  });

  test.each([null, undefined])('入力が %s なら、発言は足さない', async (input) => {
    const { agent, model } = agentOf([reply('a')]);
    await drive(agent, input);
    expect(model.requests[0]!.contents).toEqual([]);
  });

  test('前の会話も、前のノードの発言も読まない。読むのは入力だけ', async () => {
    const ic = createIc();
    ic.session.events.push(createEvent({ author: 'user', content: { role: 'user', parts: [{ text: '昔の質問' }] } }));
    ic.session.events.push(createEvent({ author: 'total', content: { role: 'model', parts: [{ text: '60000' }] } }));
    const { agent, model } = agentOf([reply('a')]);
    await drive(agent, '入力', ic);
    expect(textsOf(model)).toEqual(['user: 入力']);
    expect(agent.includeContents).toBe('none');
  });

  test("includeContents: 'default' と自分で書けば、会話も読む", async () => {
    const ic = createIc();
    ic.session.events.push(createEvent({ author: 'user', content: { role: 'user', parts: [{ text: '昔の質問' }] } }));
    const { agent, model } = agentOf([reply('a')], { includeContents: 'default' });
    await drive(agent, '入力', ic);
    expect(textsOf(model)).toEqual(['user: 昔の質問', 'user: 入力']);
    expect(agent.includeContents).toBe('default');
  });

  test('道具を使うときも、出力になるのは最後の文章だけ', async () => {
    const stock = new FunctionTool({ name: 'stock', description: '在庫', execute: () => ({ count: 3 }) });
    const { agent, model } = agentOf(
      [{ content: { role: 'model', parts: [{ functionCall: { name: 'stock', args: {} } }] } }, reply('3 つあります')],
      { tools: [stock] },
    );
    const { events, ctx } = await drive(agent, '在庫は？');
    expect(events.map((e) => e.output)).toEqual([undefined, undefined, '3 つあります']);
    expect(ctx!.output).toBe('3 つあります');
    // 2 回目の依頼にも、入力と、自分の呼び出しと、その結果が入る
    expect(model.requests[1]!.contents).toHaveLength(3);
  });

  test('細切れ（partial）は、出力にしない。考えた過程（thought）も外す', async () => {
    const { agent } = agentOf([
      [reply('あり', { partial: true }), { content: { role: 'model', parts: [{ text: '考え中', thought: true }, { text: 'ありがとう' }] } }],
    ]);
    const { events, ctx } = await drive(agent, 'x');
    expect(events[0]!.output).toBeUndefined();
    expect(ctx!.output).toBe('ありがとう');
  });

  test('空の返事は、空の文字が出力になる（undefined ではない）', async () => {
    const { agent } = agentOf([reply('')]);
    expect((await drive(agent, 'x')).ctx!.output).toBe('');
  });

  test('outputSchema があれば、JSON を値に直して、形を確かめる', async () => {
    const outputSchema = z.object({ ok: z.boolean() });
    expect((await drive(agentOf([reply('{"ok":true}')], { outputSchema }).agent, 'x')).ctx!.output).toEqual({ ok: true });
    expect(isNodeSchemaValidationError((await drive(agentOf([reply('はい')], { outputSchema }).agent, 'x')).thrown)).toBe(true);
  });

  test('outputKey の値も、出来事に載る', async () => {
    const { agent } = agentOf([reply('ありがとう')], { outputKey: 'thanks' });
    const { events } = await drive(agent, 'x');
    expect(events[0]!.actions.stateDelta).toEqual({ thanks: 'ありがとう' });
  });

  test('じかに動かしたとき（runAsync）は、出力も入力も無い。今までどおり', async () => {
    const { agent } = agentOf([reply('ありがとう')]);
    const events: Event[] = [];
    for await (const event of agent.runAsync({ newMessage: { role: 'user', parts: [{ text: 'x' }] } })) {
      events.push(event);
    }
    expect(events.map((e) => e.output)).toEqual([undefined]);
    expect(agent.includeContents).toBe('default');
  });
});

describe('LlmAgent でないエージェントを、ノードとして動かす', () => {
  test('入力は渡らず、出力も無い。会話を読んで動くだけ', async () => {
    let seen: Event[] | undefined;
    class Quiet extends BaseAgent {
      protected async *runAsyncImpl(ctx: InvocationContext) {
        seen = [...ctx.session.events];
        yield createEvent({ author: this.name, content: { role: 'model', parts: [{ text: '返事' }] } });
      }
    }
    const { events, ctx } = await drive(new Quiet({ name: 'quiet' }), '読まれない');
    expect(seen).toEqual([]);
    expect(events).toHaveLength(1);
    expect(ctx!.output).toBeUndefined();
  });

  test('SequentialAgent も、同じ。中の LlmAgent は、ノードとしては動かない', async () => {
    const { agent, model } = agentOf([reply('答え')]);
    const { events, ctx } = await drive(new SequentialAgent({ name: 'team', subAgents: [agent] }), '入力');
    expect(model.requests[0]!.contents).toEqual([]);
    expect(events[0]!.nodeInfo?.path).toBe('team');
    expect(ctx!.output).toBeUndefined();
  });
});

describe('ctx.runNode に、関数やエージェントをそのまま渡す', () => {
  test('出力を受け取って、次に渡せる', async () => {
    const { agent, model } = agentOf([reply('ありがとう')]);
    const total = (_c: NodeContext, n: number) => n * 2;
    const { events, ctx } = await drive(async function buy(ctx: NodeContext, price: number) {
      const sum = await ctx.runNode(total, price);
      const said = await ctx.runNode(agent, sum.output);
      return `${said.output}（${sum.output} 円）`;
    }, 30000);
    expect(textsOf(model)).toEqual(['user: 60000']);
    expect(ctx!.output).toBe('ありがとう（60000 円）');
    expect(events.map((e) => e.nodeInfo?.path)).toEqual(['buy.total', 'buy.writer', 'buy']);
  });
});

describe('getCurrentTurnContents', () => {
  const said = (author: string, text: string) => createEvent({ author, content: { role: author === 'user' ? 'user' : 'model', parts: [{ text }] } });

  test('最後の user の発言から後ろだけ', () => {
    const contents = getCurrentTurnContents([said('user', '1'), said('me', '2'), said('user', '3'), said('me', '4')], 'me');
    expect(contents.map((c) => c.parts?.[0]?.text)).toEqual(['3', '4']);
  });

  test('ほかの係の発言も、始まりになる。中身の無い出来事は、始まりにならない', () => {
    const contents = getCurrentTurnContents([said('user', '1'), said('other', '2'), createEvent({ author: 'other' })], 'me');
    expect(contents).toHaveLength(1);
    expect(contents[0]!.parts?.[1]?.text).toBe('[other] said: 2');
  });

  test('始まりが無ければ、空', () => {
    expect(getCurrentTurnContents([said('me', '1')], 'me')).toEqual([]);
  });
});

describe('実行例', () => {
  const run = async (...args: string[]) => (await promisify(execFile)(process.execPath, ['examples/ep31.ts', ...args])).stdout;

  test('関数 → エージェント → 関数と、出力が次の入力になる', async () => {
    const out = await run('chain');
    expect(out).toContain('total   入力 {"item":"椅子","price":30000,"count":2}');
    expect(out).toContain('writer  入力 {"item":"椅子","total":60000}');
    expect(out).toContain('モデルに届いた contents: [{"role":"user","parts":[{"text":"{\\"item\\":\\"椅子\\",\\"total\\":60000}"}]}]');
  }, 60_000);

  test('ほかの場合も、最後まで動く', async () => {
    for (const mode of ['graph', 'returns', 'state', 'session', 'history', 'team', 'child', 'schema']) {
      expect((await run(mode)).length).toBeGreaterThan(0);
    }
  }, 60_000);
});
