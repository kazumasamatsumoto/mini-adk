import { describe, expect, test } from 'vitest';
import { BaseLlm, ClaudeCliLlm, buildClaudeArgs, contentsToPrompt, toLlmResponse } from '../src/index.ts';
import type { ClaudeResult, Content, LlmRequest, LlmResponse, RunCommand } from '../src/index.ts';

// 第 3 回「claude コマンドをモデルにする ①」。
// 呼ぶ側（このテスト）が generateContentAsync に LlmRequest を渡し、
// 呼ばれる側（ClaudeCliLlm）が claude コマンドの引数を組み立て、子プロセスの出力（JSON）を LlmResponse に直して yield で返すことを確かめる。
// テストでは claude を呼ばない。子プロセスを起動する所（runCommand）を、決まった JSON を返す偽物に差し替える。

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

type Call = { command: string; args: readonly string[] };

/** 偽物の runCommand。呼ばれたときの command と args を calls に残し、決まった文字列を「標準出力」として返す */
function fakeRunCommand(stdout: string): { runCommand: RunCommand; calls: Call[] } {
  const calls: Call[] = [];
  const runCommand: RunCommand = async (command, args) => {
    calls.push({ command, args });
    return stdout;
  };
  return { runCommand, calls };
}

/** claude -p --output-format json がうまくいったときの出力（使う項目だけ） */
const success = (text: string): string =>
  JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify({ text }), structured_output: { text } });

const SCHEMA = '{"type":"object","properties":{"text":{"type":"string"}},"required":["text"]}';

describe('buildClaudeArgs', () => {
  test('claude コマンドに渡す引数を、決まった順に並べる', () => {
    const args = buildClaudeArgs({ prompt: '日本でいちばん高い山は？', model: 'haiku', systemPrompt: '一文で、短く答えてください。' });

    expect(args).toEqual([
      '-p', '日本でいちばん高い山は？',
      '--model', 'haiku',
      '--output-format', 'json',
      '--tools', '',
      '--strict-mcp-config',
      '--setting-sources', '',
      '--system-prompt', '一文で、短く答えてください。',
      '--json-schema', SCHEMA,
    ]);
  });

  test('入力（prompt）は -p のすぐ後ろ。--tools の後ろには、空の文字列が 1 つだけ続く', () => {
    const args = buildClaudeArgs({ prompt: '質問', model: 'haiku', systemPrompt: '指示' });

    expect(args[0]).toBe('-p');
    expect(args[1]).toBe('質問');
    expect(args[args.indexOf('--tools') + 1]).toBe('');
    expect(args[args.indexOf('--tools') + 2]).toBe('--strict-mcp-config');
    expect(args[args.indexOf('--setting-sources') + 1]).toBe('');
  });
});

describe('contentsToPrompt', () => {
  test('発言が 1 つなら、その文章をそのまま入力にする', () => {
    expect(contentsToPrompt([user('日本でいちばん高い山は？')])).toBe('日本でいちばん高い山は？');
  });

  test('発言が 2 つ以上なら、role を頭に付けて 1 行ずつ並べる', () => {
    expect(contentsToPrompt([user('日本でいちばん高い山は？'), model('富士山です。'), user('2 番目は？')])).toBe(
      'user: 日本でいちばん高い山は？\nmodel: 富士山です。\nuser: 2 番目は？',
    );
  });

  test('1 つの発言に Part がいくつかあれば、text をつなぐ（text の無い Part は飛ばす）', () => {
    const content: Content = { role: 'user', parts: [{ text: 'こん' }, { functionCall: { name: 'x' } }, { text: 'にちは' }] };
    expect(contentsToPrompt([content])).toBe('こんにちは');
  });
});

describe('toLlmResponse', () => {
  test('structured_output の text を、role が model の Content に入れる', () => {
    const result: ClaudeResult = { is_error: false, subtype: 'success', structured_output: { text: '富士山です。' } };
    expect(toLlmResponse(result)).toEqual({ content: { role: 'model', parts: [{ text: '富士山です。' }] } });
  });

  test('is_error が true なら、content は入れず、errorCode と errorMessage を入れる', () => {
    const result: ClaudeResult = { is_error: true, subtype: 'error_during_execution', result: 'something went wrong' };
    const llmResponse = toLlmResponse(result);

    expect(llmResponse).toEqual({ errorCode: 'error_during_execution', errorMessage: 'something went wrong' });
    expect(llmResponse.content).toBeUndefined();
  });

  test('structured_output に text が無ければ、エラーの返事にする', () => {
    const result: ClaudeResult = { is_error: false, subtype: 'success', result: '富士山です。' };
    expect(toLlmResponse(result)).toEqual({
      errorCode: 'NO_STRUCTURED_OUTPUT',
      errorMessage: 'claude の出力に structured_output.text が無い',
    });
  });
});

describe('ClaudeCliLlm', () => {
  test('BaseLlm を継いでいる。名前を渡さなければ、モデルは haiku、コマンドは claude', () => {
    const llm = new ClaudeCliLlm();
    expect(llm).toBeInstanceOf(BaseLlm);
    expect(llm.model).toBe('haiku');
    expect(llm.command).toBe('claude');
  });

  test('generateContentAsync は、runCommand を 1 回だけ呼び、LlmResponse を 1 つだけ返す', async () => {
    const { runCommand, calls } = fakeRunCommand(success('富士山です。'));
    const llm = new ClaudeCliLlm({ runCommand });
    const llmRequest: LlmRequest = {
      contents: [user('日本でいちばん高い山は？')],
      config: { systemInstruction: '一文で、短く答えてください。' },
    };

    const got = await collect(llm.generateContentAsync(llmRequest));

    expect(calls).toHaveLength(1);
    expect(calls[0]?.command).toBe('claude');
    expect(calls[0]?.args).toEqual(
      buildClaudeArgs({ prompt: '日本でいちばん高い山は？', model: 'haiku', systemPrompt: '一文で、短く答えてください。' }),
    );
    expect(got).toEqual([{ content: { role: 'model', parts: [{ text: '富士山です。' }] } }]);
  });

  test('LlmRequest の model があれば、そちらを --model に渡す', async () => {
    const { runCommand, calls } = fakeRunCommand(success('ok'));
    const llm = new ClaudeCliLlm({ model: 'haiku', runCommand });

    await collect(llm.generateContentAsync({ model: 'sonnet', contents: [user('質問')] }));

    const args = calls[0]?.args ?? [];
    expect(args[args.indexOf('--model') + 1]).toBe('sonnet');
  });

  test('指示文（systemInstruction）が無ければ、決まった短い指示を --system-prompt に渡す', async () => {
    const { runCommand, calls } = fakeRunCommand(success('ok'));
    const llm = new ClaudeCliLlm({ runCommand });

    await collect(llm.generateContentAsync({ contents: [user('質問')] }));

    const args = calls[0]?.args ?? [];
    expect(args[args.indexOf('--system-prompt') + 1]).toBe('あなたは、質問に答えるアシスタントです。');
  });

  test('コマンドの名前は差し替えられる', async () => {
    const { runCommand, calls } = fakeRunCommand(success('ok'));
    const llm = new ClaudeCliLlm({ command: 'my-claude', runCommand });

    await collect(llm.generateContentAsync({ contents: [user('質問')] }));

    expect(calls[0]?.command).toBe('my-claude');
  });

  test('呼んだだけでは子プロセスは起動しない。最初の next()（for await の 1 周目）で初めて起動する', async () => {
    const { runCommand, calls } = fakeRunCommand(success('返事'));
    const llm = new ClaudeCliLlm({ runCommand });

    const generator = llm.generateContentAsync({ contents: [user('質問')] });
    expect(calls).toHaveLength(0);

    const step1 = await generator.next();
    expect(calls).toHaveLength(1);
    expect(step1.done).toBe(false);
    expect(step1.value).toEqual({ content: model('返事') });

    const step2 = await generator.next();
    expect(step2.done).toBe(true);
    expect(calls).toHaveLength(1);
  });

  test('claude が is_error: true を返したら、エラーの LlmResponse を返す（投げない）', async () => {
    const stdout = JSON.stringify({ type: 'result', subtype: 'error_max_turns', is_error: true, result: 'max turns' });
    const { runCommand } = fakeRunCommand(stdout);
    const llm = new ClaudeCliLlm({ runCommand });

    const got = await collect(llm.generateContentAsync({ contents: [user('質問')] }));

    expect(got).toEqual([{ errorCode: 'error_max_turns', errorMessage: 'max turns' }]);
  });
});
