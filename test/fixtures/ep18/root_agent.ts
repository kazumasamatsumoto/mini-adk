// 第 18 回のテスト用: 台本どおりに答えるエージェント。rootAgent という名前で出す。
// 台本: 1 回目は文章、2 回目は道具を呼ぶ、3 回目は文章、4 回目からは台本が尽きて投げる。
import { z } from 'zod';
import { FunctionTool, LlmAgent, ScriptedLlm } from '../../../src/index.ts';

const saveKigo = new FunctionTool({
  name: 'save_kigo',
  description: '季語を覚える。',
  parameters: z.object({ kigo: z.string() }),
  execute: ({ kigo }, toolContext) => {
    toolContext?.state.set('kigo', kigo);
    return { saved: kigo };
  },
});

export const helper = new LlmAgent({ name: 'helper', model: new ScriptedLlm({ responses: [] }) });

export const rootAgent = new LlmAgent({
  name: 'poet',
  model: new ScriptedLlm({
    responses: [
      { content: { role: 'model', parts: [{ text: 'こんにちは。' }] } },
      { content: { role: 'model', parts: [{ functionCall: { name: 'save_kigo', args: { kigo: '月見' } } }] } },
      { content: { role: 'model', parts: [{ text: '覚え' }, { text: 'ました。' }] } },
    ],
  }),
  instruction: '季語の係。覚えた季語: {kigo?}',
  tools: [saveKigo],
});
