// 第 27 回の実行例: 途中で止める。課長の返事を待つ間、ループはどこで止まり、何が Session に残るか。
// 実行: npm run ep27 -- <場合>
//   silent … 何も返さない、長く走る道具。設定は渡さない
//   pending / pending on … 「承認待ち」を返す道具。on を付けると、Runner に resumabilityConfig を渡す
//   team / team on … 申請係 → 発注係 の順に回す。申請係の道具は、何も返さない
//   session … team on と同じように止めたあと、Session に残った出来事を 1 つずつ書く
//   finish … 比べるため、待たずに終わったときに、Session に残る出来事を書く
//   after … 止まったあと、流れは終わったか、裏で待っているものがあるか
//   claude / claude on … 手元の claude コマンドのモデルで、pending と同じことをする（claude を 1〜2 回起動する）
// claude のほかのモデルは、台本どおりに答える偽物（ScriptedLlm）。
import { z } from 'zod';
import {
  ClaudeCliLlm,
  FunctionTool,
  InMemoryRunner,
  LlmAgent,
  LongRunningFunctionTool,
  ScriptedLlm,
  SequentialAgent,
  createResumabilityConfig,
  getFunctionCalls,
  getFunctionResponses,
} from '../src/index.ts';
import type { BaseAgent, BaseLlm, BaseTool, Event, FunctionCall, LlmResponse } from '../src/index.ts';

const [mode = 'pending', option] = process.argv.slice(2);
const say = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
const call = (functionCall: FunctionCall): LlmResponse => ({ content: { role: 'model', parts: [{ functionCall }] } });

/** 課長の机に積まれた申請と、店に出した注文。どちらも配列に積むだけで、どこにも送らない */
const desk: string[] = [];
const orders: string[] = [];
const parameters = z.object({ item: z.string().describe('買う物'), yen: z.number().describe('金額（円）') });
const approval = {
  name: 'request_approval',
  description: '買い物の承認を、課長に申請する',
  parameters,
  execute: ({ item, yen }: { item: string; yen: number }) => {
    desk.push(`${item} ${yen}円`);
    return { status: '承認待ち', ticket: `A-${desk.length}` };
  },
};
const pendingTool = new LongRunningFunctionTool(approval);
/** 申請だけして、何も返さない */
const silentTool = new LongRunningFunctionTool({
  ...approval,
  execute: (args) => {
    approval.execute(args);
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
const askBoss = call({ id: 'call-1', name: 'request_approval', args });
const order = call({ id: 'call-2', name: 'place_order', args });

const clerk = (model: BaseLlm, tool: BaseTool) =>
  new LlmAgent({ name: 'applicant', model, tools: [tool], instruction: '会社の申請係。短く答える。' });

/** 申請係 → 発注係 の順に回す */
function team(first: LlmResponse[]): BaseAgent {
  const applicant = clerk(new ScriptedLlm({ responses: first }), silentTool);
  const buyer = new LlmAgent({
    name: 'buyer',
    model: new ScriptedLlm({ responses: [order, say('注文しました。')] }),
    tools: [orderTool],
  });
  return new SequentialAgent({ name: 'purchase', subAgents: [applicant, buyer] });
}

/** 出来事 1 つを、1 行にする。係の進み具合だけの出来事は、その中身を書く */
function line(event: Event): string {
  const calls = getFunctionCalls(event).map((c) => `呼び出し ${c.name}（${c.id}）`);
  const results = getFunctionResponses(event).map((r) => `結果（${r.id}） ${JSON.stringify(r.response)}`);
  const texts = event.content?.parts?.flatMap((part) => (part.text ? [`「${part.text}」`] : [])) ?? [];
  const state = event.actions.agentState ? [`控え ${JSON.stringify(event.actions.agentState)}`] : [];
  const end = event.actions.endOfAgent ? ['終わった（endOfAgent）'] : [];
  const mark = event.longRunningToolIds?.length ? [`印 ${JSON.stringify(event.longRunningToolIds)}`] : [];
  return `${event.author}: ${[...calls, ...results, ...texts, ...state, ...end, ...mark].join('  ')}`;
}

const key = { appName: 'office', userId: 'u1', sessionId: 's1' };
async function start(agent: BaseAgent, isResumable: boolean) {
  const runner = new InMemoryRunner({
    agent,
    appName: 'office',
    resumabilityConfig: createResumabilityConfig({ isResumable }),
  });
  await runner.sessionService.createSession(key);
  const newMessage = { role: 'user', parts: [{ text: 'ノートパソコン 12 万円を買いたい' }] };
  return { runner, stream: runner.runAsync({ ...key, newMessage }) };
}

/** 流れた出来事を書く */
async function show(agent: BaseAgent, isResumable: boolean) {
  const { runner, stream } = await start(agent, isResumable);
  for await (const event of stream) console.log(line(event));
  return runner;
}

/** Session を取り出し直して、残った出来事を書く */
async function dump(runner: InMemoryRunner) {
  const session = await runner.sessionService.getSession(key);
  session!.events.forEach((event, i) => console.log(`${i + 1}. ${line(event)}`));
  console.log(`「終わった」と書かれた係: ${session!.events.filter((event) => event.actions.endOfAgent).length} 人`);
}

const on = option === 'on';
if (mode === 'silent' || mode === 'pending') {
  const model = new ScriptedLlm({ responses: [askBoss, say('申請しました。返事を待っています。')] });
  await show(clerk(model, mode === 'silent' ? silentTool : pendingTool), on);
  console.log(`モデルを呼んだ回数: ${model.requests.length}`);
}

if (mode === 'team') {
  await show(team([askBoss]), on);
  console.log(`申請: ${desk.length} 件  注文: ${orders.length} 件`);
}

if (mode === 'session' || mode === 'finish') {
  const { runner, stream } = await start(team(mode === 'session' ? [askBoss] : [say('承認は要りません。')]), true);
  for await (const _ of stream);
  await dump(runner);
}

if (mode === 'after') {
  const { stream } = await start(team([askBoss]), true);
  let result = await stream.next();
  while (!result.done) {
    console.log(`next() → done: ${result.done}  ${result.value.author}`);
    result = await stream.next();
  }
  console.log(`next() → done: ${result.done}`);
  const waiting = process.getActiveResourcesInfo().filter((name) => /Timeout|Immediate|TCP|Process/.test(name));
  console.log(`裏で待っているタイマー・通信・子プロセス: ${waiting.length} 個`);
}

if (mode === 'claude') {
  const { stream } = await start(clerk(new ClaudeCliLlm({ model: 'haiku' }), pendingTool), on);
  for await (const event of stream) {
    console.log(line(event));
    if (event.errorCode) console.log(`エラー: ${event.errorCode} ${event.errorMessage}`);
  }
}
