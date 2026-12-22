// 第 18 回のテスト用: default で出す。
import { LlmAgent, ScriptedLlm } from '../../../src/index.ts';

export default new LlmAgent({ name: 'by_default', model: new ScriptedLlm({ responses: [] }) });
