// 第 34 回の実行例: 止まった所から戻す。見積もりを作り、課長に聞いて、注文する。注文の窓口は、混んでいて失敗することがある。
// 実行: npm run ep34 -- <場合>
//   resume … 返事で続きを動かす（見積もりは、もう動かない）　table … 会話から組み立て直した控え　two … 2 か所で聞く
//   loop … 書き直しを頼む（同じノードが 2 回動く）　quiet … 何も返さないノード
//   retry … 失敗したノードだけをやり直す　filter … やり直さない失敗　giveup … 使い切ったあとの、次の質問
//   event … 失敗する前に流した出来事　both … 返事のあとで失敗する
// 課長と部長の返事と、窓口の失敗は、どれも下に書いた台本。本当に人を待ってはいない。モデルは呼ばない。注文は、どこにも送っていない。
import {
  InMemoryRunner,
  RequestInput,
  Workflow,
  createEvent,
  createRequestInputResponse,
  node,
  reconstructNodeRuns,
} from '../src/index.ts';
import type { BaseNode, Content, EdgeItem, NodeContext, RetryConfig } from '../src/index.ts';

const [mode = 'resume'] = process.argv.slice(2);
const json = (value: unknown) => JSON.stringify(value) ?? 'undefined';

/** 見積もりは、作るのに手間がかかる。2 回は動かしたくない */
function quote(_ctx: NodeContext, item: string) {
  console.log(`  [quote]  ${item} の見積もりを作る`);
  return `${item} 40000 円`;
}

const person = (name: string, role: string): BaseNode =>
  node(
    (_ctx, input) => {
      console.log(`  ${`[${name}]`.padEnd(8)} ${role}に聞く`);
      return new RequestInput({ message: `${input}。よいですか？` });
    },
    { name },
  );
const ask = person('ask', '課長');

function order(_ctx: NodeContext, reply: string) {
  console.log(`  [order]  注文する（返事は ${reply}）`);
  return '注文した';
}

class BusyError extends Error {}
class SoldOutError extends Error {}

/** はじめの fails 回だけ失敗する窓口。何回目かと、はじめの挑戦からの時間を書く */
function shop(fails: number, retryConfig: RetryConfig, makeError = () => new BusyError('窓口が混んでいる')): BaseNode {
  let calls = 0;
  let startedAt = 0;
  return node(
    (ctx: NodeContext, _reply: unknown) => {
      startedAt = ctx.attemptCount === 1 ? performance.now() : startedAt;
      const seconds = ((performance.now() - startedAt) / 1000).toFixed(1);
      const failed = ++calls <= fails;
      console.log(`  [order]  ${ctx.attemptCount} 回目の挑戦（${seconds} 秒後） … ${failed ? '失敗' : '成功'}`);
      if (failed) {
        throw makeError();
      }
      return '注文した';
    },
    { name: 'order', retryConfig },
  );
}

/** 会話を 1 つ作り、発言を渡しては、止まるか終わるまで動かす */
async function start(...edges: EdgeItem[]) {
  const runner = new InMemoryRunner({ agent: new Workflow({ name: 'purchase', edges }) });
  const key = { appName: runner.appName, userId: 'u1' };
  const { id: sessionId } = await runner.sessionService.createSession(key);

  /** 発言を 1 つ渡す。止まったら、頼みの id を返す */
  async function send(newMessage: Content): Promise<string> {
    let interruptId = '';
    let output: unknown;
    try {
      for await (const event of runner.runAsync({ userId: 'u1', sessionId, newMessage })) {
        interruptId = event.content?.parts?.[0]?.functionCall?.id ?? interruptId;
        output = event.output;
      }
      console.log(interruptId ? '■ ここで止まった' : `■ 終わり。出力 ${json(output)}`);
    } catch (e) {
      console.log(`✘ 投げられた: ${(e as Error).constructor.name}: ${(e as Error).message}`);
    }
    return interruptId;
  }

  /** 会話の出来事だけから、控えを組み立て直して見せる */
  async function table() {
    const { events } = (await runner.sessionService.getSession({ ...key, sessionId }))!;
    console.log(`  会話の出来事 ${events.length} 個から、組み立て直した控え`);
    for (const [name, { output, route, input, interruptIds, resolvedResponses }] of reconstructNodeRuns(events, 'purchase@1')) {
      const waiting = interruptIds.size > 0 ? `頼み ${interruptIds.size} つ・返事 ${json([...resolvedResponses.values()])}・入力 ${json(input)}` : '';
      console.log(`    ${name.padEnd(9)} ${[output && `出力 ${json(output)}`, route && `札 ${route}`, waiting].filter(Boolean).join('・')}`);
    }
  }
  /** 会話に残った、user でない出来事の文章 */
  async function texts() {
    const { events } = (await runner.sessionService.getSession({ ...key, sessionId }))!;
    console.log(`  会話に残った文章 ${json(events.filter((event) => event.author !== 'user').map((event) => event.content?.parts?.[0]?.text))}`);
  }
  return { send, table, texts };
}

function question(text: string): Content {
  console.log(`▶ 質問「${text}」を渡す`);
  return { role: 'user', parts: [{ text }] };
}

/** 台本の返事を、頼みの id に付けて渡す */
function answer(interruptId: string, result: string): Content {
  console.log(`▶ 返事「${result}」を渡す`);
  return { role: 'user', parts: [createRequestInputResponse(interruptId, { result })] };
}

if (mode === 'resume') {
  const { send } = await start(['START', quote, ask, order]);
  const id = await send(question('椅子'));
  await send(answer(id, 'はい'));
}

if (mode === 'table') {
  const { send, table } = await start(['START', quote, ask, order]);
  const id = await send(question('椅子'));
  await table();
  await send(answer(id, 'はい'));
  await table();
}

if (mode === 'two') {
  const { send } = await start(['START', quote, ask, person('ask2', '部長'), order]);
  const first = await send(question('椅子'));
  const second = await send(answer(first, '課長は、よい'));
  await send(answer(second, '部長も、よい'));
}

if (mode === 'loop') {
  let drafts = 0;
  const draft = node(
    (_ctx, input) => {
      console.log(`  [draft]  下書き ${++drafts} を書く（入力 ${input}）`);
      return `下書き ${drafts}`;
    },
    { name: 'draft' },
  );
  const check = node((_ctx, reply) => createEvent({ output: reply, route: reply === 'よい' ? 'ok' : 'again' }), { name: 'check' });
  const done = node(() => '送った', { name: 'done' });
  const { send, table } = await start(['START', draft, ask, check, { again: draft, ok: done }]);
  const first = await send(question('お知らせ'));
  const second = await send(answer(first, 'もっと短く'));
  await table();
  await send(answer(second, 'よい'));
}

if (mode === 'quiet') {
  const quiet = node(() => console.log('  [quiet]  記録を書いた。何も返さない'), { name: 'quiet' });
  const says = node(() => (console.log('  [says]   記録を書いた。「済み」を返す'), '済み'), { name: 'says' });
  const { send } = await start(['START', quiet, says, ask, order]);
  const id = await send(question('椅子'));
  await send(answer(id, 'はい'));
}

/** 0.2 秒から始めて、失敗するたびに 2 倍待つ。3 回まで */
const retryConfig: RetryConfig = { maxAttempts: 3, initialDelay: 0.2, backoffFactor: 2, jitter: 0 };

if (mode === 'retry') {
  const { send } = await start(['START', quote, shop(2, retryConfig)]);
  await send(question('椅子'));
}

if (mode === 'filter') {
  const onlyBusy = { ...retryConfig, exceptions: [BusyError] };
  const { send } = await start(['START', quote, shop(1, onlyBusy, () => new SoldOutError('売り切れ'))]);
  await send(question('椅子'));
}

if (mode === 'giveup') {
  const { send } = await start(['START', quote, shop(3, retryConfig)]);
  await send(question('椅子'));
  await send(question('椅子'));
}

if (mode === 'event') {
  let sent = 0;
  async function* notify() {
    sent += 1;
    yield createEvent({ content: { role: 'model', parts: [{ text: '注文します' }] } });
    console.log(`  [notify] ${sent} 回目の挑戦 … ${sent === 1 ? '失敗' : '成功'}`);
    if (sent === 1) {
      throw new BusyError('そのあとで失敗');
    }
    yield '注文した';
  }
  const { send, texts } = await start(['START', node(notify, { retryConfig })]);
  await send(question('椅子'));
  await texts();
}

if (mode === 'both') {
  const { send } = await start(['START', quote, ask, shop(2, retryConfig)]);
  const id = await send(question('椅子'));
  await send(answer(id, 'はい'));
}
