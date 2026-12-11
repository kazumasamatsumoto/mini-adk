// 第 4 回の実行例: 呼ぶ側。道具を 1 つ作り、モデルに送る前の依頼（LlmRequest）に足して、足されたものを見る。
// モデルは呼ばない。
// 本物では、呼ぶ側は adk-js/core/src/agents/llm_agent.ts の runOneStepAsync の中の、道具を 1 つずつ回す for 文
// （`await tool.processLlmRequest({toolContext, llmRequest})`。2665〜2666 行。LlmAgent は第 7 回で作る）。
// 実行: npm run ep04
import { z } from 'zod';
import { FunctionTool } from '../src/index.ts';
import type { LlmRequest } from '../src/index.ts';

// 道具: 都市の名前を受け取って、天気を返す関数（中身は決め打ち）
const tool = new FunctionTool({
  name: 'get_weather',
  description: '都市の今の天気を返す。',
  parameters: z.object({
    city: z.string().describe('都市の名前。例: 東京'),
  }),
  execute: ({ city }) => ({ city, weather: '晴れ' }),
});

// モデルに渡すもの: ユーザーの発言が 1 つ。道具は、まだ入っていない
const llmRequest: LlmRequest = {
  contents: [{ role: 'user', parts: [{ text: '東京の天気は？' }] }],
  toolsDict: Object.create(null),
};
console.log('足す前: config は', llmRequest.config);

await tool.processLlmRequest({ llmRequest });

console.log('足した後: toolsDict の名前は', Object.keys(llmRequest.toolsDict ?? {}));
console.log(JSON.stringify(llmRequest.config, null, 2));
