// 第 30 回の実行例: ノードを動かす係。1 つのノードが始まって終わるまで、状態はどう変わるか。
// 実行: npm run ep30 -- <場合>
//   done … うまく終わる　wait … 人に聞いて待つ　throw … 途中で投げる
//   report … 投げずに、エラーの出来事を出して終わる　recover … エラーの出来事を出したあと、答えも出す
//   slow … 決めた時間（timeout）を過ぎる
//   value … ノードが出した値が、どんな出来事になるか
//   order … 出来事を 1 つ出してから、次の行へ進むまで
//   child … ノードの中から、別のノードを動かす
// 状態の控え（NodeState）を書くのは、本物では Workflow。mini-adk にはまだ無いので、下の runOneNode が、ノード 1 つ分だけ代わりをする。
// モデルは呼ばない。金額・在庫・課長は、説明のための例。
import {
  AsyncQueue,
  BaseNode,
  InMemorySessionService,
  InvocationContext,
  NodeContext,
  NodeStatus,
  createEvent,
  createNodeState,
  executeChildNode,
} from '../src/index.ts';
import type { Event, NodeState } from '../src/index.ts';

const [mode = 'done'] = process.argv.slice(2);

type Request = { item: string; price: number };
const say = (text: string) => ({ role: 'model', parts: [{ text }] });

/** 金額を見る。途中の知らせを 1 つ出し、最後に、答えと札を出す */
class Check extends BaseNode<Request> {
  protected async *runImpl(_ctx: NodeContext, input: Request) {
    yield createEvent({ content: say('金額を見ています') });
    yield createEvent({ output: input, route: input.price > 10000 ? 'over' : 'under' });
  }
}

/** 課長に聞く。待っている頼みの id を付けて、終わる */
class Approve extends BaseNode<Request> {
  protected async *runImpl(_ctx: NodeContext, input: Request) {
    yield createEvent({ content: say(`${input.item}を買ってよいですか`), longRunningToolIds: ['ask-1'] });
  }
}

/** 在庫を調べる。how で、終わり方を変える */
class Stock extends BaseNode<Request> {
  how = 'throw';
  protected async *runImpl(ctx: NodeContext) {
    yield createEvent({ content: say('在庫を調べています') });
    if (this.how === 'throw') {
      throw new Error('在庫のサーバーにつながらない');
    }
    if (this.how === 'slow') {
      await answerOrAbort(3000, ctx.abortSignal);
    } else {
      yield createEvent({ errorCode: '503', errorMessage: '在庫のサーバーが混んでいる' });
    }
    if (this.how === 'recover') {
      yield { stock: 3, from: '昨日の控え' };
    }
  }
}

/** ms だけ待つ。止める合図が来たら、そこでやめる */
function answerOrAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
  });
}

const sessionService = new InMemorySessionService();
const session = await sessionService.createSession({ appName: 'shop_app', userId: 'u1', sessionId: 's1' });
const invocationContext = new InvocationContext({ invocationId: 'e-1', session });

/** 本物では Workflow の仕事。状態の控えを書くのは、ここだけ */
async function runOneNode(ctx: NodeContext, node: BaseNode, input: unknown): Promise<void> {
  const state = createNodeState();
  show(state);
  state.input = input;
  state.status = NodeStatus.RUNNING;
  show(state);

  let childCtx: NodeContext;
  try {
    childCtx = await executeChildNode({ parent: ctx, node, input, nodeState: state });
  } catch (error) {
    state.status = NodeStatus.FAILED;
    show(state, String(error));
    return;
  }

  if (childCtx.interruptIds.length > 0) {
    state.status = NodeStatus.WAITING;
    state.interrupts = [...childCtx.interruptIds];
  } else {
    state.status = NodeStatus.COMPLETED;
  }
  show(state, `箱 ${JSON.stringify(pick(childCtx))}`);
}

/** 受け取る側。通り道から 1 つずつ取り出し、Session にしまって、書く */
async function drive(start: (root: NodeContext) => Promise<void>, onEvent = printEvent): Promise<void> {
  const channel = new AsyncQueue<Event>();
  const root = new NodeContext({ invocationContext, channel, nodePath: '', runId: 'root' });
  const settle = start(root).finally(() => channel.close());
  for await (const event of channel) {
    await sessionService.appendEvent({ session, event });
    onEvent(event);
  }
  await settle;
}

const input: Request = { item: '椅子', price: 30000 };

if (mode === 'done') {
  await drive((root) => runOneNode(root, new Check({ name: 'check' }), input));
}

if (mode === 'wait') {
  await drive((root) => runOneNode(root, new Approve({ name: 'approve' }), input));
}

if (['throw', 'report', 'recover', 'slow'].includes(mode)) {
  const stock = new Stock({ name: 'stock', timeout: mode === 'slow' ? 0.5 : undefined });
  stock.how = mode;
  await drive((root) => runOneNode(root, stock, input));
}

if (mode === 'value') {
  /** 値を、そのまま出す */
  class Total extends BaseNode<Request> {
    protected async *runImpl(_ctx: NodeContext, input: Request) {
      yield { total: input.price * 2 };
    }
  }
  await drive(
    async (root) => void (await root.runNode(new Total({ name: 'total' }), input)),
    ({ author, invocationId, nodeInfo, output, content }) => {
      console.log(JSON.stringify({ author, invocationId, nodeInfo, output, content }, null, 2));
    },
  );
}

if (mode === 'order') {
  class Two extends BaseNode {
    protected async *runImpl(ctx: NodeContext) {
      for (const name of ['1 つ目', '2 つ目']) {
        console.log(`ノード    : ${name}を出す`);
        yield createEvent({ content: say(name) });
        console.log(`ノード    : 次の行。Session には ${ctx.session.events.length} 個`);
      }
    }
  }
  await drive(
    async (root) => void (await root.runNode(new Two({ name: 'two' }))),
    (event) => console.log(`受け取る側: ${event.content?.parts?.[0]?.text}を、しまった`),
  );
}

if (mode === 'child') {
  class Buy extends BaseNode<Request> {
    protected async *runImpl(ctx: NodeContext, input: Request) {
      const checked = await ctx.runNode(new Check({ name: 'check' }), input);
      yield `札は ${checked.route}`;
    }
  }
  await drive((root) => runOneNode(root, new Buy({ name: 'buy' }), input));
}

function show(state: NodeState, note = ''): void {
  const name = Object.entries(NodeStatus).find(([, value]) => value === state.status)![0];
  console.log(`状態: ${name.padEnd(9)} ${note}`.trimEnd());
}

function pick({ output, route, interruptIds }: NodeContext) {
  return { output, route, interruptIds };
}

function printEvent(event: Event): void {
  const said = event.errorCode ? `エラー ${event.errorCode} ${event.errorMessage}` : event.content?.parts?.[0]?.text;
  const rest = [
    event.output !== undefined && `output=${JSON.stringify(event.output)}`,
    event.route !== undefined && `route=${event.route}`,
    event.longRunningToolIds?.length && `longRunningToolIds=${event.longRunningToolIds}`,
  ].filter(Boolean);
  console.log(`  出来事 [${event.nodeInfo?.path}] ${[said, ...rest].filter(Boolean).join(' ')}`);
}
