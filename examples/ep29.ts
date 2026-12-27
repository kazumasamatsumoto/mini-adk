// 第 29 回の実行例: ワークフローとは何か。次に動く係を、モデルに任せる流れと、自分で決める流れ。
// 実行: npm run ep29 -- <場合>
//   delegate … モデルに任せる流れ。受付のモデルが、次の係の名前を書く。モデルは台本で、わざと規則を破る
//   delegate claude … 同じことを、手元の claude コマンドのモデルで（claude を 2〜4 回起動する）
//   graph … 自分で決める流れ。辺の列から作ったグラフの、ノード・辺・終わり
//   next … 「このノードが、この札を出したら、次はどこか」を引く
//   paths … 入口から終わりまでの道を、全部書き出す
//   check … つなぎ方のおかしいグラフを、作ってみる
//   loop … 戻る辺のあるグラフ
// graph から後ろは、グラフを作って、表を引くだけ。ノードの中身は、1 つも動かしていない（動かす係は第 30 回）。札は、ここに書いた台本。
import { z } from 'zod';
import {
  BaseNode,
  ClaudeCliLlm,
  DEFAULT_ROUTE,
  FunctionTool,
  InMemoryRunner,
  LlmAgent,
  LogLevel,
  ScriptedLlm,
  createGraphFromEdgeItems,
  setLogLevel,
} from '../src/index.ts';
import type { BaseLlm, EdgeItem, Event, Graph, LlmResponse } from '../src/index.ts';

const [mode = 'graph', option] = process.argv.slice(2);

/** 名前だけのノード。中身は、まだ動かせない */
class Step extends BaseNode {
  // eslint-disable-next-line require-yield
  protected async *runImpl(): AsyncGenerator<never, void, void> {
    throw new Error('ノードを動かす係は、まだ無い（第 30 回）');
  }
}

const intake = new Step({ name: 'intake', description: '申請を受け付ける' });
const check = new Step({ name: 'check', description: '金額を見る' });
const approve = new Step({ name: 'approve', description: '課長に聞く' });
const order = new Step({ name: 'order', description: '注文する' });
const notify = new Step({ name: 'notify', description: '断りを伝える' });

/** 買い物の流れ。これが全部 */
const edges: EdgeItem[] = [
  ['START', intake, check],
  [check, { under: order, [DEFAULT_ROUTE]: approve }],
  [approve, { yes: order, no: notify }],
];

const list = (names: Iterable<string>) => [...names].join(', ') || '（なし。ここで止まる）';

/** 入口から、行き止まりまでの道を全部たどる（輪の無いグラフだけ） */
function pathsFrom(graph: Graph, name: string): string[][] {
  const nexts = [...new Set(graph.edges.filter((e) => e.fromNode.name === name).map((e) => e.toNode.name))];
  if (nexts.length === 0) {
    return [[name]];
  }
  return nexts.flatMap((next) => pathsFrom(graph, next).map((path) => [name, ...path]));
}

if (mode === 'delegate') {
  await delegate(option === 'claude');
}

if (mode === 'graph') {
  const graph = createGraphFromEdgeItems(edges);
  console.log(`ノード（${graph.nodes.length} 個）: ${list(graph.nodes.map((node) => node.name))}`);
  console.log(`辺（${graph.edges.length} 本）:`);
  for (const edge of graph.edges) {
    console.log(`  ${edge.fromNode.name.padEnd(9)} → ${edge.toNode.name.padEnd(8)} 札: ${edge.route ?? '（なし。いつも通る）'}`);
  }
  console.log(`終わりのノード: ${list(graph.terminalNodeNames)}`);
}

if (mode === 'next') {
  setLogLevel(LogLevel.DEBUG);
  const graph = createGraphFromEdgeItems(edges);
  const ask = (name: string, route?: string) => {
    const nexts = graph.getNextPendingNodes(name, route);
    console.log(`${name.padEnd(7)} の札が ${(route ?? 'なし').padEnd(8)} → 次は ${list(nexts)}`);
  };
  ask('intake');
  ask('check', 'under');
  ask('check', 'over');
  ask('approve', 'yes');
  ask('approve', 'no');
  ask('approve', 'YES');
}

if (mode === 'paths') {
  const paths = pathsFrom(createGraphFromEdgeItems(edges), '__START__');
  paths.forEach((path, i) => console.log(`道 ${i + 1}: ${path.join(' → ')}`));
  const toOrder = paths.filter((path) => path.includes('order'));
  console.log(`order に着く道: ${toOrder.length} 本。そのうち check を通る道: ${toOrder.filter((path) => path.includes('check')).length} 本`);
}

if (mode === 'check') {
  const cases: [string, EdgeItem[]][] = [
    ['つなぎ忘れ', [['START', intake, order], [approve, notify]]],
    ['名前の重なり', [['START', intake, new Step({ name: 'intake' })]]],
    ['出口の無い輪', [['START', intake, check], [check, intake]]],
  ];
  for (const [title, bad] of cases) {
    try {
      createGraphFromEdgeItems(bad);
      console.log(`${title}: 作れた`);
    } catch (e) {
      console.log(`${title}: ${(e as Error).message}`);
    }
  }
}

if (mode === 'loop') {
  // 断られたら、受付からやり直す。札の付いた辺なので、輪があってもよい
  const graph = createGraphFromEdgeItems([
    ['START', intake, check],
    [check, { under: order, [DEFAULT_ROUTE]: approve }],
    [approve, { yes: order, no: intake }],
  ]);
  console.log(`approve の札が no  → 次は ${list(graph.getNextPendingNodes('approve', 'no'))}`);
  console.log(`approve の札が yes → 次は ${list(graph.getNextPendingNodes('approve', 'yes'))}`);
  console.log(`終わりのノード: ${list(graph.terminalNodeNames)}`);
}

/** モデルに任せる流れ。受付のモデルが、transfer_to_agent で次の係を選ぶ */
async function delegate(useClaude: boolean): Promise<void> {
  let llmCalls = 0;
  const say = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
  const call = (name: string, args: Record<string, unknown>): LlmResponse => ({
    content: { role: 'model', parts: [{ functionCall: { name, args } }] },
  });
  const model = (...responses: LlmResponse[]): BaseLlm =>
    useClaude ? new ClaudeCliLlm({ model: 'haiku' }) : new ScriptedLlm({ responses });
  const beforeModelCallback = () => {
    llmCalls++;
    return undefined;
  };

  const orders: string[] = [];
  const orderTool = new FunctionTool({
    name: 'place_order',
    description: '店に注文する',
    parameters: z.object({ item: z.string().describe('買う物') }),
    execute: ({ item }) => {
      orders.push(item);
      return { status: '注文した' };
    },
  });
  const orderer = new LlmAgent({
    name: 'orderer',
    description: '店に注文する係',
    instruction: '頼まれた物を place_order で 1 回だけ注文し、結果を 1 文で伝える。',
    model: model(call('place_order', { item: '椅子' }), say('椅子を注文しました。')),
    tools: [orderTool],
    beforeModelCallback,
  });
  const approver = new LlmAgent({
    name: 'approver',
    description: '課長に承認を頼む係',
    instruction: '「課長に承認を頼みます。」とだけ答える。',
    model: model(say('課長に承認を頼みます。')),
    beforeModelCallback,
  });
  const reception = new LlmAgent({
    name: 'reception',
    description: '買い物の受付',
    instruction: '買い物の受付。1 万円を超える買い物は、必ず approver に渡す。それ以外は orderer に渡す。',
    model: model(call('transfer_to_agent', { agent_name: 'orderer' })),
    subAgents: [orderer, approver],
    beforeModelCallback,
  });

  const runner = new InMemoryRunner({ agent: reception, appName: 'shop_app' });
  await runner.sessionService.createSession({ appName: 'shop_app', userId: 'u1', sessionId: 's1' });
  const question = '3 万円の椅子を買ってください';
  console.log(`user: ${question}`);
  const newMessage = { role: 'user', parts: [{ text: question }] };
  for await (const event of runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage })) {
    console.log(`${event.author}: ${describe(event)}`);
  }
  console.log(`注文: ${orders.length} 件　モデルを呼んだ回数: ${llmCalls}`);
}

function describe(event: Event): string {
  if (event.errorCode) {
    return `エラー ${event.errorCode}: ${event.errorMessage}`;
  }
  return (event.content?.parts ?? [])
    .map((part) => {
      if (part.functionCall) return `呼び出し ${part.functionCall.name} ${JSON.stringify(part.functionCall.args)}`;
      if (part.functionResponse) return `結果 ${JSON.stringify(part.functionResponse.response)}`;
      return `「${part.text}」`;
    })
    .join(' ');
}
