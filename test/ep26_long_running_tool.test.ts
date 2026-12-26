import { afterEach, describe, expect, test } from 'vitest';
import {
  BasePlugin,
  FunctionTool,
  InMemoryRunner,
  InvocationContext,
  LlmAgent,
  LoggingPlugin,
  LongRunningFunctionTool,
  PluginManager,
  ScriptedLlm,
  StreamingMode,
  createEvent,
  createSession,
  getFunctionCalls,
  getFunctionResponses,
  getLongRunningFunctionCalls,
  handleFunctionCallsAsync,
  isFinalResponse,
  resetLogger,
  setLogger,
} from '../src/index.ts';
import type { BaseTool, Content, Context, Event, FunctionCall, LlmResponse, SingleAfterToolCallback } from '../src/index.ts';

// 第 26 回「長く走るツール」。
// 本物は adk-js/core/src/tools/long_running_tool.ts と、印を付ける agents/llm_agent.ts の postprocess（2837〜2849 行）、
// 印の id を集める agents/functions.ts の getLongRunningFunctionCalls（99〜115 行）、結果を待たない所（654〜658・727〜745 行）。
// 確かめる中身は、本物のテスト core/test/tools/long_running_tool_test.ts・core/test/agents/functions_test.ts・llm_agent_test.ts の同じ場合に合わせた。

const LONG_RUNNING_INSTRUCTION = `\n\nNOTE: This is a long-running operation. Do not call this tool again if it has already returned some intermediate or pending status.`;

const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const say = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
const calls = (...functionCalls: FunctionCall[]): LlmResponse => ({
  content: { role: 'model', parts: functionCalls.map((functionCall) => ({ functionCall })) },
});

/** 長く走る道具。何を返すかを渡す */
const longTool = (name: string, execute: (args: unknown, toolContext?: Context) => unknown = () => undefined) =>
  new LongRunningFunctionTool({ name, description: `${name} の説明`, execute });
const quickTool = (name: string, result: unknown = 'done') =>
  new FunctionTool({ name, description: `${name} の説明`, execute: () => result });

/** 関数呼び出しを、エージェント無しで直接動かす */
const handle = (
  functionCalls: FunctionCall[],
  tools: BaseTool[],
  options: { plugins?: BasePlugin[]; afterToolCallbacks?: SingleAfterToolCallback[] } = {},
) =>
  handleFunctionCallsAsync({
    invocationContext: new InvocationContext({
      invocationId: 'inv_123',
      session: createSession({ id: 's1', appName: 'app' }),
      agent: new LlmAgent({ name: 'test_agent', model: new ScriptedLlm({ responses: [] }) }),
      pluginManager: new PluginManager(options.plugins ?? []),
    }),
    functionCallEvent: createEvent({ content: calls(...functionCalls).content }),
    toolsDict: Object.fromEntries(tools.map((tool) => [tool.name, tool])),
    afterToolCallbacks: options.afterToolCallbacks,
  });

/** Runner で 1 回動かす。出来事と、モデルが受け取った依頼と、会話に残った出来事を返す */
const run = async (tools: BaseTool[], responses: (LlmResponse | LlmResponse[])[], options: { plugins?: BasePlugin[]; streamingMode?: StreamingMode } = {}) => {
  const model = new ScriptedLlm({ responses });
  const runner = new InMemoryRunner({ agent: new LlmAgent({ name: 'test_agent', model, tools }), appName: 'app', plugins: options.plugins });
  await runner.sessionService.createSession({ appName: 'app', userId: 'u1', sessionId: 's1' });
  const events: Event[] = [];
  const runConfig = options.streamingMode === undefined ? undefined : { streamingMode: options.streamingMode };
  for await (const event of runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user('お願い'), runConfig })) {
    events.push(event);
  }
  const session = await runner.sessionService.getSession({ appName: 'app', userId: 'u1', sessionId: 's1' });
  return { events, model, saved: session!.events };
};

afterEach(() => resetLogger());

describe('isLongRunning（BaseTool・FunctionTool）', () => {
  test('何も渡さなければ false', () => {
    expect(quickTool('t').isLongRunning).toBe(false);
  });

  test('FunctionTool に isLongRunning: true を渡せば true。ただし、説明文は変わらない', () => {
    const tool = new FunctionTool({ name: 't', description: 'Does something.', execute: () => 'done', isLongRunning: true });
    expect(tool.isLongRunning).toBe(true);
    expect(tool._getDeclaration().description).toBe('Does something.');
  });
});

describe('LongRunningFunctionTool', () => {
  const make = (description: string, isLongRunning?: boolean) =>
    new LongRunningFunctionTool({ name: 'my_tool', description, execute: async () => 42, isLongRunning });

  test('isLongRunning は true。false を渡しても true', () => {
    expect(make('Does something.').isLongRunning).toBe(true);
    expect(make('Does something.', false).isLongRunning).toBe(true);
  });

  test('宣言の説明の後ろに、もう一度呼ばないでという文を足す', () => {
    expect(make('Does something.')._getDeclaration().description).toBe('Does something.' + LONG_RUNNING_INSTRUCTION);
  });

  test('説明が空なら、頭の空行を除いた文だけになる', () => {
    expect(make('')._getDeclaration().description).toBe(LONG_RUNNING_INSTRUCTION.trimStart());
  });

  test('何回呼んでも、足す文は 1 つ。道具の description そのものは変わらない', () => {
    const tool = make('Does something.');
    tool._getDeclaration();
    expect(tool._getDeclaration().description).toBe('Does something.' + LONG_RUNNING_INSTRUCTION);
    expect(tool.description).toBe('Does something.');
  });

  test('名前は変わらない。FunctionTool なので、runAsync は渡した関数を動かす', async () => {
    const tool = make('Computes a value.');
    expect(tool).toBeInstanceOf(FunctionTool);
    expect(tool._getDeclaration().name).toBe('my_tool');
    expect(await tool.runAsync({ args: {} })).toBe(42);
  });

  test('モデルが受け取る依頼の宣言に、足した文が入っている', async () => {
    const { model } = await run([longTool('start_job')], [say('こんにちは')]);
    expect(model.requests[0]!.config?.tools?.[0]?.functionDeclarations?.[0]?.description).toBe('start_job の説明' + LONG_RUNNING_INSTRUCTION);
  });
});

describe('getLongRunningFunctionCalls', () => {
  const toolsDict = { longTool: longTool('longTool'), shortTool: quickTool('shortTool') };

  test('長く走る道具の呼び出しの id だけを集める', () => {
    const ids = getLongRunningFunctionCalls([{ name: 'longTool', id: 'call-1' }, { name: 'shortTool', id: 'call-2' }], toolsDict);
    expect([...ids]).toEqual(['call-1']);
  });

  test('辞書に無い名前・id の無い呼び出しは入れない。toString のような名前でも落ちない', () => {
    const ids = getLongRunningFunctionCalls([{ name: 'nothing', id: 'c1' }, { name: 'longTool' }, { name: 'toString', id: 'c3' }, { id: 'c4' }], toolsDict);
    expect(ids.size).toBe(0);
  });
});

describe('handleFunctionCallsAsync（長く走る道具の結果）', () => {
  test.each([undefined, null])('%s を返したら、出来事を作らない（null）', async (value) => {
    expect(await handle([{ id: 'c1', name: 'silent', args: {} }], [longTool('silent', () => value)])).toBeNull();
  });

  test.each([
    ['', { result: '' }],
    [0, { result: 0 }],
    [false, { result: false }],
    [{ status: 'pending' }, { status: 'pending' }],
  ])('%j を返したら、結果の出来事を作る', async (value, response) => {
    const event = await handle([{ id: 'c1', name: 'job', args: {} }], [longTool('job', () => value)]);
    expect(getFunctionResponses(event!)).toEqual([{ id: 'c1', name: 'job', response }]);
  });

  test('ふつうの道具は、何も返さなくても { result: … } の出来事になる（前と同じ）', async () => {
    const event = await handle([{ id: 'c1', name: 'quick', args: {} }], [quickTool('quick', null)]);
    expect(getFunctionResponses(event!)).toEqual([{ id: 'c1', name: 'quick', response: { result: null } }]);
  });

  test('同時に 2 つ頼まれたら、返した方の結果だけが入る', async () => {
    const event = await handle(
      [{ id: 'c1', name: 'silent', args: {} }, { id: 'c2', name: 'quick', args: {} }],
      [longTool('silent'), quickTool('quick')],
    );
    expect(getFunctionResponses(event!).map((response) => response.id)).toEqual(['c2']);
  });

  test.each<[string, (toolContext: Context) => void, object]>([
    ['stateDelta', (c) => c.state.set('jobStarted', true), { stateDelta: { jobStarted: true } }],
    ['skipSummarization', (c) => { c.actions.skipSummarization = true; }, { skipSummarization: true }],
    ['transferToAgent', (c) => { c.actions.transferToAgent = 'other_agent'; }, { transferToAgent: 'other_agent' }],
  ])('何も返さなくても、%s を書いたら、中身の無い出来事で運ぶ', async (_label, mutate, expected) => {
    const event = await handle([{ id: 'c1', name: 'job', args: {} }], [longTool('job', (_args, toolContext) => { mutate(toolContext!); })]);
    expect(event!.content).toBeUndefined();
    expect(event!.actions).toMatchObject(expected);
    expect(event!.author).toBe('test_agent');
    expect(event!.invocationId).toBe('inv_123');
  });

  test('何も返さない道具が書いた actions は、同時に動いた道具の出来事に重なる', async () => {
    const event = await handle(
      [{ id: 'c1', name: 'job', args: {} }, { id: 'c2', name: 'quick', args: {} }],
      [longTool('job', (_args, toolContext) => { toolContext!.state.set('jobStarted', true); }), quickTool('quick')],
    );
    expect(getFunctionResponses(event!)).toHaveLength(1);
    expect(event!.actions.stateDelta).toEqual({ jobStarted: true });
  });

  test('道具が投げたら、長く走る道具でも、エラーの結果になる', async () => {
    const event = await handle([{ id: 'c1', name: 'job', args: {} }], [longTool('job', () => { throw new Error('だめ'); })]);
    expect(getFunctionResponses(event!)[0]!.response).toEqual({ error: "Error in tool 'job': だめ" });
  });

  test('何も返さなくても、道具の後のプラグインは {} を受け取る。出来事は作らないまま', async () => {
    let seen: unknown;
    class Inspect extends BasePlugin {
      override async afterToolCallback({ result }: { result: Record<string, unknown> }) {
        seen = result;
        return undefined;
      }
    }
    expect(await handle([{ id: 'c1', name: 'silent', args: {} }], [longTool('silent')], { plugins: [new Inspect('inspect')] })).toBeNull();
    expect(seen).toStrictEqual({});
  });

  test('道具の後のコールバックが値を返せば、それが結果になる', async () => {
    const event = await handle([{ id: 'c1', name: 'silent', args: {} }], [longTool('silent')], {
      afterToolCallbacks: [() => ({ status: '受け付けました' })],
    });
    expect(getFunctionResponses(event!)[0]!.response).toEqual({ status: '受け付けました' });
  });
});

describe('印（Event の longRunningToolIds）', () => {
  test('途中の状態を返す道具: 印は関数呼び出しの出来事にだけ付き、モデルはもう 1 回呼ばれる', async () => {
    const { events, model, saved } = await run(
      [longTool('job', () => ({ status: 'pending' }))],
      [calls({ id: 'c1', name: 'job', args: {} }), say('受け付けました。')],
    );
    expect(model.requests).toHaveLength(2);
    expect(events.map((event) => event.longRunningToolIds)).toEqual([['c1'], [], []]);
    // 印は、会話にもそのまま残る（先頭は user の発言）
    expect(saved.map((event) => event.longRunningToolIds)).toEqual([[], ['c1'], [], []]);
    // 印の付いた出来事は「最後の答え」と判定されるが、流れはそこで終わらない
    expect(events.map(isFinalResponse)).toEqual([true, false, true]);
  });

  test('何も返さない道具: 関数呼び出しの出来事で終わり、モデルは 1 回だけ', async () => {
    const { events, model } = await run([longTool('job')], [calls({ id: 'c1', name: 'job', args: {} }), say('second turn')]);
    expect(model.requests).toHaveLength(1);
    expect(events).toHaveLength(1);
    expect(events[0]!.longRunningToolIds).toEqual(['c1']);
  });

  test('何も返さず skipSummarization を書いた道具: 中身の無い出来事で終わる', async () => {
    const tool = longTool('job', (_args, toolContext) => { toolContext!.actions.skipSummarization = true; });
    const { events, model } = await run([tool], [calls({ id: 'c1', name: 'job', args: {} }), say('second turn')]);
    expect(model.requests).toHaveLength(1);
    expect(events.at(-1)!.content).toBeUndefined();
    expect(events.at(-1)!.actions.skipSummarization).toBe(true);
  });

  test('ふつうの道具の呼び出しには、印は付かない。混ざっていれば、長く走る方の id だけ', async () => {
    const { events } = await run(
      [longTool('job', () => ({ status: 'pending' })), quickTool('quick')],
      [calls({ id: 'c1', name: 'quick', args: {} }), calls({ id: 'c2', name: 'quick', args: {} }, { id: 'c3', name: 'job', args: {} }), say('ok')],
    );
    const callEvents = events.filter((event) => getFunctionCalls(event).length > 0);
    expect(callEvents.map((event) => event.longRunningToolIds)).toEqual([[], ['c3']]);
  });

  test('モデルが id を付けなくても、手元で付けた id が印に入る', async () => {
    const { events } = await run([longTool('job', () => ({ status: 'pending' }))], [calls({ name: 'job', args: {} }), say('ok')]);
    const id = getFunctionCalls(events[0]!)[0]!.id!;
    expect(id).toMatch(/^adk-/);
    expect(events[0]!.longRunningToolIds).toEqual([id]);
    expect(getFunctionResponses(events[1]!)[0]!.id).toBe(id);
  });

  test('細切れ（partial）には付けない。最後の出来事にだけ付く', async () => {
    const call = { id: 'c1', name: 'job', args: {} };
    const { events } = await run(
      [longTool('job', () => ({ status: 'pending' }))],
      [[{ ...calls(call), partial: true }, calls(call)], say('ok')],
      { streamingMode: StreamingMode.SSE },
    );
    expect(events.slice(0, 2).map((event) => [event.partial, event.longRunningToolIds])).toEqual([[true, []], [undefined, ['c1']]]);
  });

  test('LoggingPlugin は、印を Long Running Tools の行に書く', async () => {
    const lines: string[] = [];
    setLogger({ log: () => {}, debug: () => {}, info: (...args) => lines.push(args.join(' ')), warn: () => {}, error: () => {}, setLogLevel: () => {} });
    await run([longTool('job')], [calls({ id: 'c1', name: 'job', args: {} })], { plugins: [new LoggingPlugin()] });
    expect(lines.filter((line) => line.includes('Long Running Tools: c1'))).toHaveLength(1);
  });
});
