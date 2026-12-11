// 第 3 回の実行例: 呼ぶ側。手元の claude コマンド（ClaudeCliLlm）に 1 回だけ質問して、返事を受け取る。
// 第 2 回の実行例（examples/ep02.ts）と違うのは、モデルを作る 1 行だけ。呼ぶ行と受け取る行は同じ形。
// 実行: npm run ep03（公式の claude コマンドが入っていて、ログイン済みであること。モデルを 1 回呼ぶ）
import { ClaudeCliLlm } from '../src/index.ts';
import type { LlmRequest } from '../src/index.ts';

// API キーは渡さない。渡すのは、モデルの名前だけ
const llm = new ClaudeCliLlm({ model: 'haiku' });

// モデルに渡すもの: ユーザーの発言が 1 つと、指示文
const llmRequest: LlmRequest = {
  contents: [{ role: 'user', parts: [{ text: '日本でいちばん高い山は？' }] }],
  config: { systemInstruction: '一文で、短く答えてください。' },
};

const responses = llm.generateContentAsync(llmRequest);

for await (const llmResponse of responses) {
  console.log(llmResponse.content?.role, '→', llmResponse.content?.parts?.[0]?.text);
}
console.log('for await を抜けた');
