// 第 31 回の実行例: 関数をノードにする。エージェントをノードとして動かす。
// 実行: npm run ep31 -- <場合>
//   graph … 辺の列に書いた関数とエージェントが、何になるか
//   chain … 関数 → エージェント → 関数。前の出力が、次のどこに入るか　claude … 同じものを、手元の claude コマンドで（1 回起動する）
//   returns … 関数が返すものと、できる出来事　state … ctx.state に書いたものが、どの出来事に載るか
//   session … エージェントへの入力が、いつ会話にあるか　history … 前の会話を読むか、読まないか
//   team … LlmAgent でないエージェントを、ノードにすると　child … ノードの中から、関数とエージェントを動かす　schema … 入力の形を確かめる
// ノードを順に進めるのは、本物では Workflow。mini-adk にはまだ無いので、下の runInOrder が、一本道だけ代わりをする。
// claude のほかは、台本どおりに答える偽物のモデル。注文は、説明のための例。
import { z } from 'zod';
import {
  AsyncQueue,
  ClaudeCliLlm,
  InMemorySessionService,
  InvocationContext,
  LlmAgent,
  NodeContext,
  ScriptedLlm,
  SequentialAgent,
  createEvent,
  createGraphFromEdgeItems,
  node,
} from '../src/index.ts';
import type { Event, Graph, LlmAgentConfig, LlmRequest } from '../src/index.ts';

const [mode = 'chain'] = process.argv.slice(2);

type Order = { item: string; price: number; count: number };
const order: Order = { item: '椅子', price: 30000, count: 2 };
const json = (value: unknown) => JSON.stringify(value) ?? 'undefined';

/** 合計を出す。ふつうの関数 */
function total(_ctx: NodeContext, order: Order) {
  return { item: order.item, total: order.price * order.count };
}

const model = mode === 'claude' ? new ClaudeCliLlm({ model: 'haiku' }) : new ScriptedLlm({ responses: [say('椅子のご注文、ありがとうございます。')] });

/** お礼の文を書くエージェント */
const writer = new LlmAgent({
  name: 'writer',
  model,
  instruction: '注文の内容を受け取り、家具の店からのお礼を、1 文だけで書く。',
  beforeModelCallback: ({ request }) => showRequest(request),
});

/** 店の名前を付ける。ふつうの関数 */
function sign(_ctx: NodeContext, text: string) {
  return `${text} ― 椅子の店`;
}

/** 本物では Workflow の仕事。一本道のグラフを、順に動かす */
async function runInOrder(root: NodeContext, graph: Graph, input: unknown): Promise<void> {
  let [name] = graph.getNextPendingNodes('__START__', null);
  while (name) {
    const next = graph.nodes.find((n) => n.name === name)!;
    console.log(`${name.padEnd(7)} 入力 ${json(input)}`);
    const childCtx = await root.runNode(next, input);
    console.log(`        出力 ${json(childCtx.output)}`);
    input = childCtx.output;
    [name] = graph.getNextPendingNodes(name, childCtx.route);
  }
}

const sessionService = new InMemorySessionService();
const session = await sessionService.createSession({ appName: 'shop_app', userId: 'u1', sessionId: 's1' });
const invocationContext = new InvocationContext({ invocationId: 'e-1', session });

/** 受け取る側。通り道から 1 つずつ取り出し、Session にしまう */
async function drive(start: (root: NodeContext) => Promise<unknown>, onEvent: (event: Event) => void = () => {}): Promise<void> {
  const channel = new AsyncQueue<Event>();
  const root = new NodeContext({ invocationContext, channel, nodePath: '', runId: 'root' });
  const settle = start(root).finally(() => channel.close());
  for await (const event of channel) {
    await sessionService.appendEvent({ session, event });
    onEvent(event);
  }
  await settle;
}

if (mode === 'graph') {
  const graph = createGraphFromEdgeItems([['START', total, writer, sign]]);
  for (const { name, constructor } of graph.nodes) {
    console.log(`${name.padEnd(10)} ${constructor.name}`);
  }
  console.log(`writer は、渡したものと同じ: ${graph.nodes[2] === writer}`);
}

if (mode === 'chain' || mode === 'claude') {
  const graph = createGraphFromEdgeItems([['START', total, writer, sign]]);
  await drive((root) => runInOrder(root, graph, order));
}

if (mode === 'returns') {
  const cases = {
    値: () => ({ total: 60000 }),
    約束: async () => 60000,
    出来事: () => createEvent({ output: 60000, route: 'over' }),
    Content: () => ({ role: 'model', parts: [{ text: '60000 円です' }] }),
    なし: () => undefined,
    yield2回: function* () {
      yield '計算中';
      yield 60000;
    },
  };
  for (const [name, handler] of Object.entries(cases)) {
    const texts: unknown[] = [];
    await drive(
      async (root) => {
        const { output, route } = await root.runNode(node(handler, { name }));
        console.log(`${name}: 箱の output=${json(output)}${route ? ` route=${route}` : ''}`);
      },
      (event) => texts.push(event.content?.parts?.[0]?.text ?? '（中身なし）'),
    );
    console.log(`    出来事 ${texts.length} 個 ${texts.join(' / ')}`.trimEnd());
  }
}

if (mode === 'state') {
  await drive(
    (root) =>
      root.runNode(async function* count(ctx: NodeContext) {
        ctx.state.set('items', 1);
        yield '1 つ目';
        yield '2 つ目';
        ctx.state.set('done', true);
      }),
    ({ output, actions }) => console.log(`出来事 output=${json(output)} stateDelta=${json(actions.stateDelta)}`),
  );
  const stored = await sessionService.getSession({ appName: 'shop_app', userId: 'u1', sessionId: 's1' });
  console.log(`しまってある state: ${json(stored!.state)}`);
}

if (mode === 'session') {
  const authors = () => json(session.events.map((event) => event.author));
  const agent = scripted({ beforeModelCallback: () => console.log(`モデルを呼ぶ前: ${authors()}`) });
  await drive(async (root) => {
    console.log(`動かす前      : ${authors()}`);
    await root.runNode(agent, { item: '椅子', total: 60000 });
    console.log(`終わった後    : ${authors()}`);
  });
}

if (mode === 'history') {
  await sessionService.appendEvent({ session, event: createEvent({ author: 'user', content: { role: 'user', parts: [{ text: '机は、もう買いました' }] } }) });
  for (const includeContents of [undefined, 'default'] as const) {
    console.log(`includeContents: ${includeContents ?? '（書かない）'}`);
    await drive((root) => root.runNode(scripted({ includeContents, beforeModelCallback: ({ request }) => showRequest(request) }), '椅子を 2 つ'));
    // 次の場合のために、今の答えを消しておく
    session.events.pop();
  }
}

if (mode === 'team') {
  const team = new SequentialAgent({ name: 'team', subAgents: [writer] });
  await drive(async (root) => {
    const { output } = await root.runNode(team, order);
    console.log(`team の output=${json(output)}`);
  }, printEvent);
}

if (mode === 'child') {
  async function buy(ctx: NodeContext, order: Order) {
    const sum = await ctx.runNode(total, order);
    const thanks = await ctx.runNode(writer, sum.output);
    return sign(ctx, String(thanks.output));
  }
  await drive((root) => root.runNode(buy, order), printEvent);
}

if (mode === 'schema') {
  const checked = node(total, { inputSchema: z.object({ item: z.string(), price: z.number(), count: z.number() }) });
  for (const input of [order, { ...order, price: '高い' }]) {
    await drive(async (root) => {
      const { output } = await root.runNode(checked, input);
      console.log(`output=${json(output)}`);
    }).catch((error: Error) => console.log(`${error.name}: ${error.message.replace(/\s+/g, ' ')}`));
  }
}

function say(text: string) {
  return { content: { role: 'model', parts: [{ text }] } };
}

function scripted(config: Partial<LlmAgentConfig>): LlmAgent {
  return new LlmAgent({ name: 'writer', model: new ScriptedLlm({ responses: [say('ありがとうございます。')] }), ...config });
}

function showRequest(request: LlmRequest): void {
  console.log(`  モデルに届いた contents: ${json(request.contents)}`);
}

function printEvent(event: Event): void {
  console.log(`  出来事 [${event.nodeInfo?.path}] ${event.content?.parts?.[0]?.text} output=${json(event.output)}`);
}
