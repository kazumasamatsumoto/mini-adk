// 第 26 回の実行例: 長く走る道具 LongRunningFunctionTool。課長の承認のように、答えがすぐには出ない仕事を頼む。
// 実行: npm run ep26 -- <場合>
//   declare … 同じ設定で作った 2 つの道具の、モデルに見せる説明を比べる
//   plain … ふつうの FunctionTool が「承認待ち」を返す。流れた出来事と、その印（longRunningToolIds）を書く
//   long … 同じ関数を LongRunningFunctionTool にする
//   silent … 長く走る道具が、何も返さない
//   mixed … すぐ終わる道具と、何も返さない長く走る道具を、同時に頼まれる
//   screen … 会話を見せる側。印を読んで、「答えを待っている仕事」を並べる
//   claude plain / claude long … 手元の claude コマンドのモデルで、2 回続けて話しかける（claude を 3〜4 回起動する）
//   claude plain vague / claude long vague … 道具の名前と説明を、申請なのか確認なのか分かりにくいものに替える
// claude のほかのモデルは、台本どおりに答える偽物（ScriptedLlm）。
import { z } from 'zod';
import {
  ClaudeCliLlm,
  FunctionTool,
  InMemoryRunner,
  LlmAgent,
  LongRunningFunctionTool,
  ScriptedLlm,
  getFunctionCalls,
  getFunctionResponses,
  isFinalResponse,
} from '../src/index.ts';
import type { BaseLlm, BaseTool, Content, Event, FunctionCall, LlmResponse } from '../src/index.ts';

const [mode = 'long', option, wording] = process.argv.slice(2);
const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const say = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
const call = (...functionCalls: FunctionCall[]): LlmResponse => ({
  content: { role: 'model', parts: functionCalls.map((functionCall) => ({ functionCall })) },
});

/** 課長の机。申請が来るたびに、番号を付けて積む。承認が下りるのは、早くても明日 */
const desk: string[] = [];
const options = {
  name: 'request_approval',
  description: '買い物の承認を、課長に申請する',
  parameters: z.object({ item: z.string().describe('買う物'), yen: z.number().describe('金額（円）') }),
  execute: ({ item, yen }: { item: string; yen: number }) => {
    desk.push(`${item} ${yen}円`);
    return { status: '承認待ち', ticket: `A-${desk.length}` };
  },
};
const plainTool = new FunctionTool(options);
const longTool = new LongRunningFunctionTool(options);

/** 申請だけして、何も返さない */
const silentTool = new LongRunningFunctionTool({
  ...options,
  execute: ({ item, yen }) => {
    desk.push(`${item} ${yen}円`);
  },
});
const priceTool = new FunctionTool({
  name: 'find_price',
  description: '品物の値段を調べる',
  parameters: z.object({ item: z.string() }),
  execute: () => ({ yen: 120000 }),
});

const request: FunctionCall = { id: 'call-1', name: 'request_approval', args: { item: 'ノートパソコン', yen: 120000 } };

/** 出来事 1 つを、1 行にする */
function line(event: Event): string {
  const calls = getFunctionCalls(event).map((c) => `呼び出し ${c.name}（${c.id}）`);
  const results = getFunctionResponses(event).map((r) => `結果（${r.id}） ${JSON.stringify(r.response)}`);
  const texts = event.content?.parts?.flatMap((part) => (part.text ? [`文章「${part.text}」`] : [])) ?? [];
  return [...calls, ...results, ...texts].join('・');
}

async function start(model: BaseLlm, tools: BaseTool[], instruction = '') {
  const runner = new InMemoryRunner({ agent: new LlmAgent({ name: 'clerk', model, tools, instruction }), appName: 'office' });
  await runner.sessionService.createSession({ appName: 'office', userId: 'u1', sessionId: 's1' });
  return (question: string) => runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user(question) });
}

/** 台本のモデルで 1 回動かし、出来事ごとに、中身・印・最後の答えかを書く */
async function show(tools: BaseTool[], responses: LlmResponse[]) {
  const model = new ScriptedLlm({ responses });
  const ask = await start(model, tools);
  for await (const event of ask('ノートパソコンを買いたい')) {
    console.log(line(event));
    console.log(`    印: ${JSON.stringify(event.longRunningToolIds)}  isFinalResponse: ${isFinalResponse(event)}`);
  }
  console.log(`モデルを呼んだ回数: ${model.requests.length}  申請の数: ${desk.length}`);
}

if (mode === 'declare') {
  for (const tool of [plainTool, longTool]) {
    console.log(`${tool.constructor.name}  isLongRunning: ${tool.isLongRunning}`);
    console.log(`    ${JSON.stringify(tool._getDeclaration().description)}`);
  }
}

const answer = say('申請しました。番号は A-1 です。');
if (mode === 'plain') await show([plainTool], [call(request), answer]);
if (mode === 'long') await show([longTool], [call(request), answer]);
if (mode === 'silent') await show([silentTool], [call(request), answer]);
if (mode === 'mixed') {
  await show([priceTool, silentTool], [call({ id: 'call-0', name: 'find_price', args: { item: 'ノートパソコン' } }, request), say('値段は 120,000 円。申請も出しました。')]);
}

if (mode === 'screen') {
  const ask = await start(new ScriptedLlm({ responses: [call(request), answer] }), [longTool]);
  /** 答えを待っている仕事。鍵は、関数呼び出しの id */
  const waiting = new Map<string, string>();
  for await (const event of ask('ノートパソコンを買いたい')) {
    for (const functionCall of getFunctionCalls(event)) {
      if (event.longRunningToolIds?.includes(functionCall.id!)) {
        waiting.set(functionCall.id!, `${functionCall.name} ${JSON.stringify(functionCall.args)}`);
      }
    }
  }
  for (const [id, job] of waiting) console.log(`答え待ち ${id}: ${job}`);
}

if (mode === 'claude') {
  // vague: 呼ぶたびに申請が 1 つ増えるのに、名前と説明からは、結果を見に行くだけにも読める
  const vague = {
    ...options,
    name: 'get_approval',
    description: '買い物の承認の結果を、課長からもらう',
    execute: (args: { item: string; yen: number }) => ({ status: '処理中', ticket: options.execute(args).ticket }),
  };
  const given = wording === 'vague' ? vague : options;
  const tool = option === 'plain' ? new FunctionTool(given) : new LongRunningFunctionTool(given);
  const ask = await start(new ClaudeCliLlm({ model: 'haiku' }), [tool], '会社の事務係。短く答える。');
  for (const question of ['ノートパソコン 12 万円の承認をもらって。', '承認は下りた？']) {
    console.log(`質問: ${question}`);
    for await (const event of ask(question)) {
      const calls = getFunctionCalls(event).map((c) => `呼び出し ${c.name} ${JSON.stringify(c.args)}`);
      const results = getFunctionResponses(event).map((r) => `結果 ${JSON.stringify(r.response)}`);
      const text = event.content?.parts?.flatMap((part) => (part.text ? [`答え: ${part.text}`] : [])) ?? [];
      for (const l of [...calls, ...results, ...text]) console.log(`  ${l}`);
      if (event.errorCode) console.log(`  エラー: ${event.errorCode} ${event.errorMessage}`);
    }
  }
  console.log(`申請の数: ${desk.length}`);
}
