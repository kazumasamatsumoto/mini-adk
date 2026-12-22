// 第 18 回のテスト用: rootAgent でも default でもない名前で、2 つ出す。
import { LlmAgent, ScriptedLlm } from '../../../src/index.ts';

export const note = 'エージェントではないもの';
export const first = new LlmAgent({ name: 'first_agent', model: new ScriptedLlm({ responses: [] }) });
export const second = new LlmAgent({ name: 'second_agent', model: new ScriptedLlm({ responses: [] }) });
