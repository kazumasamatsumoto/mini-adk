// 第 18 回のテスト用: 指示文の {topic} が state に無いと、runAsync が投げる（出来事にならない）。
import { LlmAgent, ScriptedLlm } from '../../../src/index.ts';

export const rootAgent = new LlmAgent({
  name: 'needs_topic',
  model: new ScriptedLlm({ responses: [{ content: { role: 'model', parts: [{ text: '題に答えました。' }] } }] }),
  instruction: '題は {topic}。',
});
