// 第 18 回の実行例: 手元の claude コマンドをモデルにしたエージェント。
// 実行: npm run adk -- run examples/ep18_agent.ts（1 行聞くたびに、claude を 1〜2 回起動する）
import { z } from 'zod';
import { ClaudeCliLlm, FunctionTool, LlmAgent } from '../src/index.ts';

const saveKigo = new FunctionTool({
  name: 'save_kigo',
  description: '利用者の好きな季語を覚える。',
  parameters: z.object({ kigo: z.string().describe('季語。例: 紅葉') }),
  execute: ({ kigo }, toolContext) => {
    toolContext?.state.set('kigo', kigo);
    return { saved: kigo };
  },
});

export const rootAgent = new LlmAgent({
  name: 'poet',
  model: new ClaudeCliLlm({ model: 'haiku' }),
  instruction: '季語の係。1 文で短く答える。好きな季語を教わったら save_kigo で覚える。覚えている季語: {kigo?}',
  tools: [saveKigo],
});
