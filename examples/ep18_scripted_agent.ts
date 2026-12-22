// 第 18 回の実行例: 台本どおりに答えるエージェント（claude は呼ばない）。
// 実行: npm run adk -- run examples/ep18_scripted_agent.ts
//   台本は 3 つ。1 つ目は文章、2 つ目は道具の呼び出し、3 つ目はその結果を見たあとの文章。4 回目からは台本が尽きて、失敗の出来事になる。
import { z } from 'zod';
import { FunctionTool, LlmAgent, ScriptedLlm } from '../src/index.ts';

const saveKigo = new FunctionTool({
  name: 'save_kigo',
  description: '好きな季語を覚える。',
  parameters: z.object({ kigo: z.string() }),
  execute: ({ kigo }, toolContext) => {
    toolContext?.state.set('kigo', kigo);
    return { saved: kigo };
  },
});

export const rootAgent = new LlmAgent({
  name: 'poet',
  model: new ScriptedLlm({
    responses: [
      { content: { role: 'model', parts: [{ text: '秋なら、月見や紅葉があります。' }] } },
      { content: { role: 'model', parts: [{ functionCall: { name: 'save_kigo', args: { kigo: '月見' } } }] } },
      { content: { role: 'model', parts: [{ text: '月見を覚えました。' }] } },
    ],
  }),
  tools: [saveKigo],
});
