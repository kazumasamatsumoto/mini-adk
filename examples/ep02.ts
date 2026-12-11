// 第 2 回の実行例: 呼ぶ側。偽物のモデル（ScriptedLlm）に 1 回だけ質問して、返事を受け取る。
// 本物では、呼ぶ側は adk-js/core/src/agents/llm_agent.ts の callLlmAsync（LlmAgent は第 7 回で作る）。
// 実行: npm run ep02
import { ScriptedLlm } from '../src/index.ts';
import type { LlmRequest } from '../src/index.ts';

// 台本: 1 回目の呼び出しに、この返事を返す
const llm = new ScriptedLlm({
  responses: [{ content: { role: 'model', parts: [{ text: '東京は晴れです。' }] } }],
});

// モデルに渡すもの: ユーザーの発言が 1 つ
const llmRequest: LlmRequest = {
  contents: [{ role: 'user', parts: [{ text: '東京の天気は？' }] }],
};

const responses = llm.generateContentAsync(llmRequest);
console.log('呼んだ直後: 受け取った依頼は', llm.requests.length, '件');

for await (const llmResponse of responses) {
  console.log('1 つ届いた: 受け取った依頼は', llm.requests.length, '件');
  console.log(llmResponse.content?.role, '→', llmResponse.content?.parts?.[0]?.text);
}
console.log('for await を抜けた');
