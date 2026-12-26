import { afterEach, describe, expect, test, vi } from 'vitest';
import { z } from 'zod';
import {
  BasePlugin,
  Context,
  FunctionTool,
  GLOBAL_SCOPE_KEY,
  InMemoryRunner,
  InvocationContext,
  LlmAgent,
  LoggingPlugin,
  REFLECT_AND_RETRY_RESPONSE_TYPE,
  ReflectAndRetryToolPlugin,
  ScopedFailureTracker,
  ScriptedLlm,
  TrackingScope,
  createSession,
  getFunctionCalls,
  getFunctionResponses,
  logger,
  resetLogger,
  resolveScopeKey,
  setLogger,
} from '../src/index.ts';
import { classifyToolResultError } from '../src/plugins/_callback_helpers.ts';
import type {
  BaseTool,
  Content,
  Event,
  LlmResponse,
  ReflectAndRetryToolPluginOptions,
  ToolReflectionContext,
} from '../src/index.ts';

// 第 24 回「失敗したツールを、理由を付けてモデルにやり直させるプラグイン」。
// 本物は adk-js/core/src/plugins/reflect_retry_tool_plugin.ts・_reflect_retry_utils.ts。
// 確かめる中身は、本物のテスト core/test/plugins/reflect_retry_tool_plugin_test.ts の同じ場合に合わせた
// （人の確認・認証・止まった実行（isPausedInvocation）・ワークフローのノードの場合は、mini-adk に相手がまだ無いので除いた）。

const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const say = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
const call = (name: string, args: Record<string, unknown> = {}): LlmResponse => ({
  content: { role: 'model', parts: [{ functionCall: { name, args } }] },
});

const newTool = (name = 'sampleTool') => new FunctionTool({ name, description: `Tool ${name}`, execute: () => ({ ok: true }) });

const newContext = ({ invocationId = 'inv-1', userId = 'user-1', functionCallId = 'fc-1', abortSignal }: {
  invocationId?: string; userId?: string; functionCallId?: string; abortSignal?: AbortSignal;
} = {}) => {
  const session = createSession({ id: 's1', appName: 'retry-app', userId });
  const invocationContext = new InvocationContext({ invocationId, session, abortSignal });
  return { invocationContext, toolContext: new Context({ invocationContext, functionCallId }) };
};

/** 道具が投げた、として口を 1 回呼ぶ */
const fail = (
  plugin: ReflectAndRetryToolPlugin,
  { tool = newTool() as BaseTool, toolArgs = {}, toolContext = newContext().toolContext, error = new Error('boom') }: {
    tool?: BaseTool; toolArgs?: Record<string, unknown>; toolContext?: Context; error?: Error;
  } = {},
) => plugin.onToolErrorCallback({ tool, toolArgs, toolContext, error });

/** 道具が値を返した、として口を 1 回呼ぶ */
const finish = (
  plugin: ReflectAndRetryToolPlugin,
  result: Record<string, unknown> | null | undefined,
  { tool = newTool() as BaseTool, toolArgs = {}, toolContext = newContext().toolContext }: {
    tool?: BaseTool; toolArgs?: Record<string, unknown>; toolContext?: Context;
  } = {},
) => plugin.afterToolCallback({ tool, toolArgs, toolContext, result });

/** 結果に error があれば失敗と見なす */
class ErrorFieldPlugin extends ReflectAndRetryToolPlugin {
  readonly extracted: unknown[] = [];
  override async extractErrorFromResult({ result }: {
    tool: BaseTool; toolArgs: Record<string, unknown>; toolContext: Context; result: unknown;
  }): Promise<unknown> {
    if (typeof result === 'object' && result !== null && Object.hasOwn(result, 'error')) {
      this.extracted.push(result);
      return result;
    }
    return undefined;
  }
}

const newRunner = async (responses: LlmResponse[], tools: BaseTool[], plugins: BasePlugin[]) => {
  const llm = new ScriptedLlm({ responses });
  const runner = new InMemoryRunner({ agent: new LlmAgent({ name: 'root', model: llm, tools }), appName: 'retry-app', plugins });
  await runner.sessionService.createSession({ appName: 'retry-app', userId: 'user-1', sessionId: 's1' });
  const ask = async (abortSignal?: AbortSignal) => {
    const events: Event[] = [];
    for await (const event of runner.runAsync({ userId: 'user-1', sessionId: 's1', newMessage: user('go'), abortSignal })) {
      events.push(event);
    }
    return events;
  };
  return { llm, ask };
};
const flaky = () => new FunctionTool({
  name: 'flakyTool',
  description: 'Always fails.',
  execute: () => { throw new Error('tool failed'); },
});
/** 結果の出来事から、関数の結果だけを取り出す */
const responsesOf = (events: Event[]) => events.flatMap((e) => getFunctionResponses(e)).map((r) => r.response!);

afterEach(() => {
  resetLogger();
  vi.restoreAllMocks();
});

describe('ScopedFailureTracker と resolveScopeKey', () => {
  test('INVOCATION なら実行の id、GLOBAL なら決まった鍵', () => {
    expect(resolveScopeKey(TrackingScope.INVOCATION, 'inv-9')).toBe('inv-9');
    expect(resolveScopeKey(TrackingScope.GLOBAL, 'inv-9')).toBe(GLOBAL_SCOPE_KEY);
    expect(() => resolveScopeKey(TrackingScope.INVOCATION)).toThrow('invocationId must be provided for INVOCATION scope');
    expect(() => resolveScopeKey('other' as TrackingScope)).toThrow('Unknown scope: other');
  });

  test('道具ごとに数え、reset は 1 つだけ、clearScope は全部を消す', async () => {
    const tracker = new ScopedFailureTracker();
    expect(await tracker.increment('s', 'a')).toBe(1);
    expect(await tracker.increment('s', 'a')).toBe(2);
    expect(await tracker.increment('s', 'b')).toBe(1);
    expect(await tracker.increment('other', 'a')).toBe(1);

    await tracker.reset('s', 'a');
    expect(await tracker.getCount('s', 'a')).toBe(0);
    expect(await tracker.getCount('s', 'b')).toBe(1);

    await tracker.clearScope('s');
    expect(await tracker.getCount('s', 'b')).toBe(0);
    expect(await tracker.getCount('other', 'a')).toBe(1);
  });

  test('同時に 50 回足しても、数え落とさない', async () => {
    const tracker = new ScopedFailureTracker();
    const counts = await Promise.all(Array.from({ length: 50 }, () => tracker.increment('s', 'a')));
    expect(counts).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    expect(await tracker.getCount('s', 'a')).toBe(50);
  });
});

describe('作るとき', () => {
  test('既定の値', () => {
    const plugin = new ReflectAndRetryToolPlugin();
    expect(plugin.name).toBe('reflect_retry_tool_plugin');
    expect(plugin.maxRetries).toBe(3);
    expect(plugin.throwExceptionIfRetryExceeded).toBe(true);
    expect(plugin.scope).toBe(TrackingScope.INVOCATION);
  });

  test('渡した値', () => {
    const plugin = new ReflectAndRetryToolPlugin({
      name: 'custom_retry', maxRetries: 5, throwExceptionIfRetryExceeded: false, trackingScope: TrackingScope.GLOBAL,
    });
    expect(plugin.name).toBe('custom_retry');
    expect(plugin.maxRetries).toBe(5);
    expect(plugin.throwExceptionIfRetryExceeded).toBe(false);
    expect(plugin.scope).toBe(TrackingScope.GLOBAL);
  });

  test.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('maxRetries が %s なら RangeError', (maxRetries) => {
    expect(() => new ReflectAndRetryToolPlugin({ maxRetries })).toThrow(RangeError);
    expect(() => new ReflectAndRetryToolPlugin({ maxRetries })).toThrow('maxRetries must be a non-negative integer.');
  });

  test.each([
    [{ reflectionGuidance: ['line'] }, 'Array'],
    [{ retryExceededGuidance: 1 }, 'number'],
    [{ reflectionGuidance: null }, 'null'],
  ])('助言が文字でも関数でもなければ TypeError: %j', (options, got) => {
    expect(() => new ReflectAndRetryToolPlugin(options as unknown as ReflectAndRetryToolPluginOptions)).toThrow(
      new TypeError(`Guidance must be a string or a function, got ${got}.`),
    );
  });
});

describe('道具が投げたとき（onToolErrorCallback）', () => {
  test('1 回目: 理由・回数・助言の入った結果を返す', async () => {
    const response = await fail(new ReflectAndRetryToolPlugin({ maxRetries: 3 }), {
      tool: newTool('calculator'), toolArgs: { expression: '10 / 0' }, error: new Error('Division by zero'),
    });
    expect(response).toMatchObject({
      response_type: REFLECT_AND_RETRY_RESPONSE_TYPE,
      error_type: 'Error',
      error_details: 'Division by zero',
      retry_count: 1,
    });
    const guidance = response!['reflection_guidance'];
    expect(guidance).toContain('The call to tool `calculator` failed.');
    expect(guidance).toContain('Error: Division by zero');
    expect(guidance).toContain('"expression": "10 / 0"');
    expect(guidance).toContain('retry attempt **1 of 3**');
    expect(guidance).toContain('Invalid Parameters');
  });

  test('続けて失敗すると、1・2・3 と増える', async () => {
    const plugin = new ReflectAndRetryToolPlugin({ maxRetries: 3 });
    const counts = [];
    for (let i = 0; i < 3; i++) counts.push((await fail(plugin))!['retry_count']);
    expect(counts).toEqual([1, 2, 3]);
  });

  test('引数が空なら {}', async () => {
    expect((await fail(new ReflectAndRetryToolPlugin()))!['reflection_guidance']).toContain('```json\n{}\n```');
  });

  test('上限を超えたら、もとのエラーを投げる', async () => {
    const plugin = new ReflectAndRetryToolPlugin({ maxRetries: 2 });
    await fail(plugin);
    await fail(plugin);
    const error = new Error('Err 3 - Fatal');
    await expect(fail(plugin, { error })).rejects.toBe(error);
  });

  test('throwExceptionIfRetryExceeded が false なら、もう使うなという結果を返す', async () => {
    const plugin = new ReflectAndRetryToolPlugin({ maxRetries: 2, throwExceptionIfRetryExceeded: false });
    const tool = newTool('flaky_tool');
    await fail(plugin, { tool });
    await fail(plugin, { tool });
    const exceeded = await fail(plugin, { tool, toolArgs: { param: 'xyz' } });
    expect(exceeded).toMatchObject({ response_type: REFLECT_AND_RETRY_RESPONSE_TYPE, retry_count: 2 });
    expect(exceeded!['reflection_guidance']).toContain('failed consecutively 2 times and the retry limit has been exceeded');
    expect(exceeded!['reflection_guidance']).toContain('Do not attempt to use the `flaky_tool` tool again for this task.');
  });

  test('maxRetries が 0 なら、1 回目で上限を超える', async () => {
    const error = new Error('Zero retry instant error');
    await expect(fail(new ReflectAndRetryToolPlugin({ maxRetries: 0 }), { error })).rejects.toBe(error);

    const soft = await fail(new ReflectAndRetryToolPlugin({ maxRetries: 0, throwExceptionIfRetryExceeded: false }));
    expect(soft!['retry_count']).toBe(0);
    expect(soft!['reflection_guidance']).toContain('Do not attempt to use the `sampleTool`');
  });

  test('外から止めたために投げられたものは、数えない', async () => {
    const controller = new AbortController();
    const abortError = new Error('Operation aborted');
    abortError.name = 'AbortError';
    controller.abort(abortError);
    const { toolContext } = newContext({ invocationId: 'inv-cancelled', abortSignal: controller.signal });

    // 上限 0 でも投げない。続く後の口でも、何もしない
    const zero = new ErrorFieldPlugin({ maxRetries: 0 });
    expect(await fail(zero, { toolContext, error: abortError })).toBeUndefined();
    expect(await finish(zero, { error: abortError.message }, { toolContext })).toBeUndefined();
    expect(zero.extracted).toHaveLength(0);

    // 数は増えも消えもしない
    const plugin = new ReflectAndRetryToolPlugin({ trackingScope: TrackingScope.GLOBAL });
    expect((await fail(plugin))!['retry_count']).toBe(1);
    expect(await fail(plugin, { toolContext, error: abortError })).toBeUndefined();
    expect(await finish(plugin, { error: abortError.message }, { toolContext })).toBeUndefined();
    expect((await fail(plugin))!['retry_count']).toBe(2);
  });
});

describe('道具の後（afterToolCallback）', () => {
  test('成功したら undefined を返し、数を 0 に戻す', async () => {
    const plugin = new ReflectAndRetryToolPlugin();
    await fail(plugin);
    expect(await finish(plugin, { output: 'Success result' })).toBeUndefined();
    expect((await fail(plugin))!['retry_count']).toBe(1);
  });

  test('自分の返した結果が回ってきたら、数を戻さない', async () => {
    const plugin = new ReflectAndRetryToolPlugin();
    const first = await fail(plugin);
    expect(first!['retry_count']).toBe(1);
    expect(await finish(plugin, first)).toBeUndefined();
    expect((await fail(plugin))!['retry_count']).toBe(2);
  });

  test('結果が null でも undefined でも、投げない', async () => {
    const plugin = new ReflectAndRetryToolPlugin();
    expect(await finish(plugin, null)).toBeUndefined();
    expect(await finish(plugin, undefined)).toBeUndefined();
  });

  test('既定の extractErrorFromResult は、いつも undefined', async () => {
    const { toolContext } = newContext();
    const result = { error: 'でも、投げてはいない' };
    expect(await new ReflectAndRetryToolPlugin().extractErrorFromResult({ tool: newTool(), toolArgs: {}, toolContext, result })).toBeUndefined();
  });

  test('extractErrorFromResult が値を返せば、投げたときと同じ道を通り、同じ数え方をする', async () => {
    const plugin = new ErrorFieldPlugin();
    const first = await finish(plugin, { error: 'Invalid query' });
    expect(first).toMatchObject({ response_type: REFLECT_AND_RETRY_RESPONSE_TYPE, error_type: 'ToolError', retry_count: 1 });
    expect(first!['reflection_guidance']).toContain('Invalid query');
    expect((await fail(plugin))!['retry_count']).toBe(2);
    expect(await finish(plugin, { ok: true })).toBeUndefined();
    expect((await finish(plugin, { error: 'again' }))!['retry_count']).toBe(1);
  });

  test('ただのオブジェクトは JSON にして書き、上限を超えたら Error に包んで投げる', async () => {
    const plainError = { status: 'error', error: 'Custom error payload' };
    const plugin = new ErrorFieldPlugin({ maxRetries: 1 });
    const first = await finish(plugin, plainError);
    expect(first!['error_details']).toBe(JSON.stringify(plainError));
    const thrown = await finish(plugin, plainError).catch((e: unknown) => e);
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe(JSON.stringify(plainError));
    expect((thrown as Error).cause).toBe(plainError);
  });

  test('JSON にできない引数やエラーでも、投げない', async () => {
    const circular: Record<string, unknown> = { error: 'cyclic' };
    circular['cycle'] = circular;
    const nullProto: Record<string, unknown> = Object.create(null);
    nullProto['error'] = 'null-proto';
    nullProto['cycle'] = nullProto;
    const throwing = {
      error: 'bad-getters',
      get message() { throw new Error('message getter failed'); },
      toString() { throw new Error('toString failed'); },
    };
    const plugin = new ErrorFieldPlugin({ maxRetries: 5 });
    for (const result of [circular, nullProto, throwing as Record<string, unknown>]) {
      const response = await finish(plugin, result, { toolArgs: { id: BigInt(1) } });
      expect(response!['error_details']).toBe('[unserializable]');
      expect(response!['reflection_guidance']).toContain('**Tool Arguments Used:**\n```json\n[unserializable]\n```');
    }
  });
});

describe('どこまでを 1 続きと数えるか', () => {
  test('INVOCATION なら、実行ごとに別', async () => {
    const plugin = new ReflectAndRetryToolPlugin();
    const a = newContext({ invocationId: 'A' }).toolContext;
    await fail(plugin, { toolContext: a });
    expect((await fail(plugin, { toolContext: a }))!['retry_count']).toBe(2);
    expect((await fail(plugin, { toolContext: newContext({ invocationId: 'B' }).toolContext }))!['retry_count']).toBe(1);
  });

  test('GLOBAL なら、実行をまたいで足す', async () => {
    const plugin = new ReflectAndRetryToolPlugin({ trackingScope: TrackingScope.GLOBAL });
    expect((await fail(plugin, { toolContext: newContext({ invocationId: 'A' }).toolContext }))!['retry_count']).toBe(1);
    expect((await fail(plugin, { toolContext: newContext({ invocationId: 'B' }).toolContext }))!['retry_count']).toBe(2);
  });

  test('道具ごとに別。1 つが成功しても、ほかの道具の数は残る', async () => {
    const plugin = new ReflectAndRetryToolPlugin();
    const [a, b] = [newTool('alpha'), newTool('beta')];
    await fail(plugin, { tool: a });
    expect((await fail(plugin, { tool: b }))!['retry_count']).toBe(1);
    await finish(plugin, { ok: true }, { tool: a });
    expect((await fail(plugin, { tool: b }))!['retry_count']).toBe(2);
  });
});

describe('助言の差し替え', () => {
  test('文字。空の文字も、そのまま使う', async () => {
    const plugin = new ReflectAndRetryToolPlugin({
      maxRetries: 1, throwExceptionIfRetryExceeded: false,
      reflectionGuidance: 'Custom retry guidance.', retryExceededGuidance: '',
    });
    const error = new Error('Timed out');
    const rest = { response_type: REFLECT_AND_RETRY_RESPONSE_TYPE, error_type: 'Error', error_details: 'Timed out', retry_count: 1 };
    expect(await fail(plugin, { error })).toEqual({ ...rest, reflection_guidance: 'Custom retry guidance.' });
    expect(await fail(plugin, { error })).toEqual({ ...rest, reflection_guidance: '' });
  });

  test('関数。失敗の中身と、既定の文が渡る。async でもよい', async () => {
    const seen: ToolReflectionContext[] = [];
    const plugin = new ReflectAndRetryToolPlugin({
      maxRetries: 1, throwExceptionIfRetryExceeded: false,
      reflectionGuidance: (ctx) => { seen.push(ctx); return `${ctx.defaultGuidance}\nNever retry 404s.`; },
      retryExceededGuidance: async (ctx) => `Async exceeded ${ctx.toolName} ${ctx.retryCount}/${ctx.maxRetries}`,
    });
    const tool = newTool('lookupTool');
    const toolArgs = { itemId: 'item-1' };
    const { toolContext } = newContext();
    const error = new Error('Not found');
    const first = await fail(plugin, { tool, toolArgs, toolContext, error });
    const standard = await fail(new ReflectAndRetryToolPlugin({ maxRetries: 1 }), { tool, toolArgs, error });
    expect(seen).toEqual([{
      toolName: 'lookupTool', toolArgs, error, errorDetails: 'Error: Not found', retryCount: 1, maxRetries: 1, toolContext,
      defaultGuidance: standard!['reflection_guidance'],
    }]);
    expect(first!['reflection_guidance']).toBe(`${standard!['reflection_guidance']}\nNever retry 404s.`);
    expect((await fail(plugin, { tool, toolArgs, toolContext, error }))!['reflection_guidance']).toBe('Async exceeded lookupTool 1/1');
  });

  test('関数が文字でないものを返したら TypeError', async () => {
    const plugin = new ReflectAndRetryToolPlugin({ reflectionGuidance: (() => null) as unknown as () => string });
    await expect(fail(plugin)).rejects.toThrow(new TypeError('Guidance must be a string, got null.'));
  });

  test('投げる設定なら、超えたときの助言の関数は呼ばない', async () => {
    const provider = vi.fn(() => 'unused');
    const plugin = new ReflectAndRetryToolPlugin({ maxRetries: 0, retryExceededGuidance: provider });
    await expect(fail(plugin)).rejects.toThrow('boom');
    expect(provider).not.toHaveBeenCalled();
  });

  test('継いだクラスは、getToolRetryExceedMsg を 3 つの引数で呼べる', async () => {
    class ShortCircuitPlugin extends ReflectAndRetryToolPlugin {
      protected override async handleToolError(tool: BaseTool, toolArgs: Record<string, unknown>, _toolContext: Context, error: unknown) {
        return this.getToolRetryExceedMsg(tool, toolArgs, error);
      }
    }
    const response = await fail(new ShortCircuitPlugin());
    expect(response!['retry_count']).toBe(3);
    expect(response!['reflection_guidance']).toContain('Error: boom');
  });
});

describe('Runner に付けて動かす', () => {
  const add = () => {
    const calls: unknown[] = [];
    const tool = new FunctionTool({
      name: 'increase',
      description: 'Increases x by 1.',
      parameters: z.object({ x: z.number() }),
      execute: ({ x }) => { calls.push(x); return { result: x + 1 }; },
    });
    return { tool, calls };
  };

  test('プラグインが無ければ、モデルに渡るのは { error } だけ', async () => {
    const { ask } = await newRunner([call('flakyTool'), say('done')], [flaky()], []);
    expect(responsesOf(await ask())).toEqual([{ error: "Error in tool 'flakyTool': tool failed" }]);
  });

  test('投げた理由が結果としてモデルに渡り、モデルが直した引数で呼び直す。道具を呼び直すのはプラグインではない', async () => {
    const { tool, calls } = add();
    const { llm, ask } = await newRunner(
      [call('increase', { x: 'one' }), call('increase', { x: 1 }), say('2')], [tool], [new ReflectAndRetryToolPlugin()],
    );
    const events = await ask();
    const [first, second] = responsesOf(events);
    expect(first).toMatchObject({ response_type: REFLECT_AND_RETRY_RESPONSE_TYPE, retry_count: 1 });
    expect(second).toEqual({ result: 2 });
    expect(calls).toEqual([1]);
    // 2 回目の依頼の最後の発言に、助言の入った結果がそのまま入っている
    expect(llm.requests[1]!.contents.at(-1)!.parts![0]!.functionResponse!.response).toEqual(first);
    expect(events.at(-1)!.content!.parts![0]!.text).toBe('2');
  });

  test('無い道具の名前でも、同じ道を通ってやり直せる', async () => {
    const { tool, calls } = add();
    const { ask } = await newRunner(
      [call('increaseByOne', { x: 1 }), call('increase', { x: 1 }), say('Result is 2')], [tool], [new ReflectAndRetryToolPlugin()],
    );
    const events = await ask();
    expect(getFunctionCalls(events[0]!)[0]!.name).toBe('increaseByOne');
    const reflection = responsesOf(events)[0]!;
    expect(reflection['retry_count']).toBe(1);
    expect(reflection['reflection_guidance']).toContain('Wrong Function Name');
    expect(calls).toEqual([1]);
  });

  test('上限を超えて投げると、エラーの出来事になって終わる', async () => {
    const { llm, ask } = await newRunner(
      [call('flakyTool'), call('flakyTool'), say('届かない')], [flaky()], [new ReflectAndRetryToolPlugin({ maxRetries: 1 })],
    );
    const events = await ask();
    expect(events.at(-1)!.errorCode).toBe('UNKNOWN_ERROR');
    expect(events.at(-1)!.errorMessage).toContain('tool failed');
    expect(llm.requests).toHaveLength(2);
  });

  test('同じ返事の中の 2 つの失敗は、1・2 と数える', async () => {
    const both: LlmResponse = { content: { role: 'model', parts: [
      { functionCall: { name: 'flakyTool', args: { n: 1 } } }, { functionCall: { name: 'flakyTool', args: { n: 2 } } },
    ] } };
    const { ask } = await newRunner([both, say('done')], [flaky()], [new ReflectAndRetryToolPlugin()]);
    expect(responsesOf(await ask()).map((r) => r['retry_count'])).toEqual([1, 2]);
  });

  test('実行が終わると、INVOCATION の数は消え、GLOBAL の数は残る', async () => {
    const run = async (plugin: ReflectAndRetryToolPlugin) => {
      const { ask } = await newRunner([call('flakyTool'), call('flakyTool'), say('done')], [flaky()], [plugin]);
      const events = await ask();
      return newContext({ invocationId: events[0]!.invocationId }).toolContext;
    };
    const perRun = new ReflectAndRetryToolPlugin();
    expect((await fail(perRun, { tool: flaky(), toolContext: await run(perRun) }))!['retry_count']).toBe(1);

    const global = new ReflectAndRetryToolPlugin({ maxRetries: 5, trackingScope: TrackingScope.GLOBAL });
    expect((await fail(global, { tool: flaky(), toolContext: await run(global) }))!['retry_count']).toBe(3);

    // getScopeKey を上書きしたとき: 実行の id が入る鍵は消え、入らない鍵は残る
    class PerUserRun extends ReflectAndRetryToolPlugin {
      protected override getScopeKey(c: Context) { return `${c.userId}:${c.invocationId}`; }
    }
    const perUserRun = new PerUserRun();
    expect((await fail(perUserRun, { tool: flaky(), toolContext: await run(perUserRun) }))!['retry_count']).toBe(1);
    class PerUser extends ReflectAndRetryToolPlugin {
      protected override getScopeKey(c: Context) { return `user:${c.userId}`; }
    }
    const perUser = new PerUser();
    expect((await fail(perUser, { tool: flaky(), toolContext: await run(perUser) }))!['retry_count']).toBe(3);
  });

  test('実行が投げたとき（onRunErrorCallback）も、数を消す', async () => {
    const plugin = new ReflectAndRetryToolPlugin();
    const { invocationContext, toolContext } = newContext({ invocationId: 'inv-run-error' });
    await fail(plugin, { toolContext });
    await plugin.onRunErrorCallback({ invocationContext, error: new Error('fatal run error') });
    expect((await fail(plugin, { toolContext }))!['retry_count']).toBe(1);
  });

  test('片付けは、先に並んだ数え上げの後に動く', async () => {
    const plugin = new ReflectAndRetryToolPlugin();
    const { invocationContext, toolContext } = newContext();
    await Promise.all([fail(plugin, { toolContext }), plugin.afterRunCallback({ invocationContext })]);
    expect((await fail(plugin, { toolContext }))!['retry_count']).toBe(1);
  });

  test('片付けで getScopeKey が投げても、警告するだけで、後ろのプラグインも動く', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    class PerCall extends ReflectAndRetryToolPlugin {
      protected override getScopeKey({ functionCallId }: Context): string {
        if (!functionCallId) throw new TypeError('functionCallId is required for scope key');
        return functionCallId;
      }
    }
    let after = 0;
    class Sibling extends BasePlugin {
      override async afterRunCallback() { after++; }
    }
    const { ask } = await newRunner([say('completed cleanly')], [], [new PerCall(), new Sibling('sibling')]);
    expect((await ask()).at(-1)!.content!.parts![0]!.text).toBe('completed cleanly');
    expect(after).toBe(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('functionCallId is required for scope key'));
  });
});

describe('LoggingPlugin と一緒に付ける', () => {
  test('やり直しの結果は、エラーの文 → 種類 → 決まった文 の順で、失敗の文にする。決める関数より先', () => {
    const classify = (rest: Record<string, unknown>) => classifyToolResultError({
      tool: newTool(), toolArgs: {}, toolContext: newContext().toolContext,
      result: { response_type: REFLECT_AND_RETRY_RESPONSE_TYPE, ...rest },
      toolResultClassifier: () => ({ status: 'OK' }),
    });
    expect(classify({ error_details: 'why', error_type: 'Error' })).toBe('why');
    expect(classify({ error_details: '', error_type: 'Error' })).toBe('Error');
    expect(classify({})).toBe('Tool raised an error that ReflectAndRetryToolPlugin handled.');
    expect(classify({ response_type: 'other', error_details: 'why' })).toBeNull();
  });

  test.each([true, false])('どちらを先に付けても、失敗は TOOL ERROR が 1 回だけ（ログが先: %s）', async (loggingFirst) => {
    const lines: string[] = [];
    const info = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
    setLogger({ setLogLevel() {}, log() {}, debug() {}, info, warn() {}, error() {} });
    const plugins = [new LoggingPlugin(), new ReflectAndRetryToolPlugin()];
    const { ask } = await newRunner([call('flakyTool'), say('done')], [flaky()], loggingFirst ? plugins : plugins.reverse());
    await ask();
    expect(lines.filter((l) => l.includes('TOOL ERROR'))).toHaveLength(1);
    expect(lines.filter((l) => l.includes('TOOL COMPLETED'))).toHaveLength(0);
    expect(lines.some((l) => l.includes('tool failed'))).toBe(true);
  });
});
