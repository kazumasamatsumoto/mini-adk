// 第 33 回の実行例: 人の確認を挟む。見積もりを作り、課長に聞いて、返事で注文するかを決める。
// 実行: npm run ep33 -- <場合>
//   stop … 頼みを出して、止まる所まで　yes・no … 返事を渡して、続きを動かす　session … 会話に残ったもの
//   rerun … 聞いたノード自身が、返事を読む（rerunOnResume）　two … 2 か所で聞く
//   shape … 頼んだ形と違う返事　wrong … 知らない id への返事と、2 回目の返事
// 課長と部長の返事は、どれも下に書いた台本。本当に人を待ってはいない。モデルは呼ばない。注文は、どこにも送っていない。
import { z } from 'zod';
import {
  DEFAULT_ROUTE,
  InMemoryRunner,
  RequestInput,
  Workflow,
  createEvent,
  createRequestInputResponse,
  node,
} from '../src/index.ts';
import type { BaseNode, Content, NodeContext } from '../src/index.ts';

const [mode = 'yes'] = process.argv.slice(2);
const json = (value: unknown) => JSON.stringify(value) ?? 'undefined';

interface Quote {
  item: string;
  total: number;
}

function quote(_ctx: NodeContext, item: string): Quote {
  console.log(`  [quote]  ${item} の見積もりを作る`);
  return { item, total: 40000 };
}

/** 課長に聞く。返事を待つコードは、どこにも無い */
function ask(_ctx: NodeContext, input: Quote) {
  console.log('  [ask]    課長に聞く');
  return new RequestInput({
    message: `${input.item} ${input.total} 円。買ってよいですか？`,
    payload: input,
    responseSchema: z.object({ approved: z.boolean() }),
  });
}

/** 課長の返事が、入力に入ってくる */
function decide(_ctx: NodeContext, reply: { approved: boolean }) {
  console.log(`  [decide] 届いた入力 ${json(reply)}`);
  return createEvent({ route: reply.approved ? 'yes' : 'no' });
}

const order = node(() => '注文した', { name: 'order' });
const cancel = node(() => '見送った', { name: 'cancel' });

const purchase = () =>
  new Workflow({
    name: 'purchase',
    edges: [['START', quote, ask, decide, { yes: order, [DEFAULT_ROUTE]: cancel }]],
  });

/** 会話を 1 つ作り、発言を渡しては、止まるか終わるまで動かす */
async function start(workflow: Workflow) {
  const runner = new InMemoryRunner({ agent: workflow });
  const key = { appName: runner.appName, userId: 'u1' };
  const { id: sessionId } = await runner.sessionService.createSession(key);

  /** 発言を 1 つ渡す。止まったら、頼みの id を返す */
  async function send(newMessage: Content): Promise<string | undefined> {
    let interruptId: string | undefined;
    let output: unknown;
    for await (const event of runner.runAsync({ userId: 'u1', sessionId, newMessage })) {
      const call = event.content?.parts?.[0]?.functionCall;
      if (call) {
        interruptId = call.id;
        console.log(`  頼み     ${call.args?.['message']}`);
      }
      output = event.output;
    }
    console.log(interruptId ? '■ ここで止まった。runAsync は、もう終わっている' : `■ 終わり。出力 ${json(output)}`);
    return interruptId;
  }
  const events = async () => (await runner.sessionService.getSession({ ...key, sessionId }))!.events;
  return { send, events };
}

function question(text: string): Content {
  console.log(`▶ 質問「${text}」を渡す`);
  return { role: 'user', parts: [{ text }] };
}

/** 台本の返事を、頼みの id に付けて渡す */
function answer(interruptId: string, response: Record<string, unknown>): Content {
  console.log(`▶ 返事 ${json(response)} を渡す`);
  return { role: 'user', parts: [createRequestInputResponse(interruptId, response)] };
}

if (mode === 'stop') {
  const { send } = await start(purchase());
  await send(question('椅子'));
}

if (mode === 'yes' || mode === 'no') {
  const { send } = await start(purchase());
  const id = await send(question('椅子'));
  await send(answer(id!, { approved: mode === 'yes' }));
}

if (mode === 'session') {
  const { send, events } = await start(purchase());
  const id = await send(question('椅子'));
  await send(answer(id!, { approved: true }));
  const ids = [...new Set((await events()).map((event) => event.invocationId))];
  console.log(`会話に残った出来事（実行の id は ${ids.length} 種類）`);
  for (const { author, content, output, route, longRunningToolIds } of await events()) {
    const part = content?.parts?.[0];
    const what = part?.functionCall
      ? `頼み ${part.functionCall.name}（待ちの印 ${longRunningToolIds?.length} つ）`
      : part?.functionResponse
        ? `返事 ${json(part.functionResponse.response)}`
        : route
          ? `札 ${route}`
          : `${output === undefined ? '質問' : '出力'} ${part?.text}`;
    console.log(`  ${author!.padEnd(7)} ${what}`);
  }
}

if (mode === 'rerun') {
  /** 聞く・決めるを、1 つのノードで。返事が来ると、頭からもう 1 回動く */
  function review(ctx: NodeContext, input: Quote) {
    const reply = ctx.resumeInputs['review'];
    console.log(`  [review] resumeInputs にあるのは ${json(reply)}`);
    if (reply === undefined) {
      return new RequestInput({ interruptId: 'review', message: `${input.total} 円。よいですか？` });
    }
    return reply === 'はい' ? '注文した' : '見送った';
  }
  const reviewer = node(review, { rerunOnResume: true });
  const { send } = await start(new Workflow({ name: 'purchase', edges: [['START', quote, reviewer]] }));
  const id = await send(question('椅子'));
  await send(answer(id!, { result: 'はい' }));
}

if (mode === 'two') {
  const person = (name: string): BaseNode => node(() => new RequestInput({ message: `${name}さん、よいですか？` }), { name });
  const last = node((_ctx, reply) => `最後の返事は ${reply}`, { name: 'last' });
  const { send } = await start(new Workflow({ name: 'purchase', edges: [['START', person('課長'), person('部長'), last]] }));
  const first = await send(question('椅子'));
  const second = await send(answer(first!, { result: '課長は、よい' }));
  await send(answer(second!, { result: '部長も、よい' }));
}

const failed = (e: Error) => console.log(`✘ 投げられた: ${e.message}`);

if (mode === 'shape') {
  const { send } = await start(purchase());
  const id = await send(question('椅子'));
  await send(answer(id!, { answer: 'はい' })).catch(failed);
  await send(answer(id!, { approved: true }));
}

if (mode === 'wrong') {
  const { send } = await start(purchase());
  const id = await send(question('椅子'));
  await send(answer('no-such-id', { approved: true })).catch(failed);
  await send(answer(id!, { approved: true }));
  await send(answer(id!, { approved: false })).catch(failed);
}
