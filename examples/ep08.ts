// 第 8 回の実行例: 呼ぶ側。LlmAgent に質問を 1 つ渡し、流れてくる出来事（Event）の項目を、1 つずつ全部見る。
// 実行: npm run ep08 -- <場合>
//   scripted … 台本どおりに答える偽物のモデル。出来事の id・invocationId・author・timestamp・actions を見る
//   skip … 道具が toolContext.actions.skipSummarization = true と書く。モデルを 1 回しか呼ばずに止まる
//   merge … モデルが道具を 2 つ同時に頼む。2 つの道具が書いた stateDelta が、1 つの出来事の actions にまとまる
//   break … 受け取る側が 1 つ目の出来事で break する。道具も、2 回目のモデルも動かない
//   claude … 手元の claude コマンドをモデルにする（ログイン済みの claude が要る。モデルを 2 回くらい呼ぶ）
import { z } from 'zod';
import { ClaudeCliLlm, FunctionTool, LlmAgent, ScriptedLlm, isFinalResponse } from '../src/index.ts';
import type { Event, LlmResponse, RunCommand } from '../src/index.ts';
import { execCommand } from '../src/models/claude_cli_llm.ts';

const mode = process.argv[2] ?? 'scripted';
let toolRuns = 0;

// 道具: 都市の名前を受け取って、天気を返す（決まった値を返す偽物の天気）。
// skip の場合は「結果をそのまま見せるので、モデルに言い直させない」と actions に書く。
const getWeather = new FunctionTool({
  name: 'get_weather',
  description: '都市の今の天気を返す。',
  parameters: z.object({ city: z.string().describe('都市の名前。例: 東京') }),
  execute: ({ city }, toolContext) => {
    toolRuns++;
    console.log(`  （道具 get_weather が動いた: city = ${city}）`);
    if (mode === 'skip') {
      toolContext!.actions.skipSummarization = true;
    }
    if (mode === 'merge') {
      toolContext!.actions.stateDelta['last_weather'] = '雨';
    }
    return { city, weather: '雨', temperature: 12 };
  },
});

// 道具（merge の場合だけ使う）: 都市の名前を覚える。結果とは別に、actions の stateDelta に書く
const rememberCity = new FunctionTool({
  name: 'remember_city',
  description: 'ユーザーの都市を覚える。',
  parameters: z.object({ city: z.string() }),
  execute: ({ city }, toolContext) => {
    toolRuns++;
    console.log(`  （道具 remember_city が動いた: city = ${city}）`);
    toolContext!.actions.stateDelta['city'] = city;
    return 'ok';
  },
});

let llmCalls = 0;
/** claude の場合: 子プロセスを起動する関数を包み、何回目の呼び出しかを出す */
const runCommand: RunCommand = async (command, args, options) => {
  llmCalls++;
  console.log(`  （claude を起動: ${llmCalls} 回目）`);
  return execCommand(command, args, options);
};

const call = (name: string): { functionCall: { name: string; args: Record<string, unknown> } } => ({
  functionCall: { name, args: { city: '東京' } },
});
const script: Record<string, LlmResponse[]> = {
  merge: [
    { content: { role: 'model', parts: [call('get_weather'), call('remember_city')] } },
    { content: { role: 'model', parts: [{ text: '東京は雨（12 度）です。東京を覚えました。' }] } },
  ],
};
const model =
  mode === 'claude'
    ? new ClaudeCliLlm({ model: 'haiku', runCommand })
    : new ScriptedLlm({
        responses: script[mode] ?? [
          { content: { role: 'model', parts: [call('get_weather')] } },
          { content: { role: 'model', parts: [{ text: '東京は雨（12 度）なので、傘を持っていきましょう。' }] } },
        ],
      });

const agent = new LlmAgent({
  name: 'weather_agent',
  model,
  instruction: '天気の質問には、get_weather で調べてから、1 文で答える。',
  tools: mode === 'merge' ? [getWeather, rememberCity] : [getWeather],
});

/** content を短く見せる（role と、parts の 1 つずつの種類・名前・中身。関数呼び出しの id は省く） */
function contentOf(event: Event): string {
  if (event.errorCode) {
    return `エラー ${event.errorCode}: ${event.errorMessage}`;
  }
  const parts = (event.content?.parts ?? []).map((part) =>
    part.functionCall
      ? `functionCall ${part.functionCall.name} ${JSON.stringify(part.functionCall.args)}`
      : part.functionResponse
        ? `functionResponse ${part.functionResponse.name} ${JSON.stringify(part.functionResponse.response)}`
        : `text ${JSON.stringify(part.text)}`,
  );
  return `role ${event.content?.role}｜${parts.join('｜')}`;
}

/** 出来事の項目を、1 項目 1 行で見せる */
function show(n: number, event: Event, start: number): void {
  console.log(`出来事 ${n}`);
  console.log(`  id: ${event.id}・invocationId: ${event.invocationId}`);
  console.log(`  author: ${event.author}・timestamp: ${event.timestamp}（始めから +${event.timestamp - start} ms）`);
  console.log(`  content: ${contentOf(event)}`);
  console.log(`  actions: ${JSON.stringify(event.actions)}`);
  console.log(`  isFinalResponse: ${isFinalResponse(event)}`);
}

const start = Date.now();
let n = 0;
for await (const event of agent.runAsync({
  newMessage: { role: 'user', parts: [{ text: '今日、東京で傘は要る？' }] },
})) {
  n++;
  show(n, event, start);
  if (mode === 'break') {
    console.log('  → 受け取る側が break');
    break;
  }
}
const calledTimes = model instanceof ScriptedLlm ? model.requests.length : llmCalls;
console.log(
  `終わり（出来事 ${n} 個・モデルを呼んだのは ${calledTimes} 回・道具が動いたのは ${toolRuns} 回）`,
);
