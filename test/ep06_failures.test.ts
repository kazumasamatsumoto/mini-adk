import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { ClaudeCliError, ClaudeCliLlm, execCommand, parseClaudeResult, toLlmResponse, toUsageMetadata } from '../src/index.ts';
import type { ClaudeResult, Content, LlmResponse, RunCommand, RunCommandOptions } from '../src/index.ts';

// 第 6 回「claude コマンドをモデルにする ③」。
// 子プロセスの起動（spawn）・失敗（起動できない・終了コード・壊れた JSON）・時間切れと中止（AbortSignal）・使用量（usage）を確かめる。
// execCommand のテストは、claude の代わりに node を子プロセスとして起動する（claude は呼ばない）。
// ClaudeCliLlm のテストは、子プロセスを起動する所（runCommand）を偽物に差し替える。

const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });

async function collect(generator: AsyncGenerator<LlmResponse, void>): Promise<LlmResponse[]> {
  const out: LlmResponse[] = [];
  for await (const llmResponse of generator) {
    out.push(llmResponse);
  }
  return out;
}

/** node -e <コード> を起動する引数 */
const nodeArgs = (code: string): string[] => ['-e', code];

/** 投げられたものを返す（投げなければ失敗にする） */
async function caught(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('投げられなかった');
}

/** claude -p --output-format json がうまくいったときの出力（使う項目だけ） */
const SUCCESS = {
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: '{"text":"富士山です。"}',
  structured_output: { text: '富士山です。' },
  usage: { input_tokens: 10, cache_creation_input_tokens: 200, cache_read_input_tokens: 3000, output_tokens: 40 },
};

describe('execCommand（子プロセスを spawn で起動する）', () => {
  test('終了コードが 0 なら、標準出力をそのまま返す', async () => {
    const stdout = await execCommand(process.execPath, nodeArgs('process.stdout.write("{\\"ok\\":true}")'));
    expect(stdout).toBe('{"ok":true}');
  });

  test('標準入力は閉じてある（子プロセスが入力を待ち続けない）', async () => {
    const code = 'let n=0;process.stdin.on("data",d=>n+=d.length);process.stdin.on("end",()=>process.stdout.write("end:"+n))';
    expect(await execCommand(process.execPath, nodeArgs(code))).toBe('end:0');
  });

  test('コマンドが見つからなければ、ClaudeCliError を投げる（終了コードは無い）', async () => {
    const error = await caught(execCommand('mini-adk-no-such-command', ['-p', 'x']));
    expect(error).toBeInstanceOf(ClaudeCliError);
    const e = error as ClaudeCliError;
    expect(e.message).toBe('mini-adk-no-such-command を起動できない: spawn mini-adk-no-such-command ENOENT');
    expect(e.exitCode).toBeUndefined();
  });

  test('終了コードが 0 でなければ、ClaudeCliError を投げる。終了コード・標準出力・標準エラーを持つ', async () => {
    const code = 'process.stdout.write("out");process.stderr.write("boom");process.exit(3)';
    const error = await caught(execCommand(process.execPath, nodeArgs(code)));
    expect(error).toBeInstanceOf(ClaudeCliError);
    const e = error as ClaudeCliError;
    expect(e.message).toBe(`${process.execPath} が終了コード 3 で終わった: boom`);
    expect(e.exitCode).toBe(3);
    expect(e.stdout).toBe('out');
    expect(e.stderr).toBe('boom');
  });

  test('signal が時間切れになったら、子プロセスを止め、TimeoutError を投げる', async () => {
    const started = Date.now();
    const error = await caught(
      execCommand(process.execPath, nodeArgs('setTimeout(()=>{},10000)'), { signal: AbortSignal.timeout(200) }),
    );
    expect((error as Error).name).toBe('TimeoutError');
    // 10 秒待たずに戻る（子プロセスを止めた）
    expect(Date.now() - started).toBeLessThan(5000);
  });

  test('AbortController で止めたら、子プロセスを止め、AbortError を投げる', async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 200);
    const started = Date.now();
    const error = await caught(
      execCommand(process.execPath, nodeArgs('setTimeout(()=>{},10000)'), { signal: controller.signal }),
    );
    expect((error as Error).name).toBe('AbortError');
    expect(Date.now() - started).toBeLessThan(5000);
  });

  test('はじめから止まっている signal なら、子プロセスを起動せずに投げる', async () => {
    const controller = new AbortController();
    controller.abort();
    // 起動したら、このファイルが作られる
    const marker = join(await mkdtemp(join(tmpdir(), 'mini-adk-')), 'started');
    const error = await caught(
      execCommand(process.execPath, nodeArgs(`require("node:fs").writeFileSync(${JSON.stringify(marker)},"x")`), {
        signal: controller.signal,
      }),
    );
    expect((error as Error).name).toBe('AbortError');
    expect(error).not.toBeInstanceOf(ClaudeCliError);
    // 起動していれば書き終わるくらい待ってから、ファイルが無いことを確かめる
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(existsSync(marker)).toBe(false);
    await rm(dirname(marker), { recursive: true });
  });
});

describe('parseClaudeResult（標準出力の JSON を読む）', () => {
  test('JSON のオブジェクトなら、そのまま返す', () => {
    expect(parseClaudeResult(JSON.stringify(SUCCESS))).toEqual(SUCCESS);
  });

  test('JSON として読めなければ、ClaudeCliError を投げる（もとの SyntaxError は cause に）', () => {
    let error: unknown;
    try {
      parseClaudeResult('{"type":"result",');
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ClaudeCliError);
    expect((error as ClaudeCliError).message).toBe('claude の出力を JSON として読めない: {"type":"result",');
    expect((error as ClaudeCliError).cause).toBeInstanceOf(SyntaxError);
    expect((error as ClaudeCliError).stdout).toBe('{"type":"result",');
  });

  test('JSON でも、オブジェクトでなければ（null・配列・文字列）、ClaudeCliError を投げる', () => {
    for (const stdout of ['null', '[]', '"text"']) {
      expect(() => parseClaudeResult(stdout)).toThrow(ClaudeCliError);
      expect(() => parseClaudeResult(stdout)).toThrow(`claude の出力が JSON のオブジェクトではない: ${stdout}`);
    }
  });

  test('長い出力は、エラーの文では 200 文字で切る', () => {
    const stdout = 'x'.repeat(500);
    expect(() => parseClaudeResult(stdout)).toThrow(`claude の出力を JSON として読めない: ${'x'.repeat(200)}…`);
  });
});

describe('toUsageMetadata（使用量）', () => {
  test('claude の usage を、本物の usageMetadata と同じ名前の項目に直す', () => {
    expect(toUsageMetadata(SUCCESS.usage)).toEqual({
      // 読み込んだトークン ＝ input_tokens ＋ cache_creation_input_tokens ＋ cache_read_input_tokens
      promptTokenCount: 3210,
      // そのうち、キャッシュから読んだもの
      cachedContentTokenCount: 3000,
      // 書いたトークン
      candidatesTokenCount: 40,
      totalTokenCount: 3250,
    });
  });

  test('項目が欠けていれば 0 として数える', () => {
    expect(toUsageMetadata({ output_tokens: 5 })).toEqual({
      promptTokenCount: 0,
      cachedContentTokenCount: 0,
      candidatesTokenCount: 5,
      totalTokenCount: 5,
    });
  });
});

describe('toLlmResponse（使用量とエラー）', () => {
  test('usage があれば、usageMetadata に入れる', () => {
    expect(toLlmResponse(SUCCESS as ClaudeResult)).toEqual({
      content: { role: 'model', parts: [{ text: '富士山です。' }] },
      usageMetadata: { promptTokenCount: 3210, cachedContentTokenCount: 3000, candidatesTokenCount: 40, totalTokenCount: 3250 },
    });
  });

  test('usage が無ければ、usageMetadata の項目そのものを入れない', () => {
    const llmResponse = toLlmResponse({ is_error: false, structured_output: { text: 'ok' } });
    expect('usageMetadata' in llmResponse).toBe(false);
  });

  test('is_error で api_error_status があれば、その番号を errorCode にする（subtype が success でも）', () => {
    const result: ClaudeResult = {
      is_error: true,
      subtype: 'success',
      api_error_status: 404,
      result: 'There is an issue with the selected model.',
      usage: { input_tokens: 0, output_tokens: 0 },
    };
    expect(toLlmResponse(result)).toEqual({
      errorCode: '404',
      errorMessage: 'There is an issue with the selected model.',
      usageMetadata: { promptTokenCount: 0, cachedContentTokenCount: 0, candidatesTokenCount: 0, totalTokenCount: 0 },
    });
  });
});

/** 偽物の runCommand。渡された options を残し、決めた動きをする */
function fakeRunCommand(run: (options: RunCommandOptions | undefined) => Promise<string>): {
  runCommand: RunCommand;
  options: (RunCommandOptions | undefined)[];
} {
  const options: (RunCommandOptions | undefined)[] = [];
  const runCommand: RunCommand = async (_command, _args, opts) => {
    options.push(opts);
    return run(opts);
  };
  return { runCommand, options };
}

/** signal が止まるまで待ち、止まったらその理由を投げる（子プロセスが長く動くふり） */
const waitForAbort = (options: RunCommandOptions | undefined): Promise<string> =>
  new Promise((_resolve, reject) => {
    const signal = options?.signal;
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  });

describe('ClaudeCliLlm の失敗・時間切れ・使用量', () => {
  test('うまくいけば、usageMetadata の入った LlmResponse を 1 つ返す', async () => {
    const { runCommand } = fakeRunCommand(async () => JSON.stringify(SUCCESS));
    const llm = new ClaudeCliLlm({ runCommand });

    const got = await collect(llm.generateContentAsync({ contents: [user('日本でいちばん高い山は？')] }));

    expect(got).toEqual([
      {
        content: { role: 'model', parts: [{ text: '富士山です。' }] },
        usageMetadata: { promptTokenCount: 3210, cachedContentTokenCount: 3000, candidatesTokenCount: 40, totalTokenCount: 3250 },
      },
    ]);
  });

  test('runCommand には、いつも signal を渡す（時間切れのため）', async () => {
    const { runCommand, options } = fakeRunCommand(async () => JSON.stringify(SUCCESS));
    const llm = new ClaudeCliLlm({ runCommand });

    await collect(llm.generateContentAsync({ contents: [user('質問')] }));

    expect(options[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(options[0]?.signal?.aborted).toBe(false);
  });

  test('時間切れ（timeoutMs）を過ぎたら、TimeoutError を投げる', async () => {
    const { runCommand } = fakeRunCommand(waitForAbort);
    const llm = new ClaudeCliLlm({ runCommand, timeoutMs: 50 });

    const error = await caught(collect(llm.generateContentAsync({ contents: [user('質問')] })));

    expect((error as Error).name).toBe('TimeoutError');
  });

  test('既定の時間切れは 120000 ミリ秒（2 分）', () => {
    expect(new ClaudeCliLlm().timeoutMs).toBe(120_000);
  });

  test('呼ぶ側が渡した abortSignal（3 つ目の引数）で止めると、AbortError を投げる', async () => {
    const { runCommand } = fakeRunCommand(waitForAbort);
    const llm = new ClaudeCliLlm({ runCommand });
    const controller = new AbortController();

    const running = collect(llm.generateContentAsync({ contents: [user('質問')] }, false, controller.signal));
    setTimeout(() => controller.abort(), 20);
    const error = await caught(running);

    expect((error as Error).name).toBe('AbortError');
  });

  test('標準出力が壊れた JSON なら、ClaudeCliError を投げる', async () => {
    const { runCommand } = fakeRunCommand(async () => '{"type":"result",');
    const llm = new ClaudeCliLlm({ runCommand });

    const error = await caught(collect(llm.generateContentAsync({ contents: [user('質問')] })));

    expect(error).toBeInstanceOf(ClaudeCliError);
    expect((error as Error).message).toBe('claude の出力を JSON として読めない: {"type":"result",');
  });

  test('終了コードが 0 でなくても、標準出力が失敗の JSON（is_error: true）なら、エラーの LlmResponse を返す', async () => {
    const failure = {
      type: 'result',
      subtype: 'success',
      is_error: true,
      api_error_status: 404,
      result: 'There is an issue with the selected model.',
      usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 },
    };
    const { runCommand } = fakeRunCommand(async () => {
      throw new ClaudeCliError('claude が終了コード 1 で終わった: ', { exitCode: 1, stdout: JSON.stringify(failure), stderr: '' });
    });
    const llm = new ClaudeCliLlm({ runCommand });

    const got = await collect(llm.generateContentAsync({ contents: [user('質問')] }));

    expect(got).toEqual([
      {
        errorCode: '404',
        errorMessage: 'There is an issue with the selected model.',
        usageMetadata: { promptTokenCount: 0, cachedContentTokenCount: 0, candidatesTokenCount: 0, totalTokenCount: 0 },
      },
    ]);
  });

  test('終了コードが 0 でなく、標準出力が失敗の JSON でなければ、ClaudeCliError をそのまま投げる', async () => {
    const thrown = new ClaudeCliError('claude が終了コード 2 で終わった: bad option', { exitCode: 2, stdout: '', stderr: 'bad option' });
    const { runCommand } = fakeRunCommand(async () => {
      throw thrown;
    });
    const llm = new ClaudeCliLlm({ runCommand });

    expect(await caught(collect(llm.generateContentAsync({ contents: [user('質問')] })))).toBe(thrown);
  });

  test('コマンドが見つからなければ（本当に spawn する）、ClaudeCliError を投げる', async () => {
    const llm = new ClaudeCliLlm({ command: 'mini-adk-no-such-command' });

    const error = await caught(collect(llm.generateContentAsync({ contents: [user('質問')] })));

    expect(error).toBeInstanceOf(ClaudeCliError);
    expect((error as Error).message).toBe('mini-adk-no-such-command を起動できない: spawn mini-adk-no-such-command ENOENT');
  });
});
