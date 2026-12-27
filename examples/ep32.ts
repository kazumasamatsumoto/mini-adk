// 第 32 回の実行例: 枝分かれと合流。3 つの店に、同時に値段を聞き、そろってから比べる。
// 実行: npm run ep32 -- <場合>
//   naive … 並べて、そのまま次へつなぐ　join … 間に JoinNode を置く
//   route 25000・route 40000 … 札で、進む先を選ぶ　skip … 前の 1 つが別の道へ行ったときの合流
//   branch … 出来事に付く、枝の名前
//   worker … 1 つのノードを、列の数だけ動かす　pool … 同時に動かす数を変える
//   agents … エージェントを並べる。枝を分けるとき、分けないとき　fail … 1 つが失敗したとき
// 本物では Runner に渡すが、mini-adk の Runner はまだ Workflow を受け取れないので、下の run が代わりをする。
// 値段も、かかる時間も、説明のための例。エージェントのモデルは、台本どおりに答える偽物。どこにも送っていない。
import {
  AsyncQueue,
  DEFAULT_ROUTE,
  InMemorySessionService,
  InvocationContext,
  JoinNode,
  LlmAgent,
  NodeContext,
  ParallelWorker,
  ScriptedLlm,
  Workflow,
  createEvent,
  node,
} from '../src/index.ts';
import type { BaseNode, Event } from '../src/index.ts';

const [mode = 'join', arg] = process.argv.slice(2);

const json = (value: unknown) => JSON.stringify(value) ?? 'undefined';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let startedAt = 0;
/** 始めてからの時間（測った値）を付けて、1 行出す */
const log = (text: string) => console.log(`${String(Math.round(performance.now() - startedAt)).padStart(4)}ms  ${text}`);

/** 店に値段を聞く。ms だけ待たせる */
function shop(name: string, price: number, ms: number) {
  return node(
    async () => {
      log(`${name} に聞く`);
      await sleep(ms);
      log(`${name} の答え ${price}`);
      return price;
    },
    { name },
  );
}

const shopA = shop('shopA', 32000, 300);
const shopB = shop('shopB', 30000, 100);
const shopC = shop('shopC', 35000, 200);

/** 値段を比べる */
function compare(_ctx: NodeContext, prices: Record<string, number>) {
  log(`比べる ${json(prices)}`);
  return Object.entries(prices).sort((a, b) => a[1] - b[1])[0]?.[0];
}

const join = new JoinNode({ name: 'join' });

/** 受け取る側。ノードかワークフローを 1 つ動かし、出来事を Session にしまい、出力を返す */
async function run(target: BaseNode, input: unknown, onEvent: (event: Event) => void = () => {}): Promise<unknown> {
  const sessionService = new InMemorySessionService();
  const session = await sessionService.createSession({ appName: 'shop_app', userId: 'u1' });
  const invocationContext = new InvocationContext({ invocationId: 'e-1', session });
  const channel = new AsyncQueue<Event>();
  const root = new NodeContext({ invocationContext, channel, nodePath: '', runId: 'root' });
  startedAt = performance.now();
  const settle = root.runNode(target, input).finally(() => channel.close());
  settle.catch(() => {});
  for await (const event of channel) {
    await sessionService.appendEvent({ session, event });
    onEvent(event);
  }
  return (await settle).output;
}

if (mode === 'naive') {
  const wf = new Workflow({ name: 'buy', edges: [['START', [shopA, shopB, shopC], compare]] });
  console.log(`出力 ${json(await run(wf, '椅子'))}`);
}

if (mode === 'join') {
  const wf = new Workflow({ name: 'buy', edges: [['START', [shopA, shopB, shopC], join, compare]] });
  console.log(`出力 ${json(await run(wf, '椅子'))}`);
}

if (mode === 'route') {
  function check(_ctx: NodeContext, price: number) {
    return createEvent({ output: price, route: price >= 30000 ? 'over' : 'ok' });
  }
  const approve = node((_ctx, price) => `課長に聞く ${price}`, { name: 'approve' });
  const order = node((_ctx, price) => `注文する ${price}`, { name: 'order' });
  const wf = new Workflow({
    name: 'buy',
    edges: [['START', check, { over: approve, [DEFAULT_ROUTE]: order }]],
  });
  console.log(`出力 ${json(await run(wf, Number(arg)))}`);
}

if (mode === 'skip') {
  const soldOut = node(() => createEvent({ route: 'none' }), { name: 'shopD' });
  const report = node(() => log('shopD は品切れ'), { name: 'report' });
  const wf = new Workflow({
    name: 'buy',
    edges: [
      ['START', [shopB, soldOut]],
      [soldOut, { price: join, none: report }],
      [shopB, join, compare],
    ],
  });
  console.log(`出力 ${json(await run(wf, '椅子'))}`);
}

if (mode === 'branch') {
  const memo = node((_ctx, price: number) => price, { name: 'memo' });
  const wf = new Workflow({
    name: 'buy',
    edges: [
      ['START', [shopA, shopB]],
      [shopA, memo, join],
      [shopB, join, compare],
    ],
  });
  await run(wf, '椅子', ({ nodeInfo, branch }) => {
    log(`  出来事 [${nodeInfo?.path}] 枝=${branch ?? '（なし）'}`);
  });
}

/** 1 つの品の値段を調べる。品ごとに、かかる時間が違う */
async function price(ctx: NodeContext, item: string) {
  log(`${ctx.runId} 番 ${item} 始める`);
  await sleep(item === '椅子' ? 300 : 100);
  log(`${ctx.runId} 番 ${item} 終わる`);
  return `${item}の値段`;
}

if (mode === 'worker') {
  const wf = new Workflow({ name: 'buy', edges: [['START', new ParallelWorker(price)]] });
  console.log(`出力 ${json(await run(wf, ['椅子', '机', '棚']))}`);
}

if (mode === 'pool') {
  const slow = node(() => sleep(100), { name: 'slow' });
  const items = Array.from({ length: 16 }, (_, i) => i);
  for (const maxParallelWorkers of [1, 4, undefined, Infinity]) {
    await run(new ParallelWorker(slow, { maxParallelWorkers }), items);
    log(`16 個、同時に ${maxParallelWorkers ?? '（省く）'}`);
  }
}

if (mode === 'agents') {
  const writer = new LlmAgent({
    name: 'writer',
    model: new ScriptedLlm({ responses: Array(4).fill({ content: { role: 'model', parts: [{ text: '紹介文です。' }] } }) }),
    beforeModelCallback: ({ context, request }) => {
      const texts = request.contents.map((c) => c.parts?.[0]?.text);
      console.log(`  枝=${context.invocationContext.branch ?? '（なし）'}  モデルに届いた: ${json(texts)}`);
      return undefined;
    },
  });
  const items = ['椅子', '机'];

  console.log('ParallelWorker（枝を分ける）');
  await run(new ParallelWorker(writer), items);

  console.log('Promise.all だけ（枝を分けない）');
  async function all(ctx: NodeContext) {
    await Promise.all(items.map((item) => ctx.runNode(writer, item)));
  }
  await run(node(all), items);
}

if (mode === 'fail') {
  const broken = node(
    async () => {
      await sleep(100);
      log('shopE が失敗');
      throw new Error('shopE につながらない');
    },
    { name: 'shopE' },
  );
  const patient = node(
    async (ctx: NodeContext) => {
      log('shopF に聞く');
      ctx.abortSignal!.addEventListener('abort', () => log('shopF に、止める合図'));
      await sleep(300);
      log('shopF は、最後まで動いた');
      return 1;
    },
    { name: 'shopF' },
  );
  const wf = new Workflow({ name: 'buy', edges: [['START', [broken, patient], join, compare]] });
  await run(wf, '椅子').catch((e: Error) => log(`投げられた: ${e.message}`));
}
