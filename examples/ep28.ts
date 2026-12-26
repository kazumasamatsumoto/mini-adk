// 第 28 回の実行例: 続きから動かす。止まった後に届いた課長の返事を、Session につなぎ、同じ会話を再開する。
// 実行: npm run ep28 -- <場合>
//   reply … 申請係 1 人。課長の返事を渡して、続きを動かす
//   model … reply と同じことをして、2 回目にモデルへ渡した会話を書く
//   text … 返事を、関数の返事ではなく、ただの文章で送る
//   team / team off … 申請係 → 発注係。off を付けると、Runner に resumabilityConfig を渡さない
//   session … team と同じことをして、Session に残った出来事を 1 つずつ書く
//   fresh … 止まった後で、エージェントも Runner も作り直す。同じなのは、Session をしまう係だけ
//   two … 2 つ頼んで、返事が 1 つずつ届く
//   twice … 終わった後に、同じ返事をもう一度渡す
//   wrong … 知らない id の返事を渡す
//   claude yes / claude no … 手元の claude コマンドのモデルで、team と同じことをする。yes は承認、no は却下（claude を 3〜4 回ずつ起動する）
// 課長の返事は、どれも、ここに書いてある台本。本当に人を待つことはしない。claude のほかのモデルも、台本どおりに答える偽物（ScriptedLlm）。
import { z } from 'zod';
import {
  ClaudeCliLlm,
  FunctionTool,
  InMemoryRunner,
  LlmAgent,
  LongRunningFunctionTool,
  Runner,
  ScriptedLlm,
  SequentialAgent,
  createResumabilityConfig,
  getFunctionCalls,
  getFunctionResponses,
} from '../src/index.ts';
import type { BaseAgent, BaseLlm, Content, Event, FunctionCall, LlmResponse } from '../src/index.ts';

const [mode = 'reply', option] = process.argv.slice(2);
const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const say = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
const call = (...functionCalls: FunctionCall[]): LlmResponse => ({
  content: { role: 'model', parts: functionCalls.map((functionCall) => ({ functionCall })) },
});

/** 課長の机に積まれた申請と、店に出した注文。どちらも配列に積むだけで、どこにも送らない */
const desk: string[] = [];
const orders: string[] = [];
const parameters = z.object({ item: z.string().describe('買う物'), yen: z.number().describe('金額（円）') });
const approvalTool = new LongRunningFunctionTool({
  name: 'request_approval',
  description: '買い物の承認を、課長に申請する',
  parameters,
  execute: ({ item, yen }) => {
    desk.push(`${item} ${yen}円`);
    return { status: '承認待ち', ticket: `A-${desk.length}` };
  },
});
const orderTool = new FunctionTool({
  name: 'place_order',
  description: '店に注文する',
  parameters,
  execute: ({ item, yen }) => {
    orders.push(`${item} ${yen}円`);
    return { status: '注文しました' };
  },
});

const args = { item: 'ノートパソコン', yen: 120000 };
const ask = (id: string, item = args.item) => ({ id, name: 'request_approval', args: { ...args, item } });
const order = call({ id: 'call-2', name: 'place_order', args });

const clerk = (model: BaseLlm) =>
  new LlmAgent({ name: 'applicant', model, tools: [approvalTool], instruction: '会社の申請係。買い物の承認を課長に頼み、結果を短く伝える。注文はしない。' });
/** 申請係 → 発注係 の順に回す */
const team = (first: BaseLlm, second: BaseLlm): BaseAgent =>
  new SequentialAgent({
    name: 'purchase',
    subAgents: [
      clerk(first),
      new LlmAgent({ name: 'buyer', model: second, tools: [orderTool], instruction: '会社の発注係。承認が下りていれば注文し、下りていなければ注文しない。短く答える。' }),
    ],
  });

/** 出来事 1 つを、1 行にする。係の進み具合だけの出来事は、その中身を書く */
function line(event: Event): string {
  const calls = getFunctionCalls(event).map((c) => `呼び出し ${c.name}（${c.id}）`);
  // 道具がその場で返したものは「結果」、user が後から送ったものは「返事」と書く
  const kind = event.author === 'user' ? '返事' : '結果';
  const results = getFunctionResponses(event).map((r) => `${kind}（${r.id}） ${JSON.stringify(r.response)}`);
  const texts = event.content?.parts?.flatMap((part) => (part.text ? [`「${part.text}」`] : [])) ?? [];
  const state = event.actions.agentState ? [`控え ${JSON.stringify(event.actions.agentState)}`] : [];
  const end = event.actions.endOfAgent ? ['終わった（endOfAgent）'] : [];
  return `${event.author}: ${[...calls, ...results, ...texts, ...state, ...end].join('  ')}`;
}

const key = { appName: 'office', userId: 'u1', sessionId: 's1' };
async function open(agent: BaseAgent, isResumable = true) {
  const runner = new InMemoryRunner({
    agent,
    appName: 'office',
    resumabilityConfig: createResumabilityConfig({ isResumable }),
  });
  await runner.sessionService.createSession(key);
  return runner;
}

/** 1 回動かす。流れた出来事を書き、答えを待っている呼び出し（印の付いたもの）を返す */
async function run(runner: Runner, newMessage: Content): Promise<FunctionCall[]> {
  const waiting: FunctionCall[] = [];
  for await (const event of runner.runAsync({ ...key, newMessage })) {
    console.log(line(event));
    waiting.push(...getFunctionCalls(event).filter((c) => event.longRunningToolIds?.includes(c.id!)));
  }
  return waiting;
}

/** 課長の返事を、関数の返事の形にする。id は、待っている呼び出しと同じもの */
function answer(waiting: FunctionCall, status: string): Content {
  const response = { status, by: '課長' };
  console.log(`-- この返事を渡した: ${waiting.id} ${JSON.stringify(response)}`);
  return { role: 'user', parts: [{ functionResponse: { id: waiting.id, name: waiting.name, response } }] };
}

const request = user('ノートパソコン 12 万円を買いたい');
const stopped = () => console.log('-- ここで止まった。runAsync は、もう終わっている');

if (mode === 'reply' || mode === 'model') {
  const model = new ScriptedLlm({ responses: [call(ask('call-1')), say('承認が下りました。')] });
  const runner = await open(clerk(model));
  const [waiting] = await run(runner, request);
  stopped();
  await run(runner, answer(waiting!, '承認'));
  if (mode === 'reply') console.log(`モデルを呼んだ回数: ${model.requests.length}`);
  else {
    console.log('-- 2 回目に、モデルへ渡した会話');
    for (const content of model.requests[1]!.contents) console.log(`${content.role}: ${JSON.stringify(content.parts)}`);
  }
}

if (mode === 'text') {
  const runner = await open(team(new ScriptedLlm({ responses: [call(ask('call-1')), call(ask('call-9'))] }), new ScriptedLlm({ responses: [order] })));
  await run(runner, request);
  stopped();
  console.log('-- 文章で送った: 「承認します」');
  await run(runner, user('承認します'));
  const { events } = (await runner.sessionService.getSession(key))!;
  console.log(`実行の id: ${new Set(events.map((event) => event.invocationId)).size} 種類  申請: ${desk.length} 件`);
}

if (mode === 'team' || mode === 'session') {
  // off では、止まらない。申請係が「申請中です。」と答えて、発注係へ進む
  const off = option === 'off';
  const first = [call(ask('call-1')), ...(off ? [say('申請中です。')] : []), say('承認が下りました。')];
  const runner = await open(team(new ScriptedLlm({ responses: first }), new ScriptedLlm({ responses: [order, say('注文しました。')] })), !off);
  const log = console.log;
  if (mode === 'session') console.log = () => {};
  const [waiting] = await run(runner, request);
  if (off) console.log(`-- 1 回目が終わった。注文: ${orders.length} 件`);
  else stopped();
  await run(runner, answer(waiting!, '承認'));
  console.log = log;
  if (mode === 'team') console.log(`申請: ${desk.length} 件  注文: ${orders.length} 件`);
  else {
    const { events } = (await runner.sessionService.getSession(key))!;
    events.forEach((event, i) => console.log(`${i + 1}. ${line(event)}`));
    console.log(`実行の id: ${new Set(events.map((event) => event.invocationId)).size} 種類`);
  }
}

if (mode === 'fresh') {
  const before = await open(team(new ScriptedLlm({ responses: [call(ask('call-1'))] }), new ScriptedLlm({ responses: [] })));
  const [waiting] = await run(before, request);
  stopped();
  const after = new Runner({
    agent: team(new ScriptedLlm({ responses: [say('承認が下りました。')] }), new ScriptedLlm({ responses: [order, say('注文しました。')] })),
    appName: 'office',
    sessionService: before.sessionService,
    resumabilityConfig: createResumabilityConfig({ isResumable: true }),
  });
  console.log('-- エージェントも Runner も、新しく作り直した');
  await run(after, answer(waiting!, '承認'));
}

if (mode === 'two') {
  const model = new ScriptedLlm({ responses: [call(ask('call-1'), ask('call-2', 'モニター')), say('2 つとも承認されました。')] });
  const runner = await open(clerk(model));
  const waiting = await run(runner, user('ノートパソコンとモニターを買いたい'));
  stopped();
  for (const one of waiting) {
    await run(runner, answer(one, '承認'));
    console.log(`モデルを呼んだ回数: ${model.requests.length}`);
  }
}

if (mode === 'twice') {
  const model = new ScriptedLlm({ responses: [call(ask('call-1')), say('承認が下りました。')] });
  const runner = await open(clerk(model));
  const [waiting] = await run(runner, request);
  for (const _ of [1, 2]) {
    await run(runner, answer(waiting!, '承認'));
    console.log(`モデルを呼んだ回数: ${model.requests.length}`);
  }
}

if (mode === 'wrong') {
  const runner = await open(clerk(new ScriptedLlm({ responses: [call(ask('call-1'))] })));
  const [waiting] = await run(runner, request);
  stopped();
  await run(runner, answer({ ...waiting!, id: 'call-7' }, '承認')).catch((error: Error) => console.log(`${error.name}: ${error.message}`));
}

if (mode === 'claude') {
  const runner = await open(team(new ClaudeCliLlm({ model: 'haiku' }), new ClaudeCliLlm({ model: 'haiku' })));
  const [waiting] = await run(runner, request);
  if (waiting) {
    stopped();
    await run(runner, answer(waiting, option === 'no' ? '却下' : '承認'));
  }
  console.log(`申請: ${desk.length} 件  注文: ${orders.length} 件`);
}
