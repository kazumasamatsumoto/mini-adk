import { describe, expect, test } from 'vitest';
import { BaseLlm, ScriptedLlm } from '../src/index.ts';
import type { Content, LlmRequest, LlmResponse } from '../src/index.ts';

// 第 2 回「モデルの口」。
// 呼ぶ側（このテスト）が generateContentAsync に LlmRequest を渡し、
// 呼ばれる側（ScriptedLlm ＝ 台本どおりに答える偽物のモデル）が LlmResponse を yield で返すことを確かめる。

const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const model = (text: string): Content => ({ role: 'model', parts: [{ text }] });

/** AsyncGenerator から出てくるものを、全部集める */
async function collect(generator: AsyncGenerator<LlmResponse, void>): Promise<LlmResponse[]> {
  const out: LlmResponse[] = [];
  for await (const llmResponse of generator) {
    out.push(llmResponse);
  }
  return out;
}

describe('BaseLlm', () => {
  test('ScriptedLlm は BaseLlm を継いでいて、モデルの名前を持つ', () => {
    const llm = new ScriptedLlm({ model: 'my-model', responses: [] });
    expect(llm).toBeInstanceOf(BaseLlm);
    expect(llm.model).toBe('my-model');
  });

  test('名前を渡さなければ scripted-llm', () => {
    expect(new ScriptedLlm({ responses: [] }).model).toBe('scripted-llm');
  });
});

describe('ScriptedLlm.generateContentAsync', () => {
  test('1 回の呼び出しで、台本の LlmResponse を 1 つだけ返す', async () => {
    const first: LlmResponse = { content: model('東京は晴れです。') };
    const llm = new ScriptedLlm({ responses: [first, { content: model('使われない') }] });

    const got = await collect(llm.generateContentAsync({ contents: [user('東京の天気は？')] }));

    expect(got).toHaveLength(1);
    expect(got[0]).toBe(first);
    expect(got[0]?.content?.parts?.[0]?.text).toBe('東京は晴れです。');
  });

  test('呼ぶたびに、台本の次の LlmResponse を返す', async () => {
    const llm = new ScriptedLlm({ responses: [{ content: model('1 つ目') }, { content: model('2 つ目') }] });
    const llmRequest: LlmRequest = { contents: [user('こんにちは')] };

    const a = await collect(llm.generateContentAsync(llmRequest));
    const b = await collect(llm.generateContentAsync(llmRequest));

    expect(a).toEqual([{ content: { role: 'model', parts: [{ text: '1 つ目' }] } }]);
    expect(b).toEqual([{ content: { role: 'model', parts: [{ text: '2 つ目' }] } }]);
  });

  test('受け取った LlmRequest を、順に requests に記録する', async () => {
    const llm = new ScriptedLlm({ responses: [{ content: model('a') }, { content: model('b') }] });
    const first: LlmRequest = { contents: [user('1 回目')], config: { systemInstruction: '短く答える' } };
    const second: LlmRequest = { model: 'other', contents: [user('1 回目'), model('a'), user('2 回目')] };

    await collect(llm.generateContentAsync(first));
    await collect(llm.generateContentAsync(second));

    expect(llm.requests).toHaveLength(2);
    expect(llm.requests[0]).toBe(first);
    expect(llm.requests[1]).toBe(second);
    expect(llm.requests[0]?.config?.systemInstruction).toBe('短く答える');
  });

  test('呼んだだけでは中身は動かない。最初の next()（for await の 1 周目）で初めて関数に入る', async () => {
    const llm = new ScriptedLlm({ responses: [{ content: model('返事') }] });

    const generator = llm.generateContentAsync({ contents: [user('質問')] });
    expect(llm.requests).toHaveLength(0);

    const step1 = await generator.next();
    expect(llm.requests).toHaveLength(1);
    expect(step1.done).toBe(false);
    expect(step1.value).toEqual({ content: model('返事') });

    const step2 = await generator.next();
    expect(step2.done).toBe(true);
    expect(step2.value).toBeUndefined();
  });

  test('関数呼び出し（functionCall の Part）の返事も、そのまま通る', async () => {
    const functionCall = { name: 'get_weather', args: { city: '東京' } };
    const llm = new ScriptedLlm({ responses: [{ content: { role: 'model', parts: [{ functionCall }] } }] });

    const [llmResponse] = await collect(llm.generateContentAsync({ contents: [user('東京の天気は？')] }));

    expect(llmResponse?.content?.parts?.[0]?.functionCall).toEqual({ name: 'get_weather', args: { city: '東京' } });
    expect(llmResponse?.content?.parts?.[0]?.text).toBeUndefined();
  });

  test('エラーの返事（errorCode・errorMessage）も、LlmResponse として返せる', async () => {
    const llm = new ScriptedLlm({ responses: [{ errorCode: 'UNKNOWN_ERROR', errorMessage: 'Unknown error.' }] });

    const [llmResponse] = await collect(llm.generateContentAsync({ contents: [user('質問')] }));

    expect(llmResponse).toEqual({ errorCode: 'UNKNOWN_ERROR', errorMessage: 'Unknown error.' });
    expect(llmResponse?.content).toBeUndefined();
  });

  test('台本が尽きたら、エラーを投げる（受け取った LlmRequest は記録に残る）', async () => {
    const llm = new ScriptedLlm({ responses: [{ content: model('1 つだけ') }] });
    await collect(llm.generateContentAsync({ contents: [user('1 回目')] }));

    const second = collect(llm.generateContentAsync({ contents: [user('2 回目')] }));
    await expect(second).rejects.toThrow('ScriptedLlm: 台本が尽きた（2 回目の呼び出し）');
    expect(llm.requests).toHaveLength(2);
  });
});
