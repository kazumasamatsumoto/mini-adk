// 第 7 回の実行例: 呼ぶ側。LlmAgent に質問を 1 つ渡し、ループが流す出来事（Event）を for await で 1 つずつ受け取る。
// 実行: npm run ep07 -- <場合>
//   claude … 手元の claude コマンドをモデルにする（ログイン済みの claude が要る。モデルを 2 回くらい呼ぶ）
//   scripted … 台本どおりに答える偽物のモデル（claude は呼ばない）
//   limit … 関数を呼び続ける偽物のモデルと maxLlmCalls: 3（claude は呼ばない）
import { z } from 'zod';
import { BaseLlm, ClaudeCliLlm, FunctionTool, LlmAgent, ScriptedLlm, getFunctionCalls, isFinalResponse } from '../src/index.ts';
import type { Event, LlmRequest, LlmResponse, RunCommand } from '../src/index.ts';
import { execCommand } from '../src/models/claude_cli_llm.ts';

// 道具: 都市の名前を受け取って、天気を返す関数（決まった値を返す偽物の天気）
const getWeather = new FunctionTool({
  name: 'get_weather',
  description: '都市の今の天気を返す。',
  parameters: z.object({ city: z.string().describe('都市の名前。例: 東京') }),
  execute: ({ city }) => {
    console.log(`  （道具 get_weather が動いた: city = ${city}）`);
    return { city, weather: '雨', temperature: 12 };
  },
});

const mode = process.argv[2] ?? 'scripted';
let llmCalls = 0;

/** claude の場合: 子プロセスを起動する関数を包み、何回目の呼び出しかを出す */
const runCommand: RunCommand = async (command, args, options) => {
  llmCalls++;
  console.log(`  （claude を起動: ${llmCalls} 回目）`);
  return execCommand(command, args, options);
};

/** limit の場合: いつも関数を呼ぶモデル */
class AlwaysCallLlm extends BaseLlm {
  override async *generateContentAsync(_llmRequest: LlmRequest): AsyncGenerator<LlmResponse, void> {
    llmCalls++;
    console.log(`  （モデルを呼んだ: ${llmCalls} 回目）`);
    yield { content: { role: 'model', parts: [{ functionCall: { name: 'get_weather', args: { city: '東京' } } }] } };
  }
}

const model =
  mode === 'claude'
    ? new ClaudeCliLlm({ model: 'haiku', runCommand })
    : mode === 'limit'
      ? new AlwaysCallLlm({ model: 'always-call' })
      : new ScriptedLlm({
          responses: [
            { content: { role: 'model', parts: [{ functionCall: { name: 'get_weather', args: { city: '東京' } } }] } },
            { content: { role: 'model', parts: [{ text: '東京は雨（12 度）なので、傘を持っていきましょう。' }] } },
          ],
        });

const agent = new LlmAgent({
  name: 'weather_agent',
  model,
  instruction: '天気の質問には、get_weather で調べてから、1 文で答える。',
  tools: [getWeather],
});

/** 出来事を 1 行に縮めて見せる */
function show(event: Event): string {
  const kind = event.errorCode
    ? `エラー ${event.errorCode}: ${event.errorMessage}`
    : JSON.stringify(event.content?.parts);
  return `${event.author}（role: ${event.content?.role ?? '-'}）${kind}`;
}

let n = 0;
for await (const event of agent.runAsync({
  newMessage: { role: 'user', parts: [{ text: '今日、東京で傘は要る？' }] },
  runConfig: mode === 'limit' ? { maxLlmCalls: 3 } : undefined,
})) {
  n++;
  const calls = getFunctionCalls(event).length;
  console.log(`出来事 ${n}: ${show(event)}`);
  console.log(`  → 関数呼び出し ${calls} 個・isFinalResponse: ${isFinalResponse(event)}`);
}
const calledTimes = model instanceof ScriptedLlm ? model.requests.length : llmCalls;
console.log(`ループが止まった（出来事 ${n} 個・モデルを呼んだのは ${calledTimes} 回）`);
