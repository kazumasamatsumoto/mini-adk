import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  BasePlugin,
  Context,
  FunctionTool,
  InMemoryRunner,
  InvocationContext,
  LlmAgent,
  LogLevel,
  LoggingPlugin,
  ScriptedLlm,
  StreamingMode,
  createEvent,
  createSession,
  getLogger,
  logger,
  resetLogger,
  setLogLevel,
  setLogger,
  toolResultClassification,
} from '../src/index.ts';
import type {
  BaseTool,
  Content,
  LlmResponse,
  Logger,
  RunConfig,
  ToolResultClassification,
  ToolResultClassifier,
} from '../src/index.ts';

// 第 23 回「ログを取るプラグインを作る。モデル・ツール・Event の前後で何が見えるか」。
// 本物は adk-js/core/src/plugins/logging_plugin.ts・_callback_helpers.ts・utils/logger.ts。
// 確かめる中身は、本物のテスト core/test/plugins/logging_plugin_test.ts の同じ場合に合わせた
// （ワークフローのノード・ReflectAndRetryToolPlugin・finishReason・turnComplete の場合は、mini-adk に相手がまだ無いので除いた）。

const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const model = (text: string): Content => ({ role: 'model', parts: [{ text }] });
const say = (text: string): LlmResponse => ({ content: model(text) });
const call = (name: string, args: Record<string, unknown> = {}): LlmResponse => ({
  content: { role: 'model', parts: [{ functionCall: { id: 'fc-1', name, args } }] },
});

let infoCalls: string[];
let warnCalls: string[];

/** 書いた行を配列にためる logger */
function makeMockLogger(): Logger {
  const push = (to: string[]) => (...args: unknown[]) => { to.push(args.map(String).join(' ')); };
  return { setLogLevel() {}, log() {}, debug() {}, info: push(infoCalls), warn: push(warnCalls), error() {} };
}

beforeEach(() => {
  infoCalls = [];
  warnCalls = [];
  setLogger(makeMockLogger());
});
afterEach(() => {
  resetLogger();
  vi.restoreAllMocks();
});

const out = () => infoCalls.join('\n');
/** 色と名前を外した、書いた行 */
const lines = () => infoCalls.map((l) => l.replace(/^\u001b\[90m\[[^\]]+\] /, '').replace(/\u001b\[0m$/, ''));
/** 見出しの行（字下げの無い行）だけ */
const heads = () => lines().filter((l) => !l.startsWith(' '));

const agent = new LlmAgent({ name: 'test_agent', model: new ScriptedLlm({ responses: [] }) });
const session = createSession({ id: 'session-1', appName: 'test-app', userId: 'user-1' });
const box = (branch?: string) => new InvocationContext({ invocationId: 'inv-1', session, agent, branch });
const invocationContext = box();
const callbackContext = new Context({ invocationContext });
const newToolContext = () => new Context({ invocationContext, functionCallId: 'fc-1' });
const named = (name: string): BaseTool => new FunctionTool({ name, description: name, execute: () => 'ok' });
const tool = named('my_tool');

describe('logger', () => {
  test('既定の logger は、レベルと時刻を付けて console に書く。DEBUG は書かない', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    resetLogger();
    logger.info('a', 'b');
    logger.debug('c');
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0]![0]).toMatch(/^INFO: \[ADK\] \d{4}-\d\d-\d\dT[\d:.]+Z a b$/);
    expect(debug).not.toHaveBeenCalled();
  });

  test('setLogLevel で、書く境目を変える', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    resetLogger();
    setLogLevel(LogLevel.WARN);
    logger.info('x');
    logger.warn('y');
    expect(info).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  test('先に取り出しておいた logger も、あとから差し替えた先に書く', () => {
    const held = logger;
    const own = makeMockLogger();
    setLogger(own);
    held.info('届く');
    expect(infoCalls).toEqual(['届く']);
    expect(getLogger()).toBe(own);
  });

  test('null を渡すと、何も書かない', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    setLogger(null);
    logger.info('x');
    expect(info).not.toHaveBeenCalled();
    expect(infoCalls).toEqual([]);
  });
});

describe('LoggingPlugin の作り方', () => {
  test('名前の既定は logging_plugin。文字でも、options でも変えられる', () => {
    expect(new LoggingPlugin().name).toBe('logging_plugin');
    expect(new LoggingPlugin('custom_name').name).toBe('custom_name');
    expect(new LoggingPlugin({ name: 'options-name' }).name).toBe('options-name');
    expect(new LoggingPlugin('first', { name: 'second' }).name).toBe('first');
  });

  test('1 行ごとに、灰色の印とプラグインの名前を付けて、logger.info に渡す', async () => {
    await new LoggingPlugin('mine').beforeRunCallback({ invocationContext });
    expect(infoCalls[0]).toBe('\u001b[90m[mine] 🏃 INVOCATION STARTING\u001b[0m');
  });
});

describe('実行とエージェントの口', () => {
  test('onUserMessageCallback: 質問と、どの会話の・誰の実行かを書き、undefined を返す', async () => {
    const result = await new LoggingPlugin().onUserMessageCallback({ invocationContext, userMessage: user('hello world') });
    expect(result).toBeUndefined();
    expect(lines()).toEqual([
      '🚀 USER MESSAGE RECEIVED',
      '   Invocation ID: inv-1',
      '   Session ID: session-1',
      '   User ID: user-1',
      '   App Name: test-app',
      '   Root Agent: test_agent',
      "   User Content: text: 'hello world'",
    ]);
  });

  test('枝（branch）があれば書く', async () => {
    const plugin = new LoggingPlugin();
    await plugin.onUserMessageCallback({ invocationContext: box('my-branch'), userMessage: user('m') });
    await plugin.beforeAgentCallback({ agent, callbackContext: new Context({ invocationContext: box('agent-branch') }) });
    expect(out()).toContain('Branch: my-branch');
    expect(out()).toContain('Branch: agent-branch');
  });

  test('beforeRunCallback・afterRunCallback', async () => {
    const plugin = new LoggingPlugin();
    expect(await plugin.beforeRunCallback({ invocationContext })).toBeUndefined();
    expect(await plugin.afterRunCallback({ invocationContext })).toBeUndefined();
    expect(lines()).toEqual([
      '🏃 INVOCATION STARTING', '   Invocation ID: inv-1', '   Starting Agent: test_agent',
      '✅ INVOCATION COMPLETED', '   Invocation ID: inv-1', '   Final Agent: test_agent',
    ]);
  });

  test('beforeAgentCallback・afterAgentCallback', async () => {
    const plugin = new LoggingPlugin();
    expect(await plugin.beforeAgentCallback({ agent, callbackContext })).toBeUndefined();
    expect(await plugin.afterAgentCallback({ agent, callbackContext })).toBeUndefined();
    expect(lines()).toEqual([
      '🤖 AGENT STARTING', '   Agent Name: test_agent', '   Invocation ID: inv-1',
      '🤖 AGENT COMPLETED', '   Agent Name: test_agent', '   Invocation ID: inv-1',
    ]);
  });
});

describe('モデルの口', () => {
  test('beforeModelCallback: モデルの名前・エージェント・指示文・道具の名前を書く。発言の列は書かない', async () => {
    const result = await new LoggingPlugin().beforeModelCallback({
      callbackContext,
      llmRequest: {
        model: 'haiku',
        contents: [user('秘密の質問')],
        config: { systemInstruction: 'You are a helpful assistant.' },
        toolsDict: { my_tool: tool, other: named('other') },
      },
    });
    expect(result).toBeUndefined();
    expect(lines()).toEqual([
      '🧠 LLM REQUEST',
      '   Model: haiku',
      '   Agent: test_agent',
      "   System Instruction: 'You are a helpful assistant.'",
      '   Available Tools: my_tool,other',
    ]);
  });

  test('モデルの名前が無ければ default。指示文も道具も無ければ、その行は無い', async () => {
    await new LoggingPlugin().beforeModelCallback({ callbackContext, llmRequest: { contents: [] } });
    expect(lines()).toEqual(['🧠 LLM REQUEST', '   Model: default', '   Agent: test_agent']);
  });

  test('指示文は 200 文字まで。ちょうど 200 文字なら、切らない', async () => {
    const plugin = new LoggingPlugin();
    await plugin.beforeModelCallback({
      callbackContext,
      llmRequest: { contents: [], config: { systemInstruction: 'a'.repeat(200) + 'Z'.repeat(50) } },
    });
    expect(out()).toContain(`System Instruction: '${'a'.repeat(200)}...'`);
    expect(out()).not.toContain('Z');
    infoCalls.length = 0;
    await plugin.beforeModelCallback({
      callbackContext,
      llmRequest: { contents: [], config: { systemInstruction: 'a'.repeat(200) } },
    });
    expect(out()).toContain(`System Instruction: '${'a'.repeat(200)}'`);
  });

  test('afterModelCallback: 返事の中身を書く', async () => {
    const result = await new LoggingPlugin().afterModelCallback({ callbackContext, llmResponse: say('response text') });
    expect(result).toBeUndefined();
    expect(lines()).toEqual(['🧠 LLM RESPONSE', '   Agent: test_agent', "   Content: text: 'response text'"]);
  });

  test('errorCode があれば、中身の代わりにエラーを書く', async () => {
    await new LoggingPlugin().afterModelCallback({
      callbackContext,
      llmResponse: { ...say('unreachable-text'), errorCode: '500', errorMessage: 'Internal server error' },
    });
    expect(out()).toContain('ERROR - Code: 500');
    expect(out()).toContain('Error Message: Internal server error');
    expect(out()).not.toContain('Content:');
  });

  test('partial の返事は、errorCode があっても中身を書き、Partial と書く', async () => {
    await new LoggingPlugin().afterModelCallback({
      callbackContext,
      llmResponse: { ...say('partial-text'), partial: true, errorCode: 'MAX_TOKENS' },
    });
    expect(out()).toContain("Content: text: 'partial-text'");
    expect(out()).toContain('Partial: true');
    expect(out()).not.toContain('ERROR - Code');
  });

  test('使用量があれば書く', async () => {
    await new LoggingPlugin().afterModelCallback({
      callbackContext,
      llmResponse: { ...say('hello'), usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20 } },
    });
    expect(lines()).toContain('   Token Usage - Input: 10, Output: 20');
  });

  test('onModelErrorCallback: 投げられたエラーを書き、undefined を返す', async () => {
    const result = await new LoggingPlugin().onModelErrorCallback({
      callbackContext,
      llmRequest: { contents: [] },
      error: new Error('model exploded'),
    });
    expect(result).toBeUndefined();
    expect(lines()).toEqual(['🧠 LLM ERROR', '   Agent: test_agent', '   Error: Error: model exploded']);
  });
});

describe('道具の口', () => {
  test('beforeToolCallback: 名前・呼び出しの id・引数を書く', async () => {
    const result = await new LoggingPlugin().beforeToolCallback({ tool, toolArgs: { query: 'test' }, toolContext: newToolContext() });
    expect(result).toBeUndefined();
    expect(lines()).toEqual([
      '🔧 TOOL STARTING', '   Tool Name: my_tool', '   Agent: test_agent', '   Function Call ID: fc-1', '   Arguments: {"query":"test"}',
    ]);
  });

  test('引数と結果は 300 文字まで', async () => {
    const plugin = new LoggingPlugin();
    const big = { payload: 'a'.repeat(400) };
    await plugin.beforeToolCallback({ tool, toolArgs: big, toolContext: newToolContext() });
    await plugin.afterToolCallback({ tool, toolArgs: {}, toolContext: newToolContext(), result: big });
    const cut = `${JSON.stringify(big).slice(0, 300)}...}`;
    expect(out()).toContain(`Arguments: ${cut}`);
    expect(out()).toContain(`Result: ${cut}`);
  });

  test('afterToolCallback: 結果を COMPLETED と書く', async () => {
    const result = await new LoggingPlugin().afterToolCallback({
      tool, toolArgs: {}, toolContext: newToolContext(), result: { output: 'some result' },
    });
    expect(result).toBeUndefined();
    expect(lines()).toEqual([
      '🔧 TOOL COMPLETED', '   Tool Name: my_tool', '   Agent: test_agent', '   Function Call ID: fc-1', '   Result: {"output":"some result"}',
    ]);
  });

  test('error という名前の項目があるだけでは、失敗と見なさない', async () => {
    await new LoggingPlugin().afterToolCallback({
      tool, toolArgs: {}, toolContext: newToolContext(), result: { error: 'none', error_details: 'none' },
    });
    expect(heads()).toEqual(['🔧 TOOL COMPLETED']);
  });

  test('onToolErrorCallback: 引数とエラーを書き、undefined を返す', async () => {
    const result = await new LoggingPlugin().onToolErrorCallback({
      tool, toolArgs: { q: 'x' }, toolContext: newToolContext(), error: new Error('tool broke'),
    });
    expect(result).toBeUndefined();
    expect(lines()).toEqual([
      '🔧 TOOL ERROR', '   Tool Name: my_tool', '   Agent: test_agent', '   Function Call ID: fc-1', '   Arguments: {"q":"x"}', '   Error: Error: tool broke',
    ]);
  });

  test('BigInt・輪になった値・toString の無い値でも、投げずに書く', async () => {
    const plugin = new LoggingPlugin();
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    const bare = Object.assign(Object.create(null) as Record<string, unknown>, { n: 1n });
    for (const result of [{ n: 1n }, circular, bare]) {
      await plugin.afterToolCallback({ tool, toolArgs: {}, toolContext: newToolContext(), result });
    }
    expect(lines().filter((l) => l.includes('Result:'))).toEqual([
      '   Result: [object Object]', '   Result: [object Object]', '   Result: [unserializable]',
    ]);
  });
});

describe('失敗を 2 回書かない', () => {
  test('onToolError で書いた呼び出しは、afterTool で書かない', async () => {
    const plugin = new LoggingPlugin();
    const toolContext = newToolContext();
    await plugin.onToolErrorCallback({ tool, toolArgs: {}, toolContext, error: new Error('x') });
    await plugin.afterToolCallback({ tool, toolArgs: {}, toolContext, result: { error: 'x' } });
    expect(heads()).toEqual(['🔧 TOOL ERROR']);
  });

  test('印は 1 回で消える。別の呼び出しの結果は、ふつうに書く', async () => {
    const plugin = new LoggingPlugin();
    const failed = newToolContext();
    await plugin.onToolErrorCallback({ tool, toolArgs: {}, toolContext: failed, error: new Error('x') });
    await plugin.afterToolCallback({ tool, toolArgs: {}, toolContext: newToolContext(), result: { ok: true } });
    await plugin.afterToolCallback({ tool, toolArgs: {}, toolContext: failed, result: { error: 'x' } });
    await plugin.afterToolCallback({ tool, toolArgs: {}, toolContext: failed, result: { ok: true } });
    expect(heads()).toEqual(['🔧 TOOL ERROR', '🔧 TOOL COMPLETED', '🔧 TOOL COMPLETED']);
  });

  test('印はプラグインごと。ほかのプラグインの印は消さない', async () => {
    const [a, b] = [new LoggingPlugin('a'), new LoggingPlugin('b')];
    const toolContext = newToolContext();
    await a.onToolErrorCallback({ tool, toolArgs: {}, toolContext, error: new Error('x') });
    await b.afterToolCallback({ tool, toolArgs: {}, toolContext, result: { error: 'x' } });
    await a.afterToolCallback({ tool, toolArgs: {}, toolContext, result: { error: 'x' } });
    expect(heads()).toEqual(['🔧 TOOL ERROR', '🔧 TOOL COMPLETED']);
  });
});

describe('投げない失敗を見分ける', () => {
  const classifyStatusField: ToolResultClassifier = ({ result }) => {
    const { status, reason } = result as { status?: string; reason?: string };
    return status === 'ERROR' ? toolResultClassification({ status: 'ERROR', errorMessage: reason ?? null }) : null;
  };
  const after = (plugin: LoggingPlugin, result: Record<string, unknown>) =>
    plugin.afterToolCallback({ tool: named('appTool'), toolArgs: { q: 'x' }, toolContext: newToolContext(), result });

  test.each(['isError', 'is_error'])('結果の %s が true なら TOOL ERROR', async (key) => {
    await after(new LoggingPlugin(), { content: [], [key]: true });
    expect(heads()).toEqual(['🔧 TOOL ERROR']);
    expect(out()).toContain('Arguments: {"q":"x"}');
    expect(out()).toContain('Error: Tool returned an MCP result with isError=true.');
  });

  test('isError が true でなければ（文字の true など）COMPLETED', async () => {
    await after(new LoggingPlugin(), { isError: 'true' });
    expect(heads()).toEqual(['🔧 TOOL COMPLETED']);
  });

  test('toolResultClassifier が ERROR と決めれば TOOL ERROR。説明が無ければ、決まった文', async () => {
    const plugin = new LoggingPlugin({ toolResultClassifier: classifyStatusField });
    await after(plugin, { status: 'ERROR', reason: 'row not found' });
    await after(plugin, { status: 'ERROR' });
    expect(heads()).toEqual(['🔧 TOOL ERROR', '🔧 TOOL ERROR']);
    expect(out()).toContain('Error: row not found');
    expect(out()).toContain('Error: toolResultClassifier classified the tool result as an error.');
  });

  test('OK と決めれば、isError が true でも COMPLETED', async () => {
    await after(new LoggingPlugin({ toolResultClassifier: () => toolResultClassification({ status: 'OK' }) }), { isError: true });
    expect(heads()).toEqual(['🔧 TOOL COMPLETED']);
  });

  test.each<[string, ToolResultClassifier]>([
    ['投げる', () => { throw new Error('secret'); }],
    ['知らない status', () => ({ status: 'MAYBE' }) as unknown as ToolResultClassification],
    ['Promise を返す', () => Promise.resolve({ status: 'OK' }) as unknown as ToolResultClassification],
  ])('決める関数が %sなら、道具の名前だけを警告し、もとの決まりに戻る', async (_label, toolResultClassifier) => {
    await after(new LoggingPlugin({ toolResultClassifier }), { isError: true });
    expect(heads()).toEqual(['🔧 TOOL ERROR']);
    expect(warnCalls).toHaveLength(1);
    expect(warnCalls[0]).toContain('appTool');
    expect(warnCalls[0]).not.toContain('secret');
  });

  test('決める関数が使えない形なら、作るときに投げる', () => {
    const make = (toolResultClassifier: unknown) => () =>
      new LoggingPlugin({ toolResultClassifier: toolResultClassifier as ToolResultClassifier });
    expect(make('x')).toThrow('must be a function');
    expect(make(async () => null)).toThrow('must be synchronous');
    expect(make((_a: unknown, _b: unknown) => null)).toThrow('single');
  });

  test('toolResultClassification は、status と errorMessage を確かめて凍らせる', () => {
    expect(toolResultClassification({ status: 'OK' })).toEqual({ status: 'OK', errorMessage: null });
    expect(Object.isFrozen(toolResultClassification({ status: 'OK' }))).toBe(true);
    expect(() => toolResultClassification({ status: 'X' as 'OK' })).toThrow(RangeError);
    expect(() => toolResultClassification({ status: 'ERROR', errorMessage: 1 as unknown as string })).toThrow(RangeError);
  });
});

describe('出来事の口と、中身の書き方', () => {
  test('onEventCallback: id・author・中身・最後の答えかを書く', async () => {
    const result = await new LoggingPlugin().onEventCallback({
      invocationContext, event: createEvent({ id: 'event-1', author: 'test_agent', content: model('hello') }),
    });
    expect(result).toBeUndefined();
    expect(lines()).toEqual([
      '📢 EVENT YIELDED', '   Event ID: event-1', '   Author: test_agent', "   Content: text: 'hello'", '   Final Response: true',
    ]);
  });

  test('関数呼び出し・関数の結果・長く動く道具の id があれば書く。引数と結果の中身は書かない', async () => {
    const plugin = new LoggingPlugin();
    await plugin.onEventCallback({
      invocationContext,
      event: createEvent({ author: 'a', content: { role: 'model', parts: [{ text: ' 調べます ' }, { functionCall: { name: 'f1', args: { k: 'v' } } }] }, longRunningToolIds: ['tool-123'] }),
    });
    await plugin.onEventCallback({
      invocationContext,
      event: createEvent({ author: 'a', content: { role: 'user', parts: [{ functionResponse: { name: 'f1', response: { k: 'v' } } }] } }),
    });
    expect(out()).toContain("Content: text: '調べます' | function_call: f1");
    expect(out()).toContain('Function Calls: f1');
    expect(out()).toContain('Long Running Tools: tool-123');
    expect(out()).toContain('Content: function_response: f1');
    expect(out()).toContain('Function Responses: f1');
    expect(out()).not.toContain('"k"');
  });

  test('中身が無ければ None、ほかの Part は other_part、長い文章は 200 文字まで', async () => {
    const plugin = new LoggingPlugin();
    for (const content of [undefined, { parts: [{}] }, model('b'.repeat(300))]) {
      await plugin.onEventCallback({ invocationContext, event: createEvent({ author: 'a', content }) });
    }
    expect(lines().filter((l) => l.includes('Content:'))).toEqual([
      '   Content: None', '   Content: other_part', `   Content: text: '${'b'.repeat(200)}...'`,
    ]);
  });
});

describe('Runner に付けて動かす', () => {
  const findStock = new FunctionTool({
    name: 'find_stock',
    description: '在庫を調べる',
    execute: () => { throw new Error('台帳に無い'); },
  });
  async function run(options: { plugins: BasePlugin[]; responses: (LlmResponse | LlmResponse[])[]; instruction?: string; runConfig?: RunConfig }) {
    const shop = new LlmAgent({
      name: 'shop', model: new ScriptedLlm({ responses: options.responses }), instruction: options.instruction ?? '店番。', tools: [findStock],
    });
    const runner = new InMemoryRunner({ agent: shop, appName: 'app', plugins: options.plugins });
    await runner.sessionService.createSession({ appName: 'app', userId: 'u1', sessionId: 's1' });
    const texts: string[] = [];
    for await (const event of runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user('かさはある？'), runConfig: options.runConfig })) {
      const text = event.content?.parts?.[0]?.text;
      if (text) texts.push(text);
    }
    return texts;
  }
  const responses = [call('find_stock', { item: 'かさ' }), say('分かりませんでした。')];

  test('1 回の質問が、質問から回した後まで、起きた順に並ぶ。投げた道具は ERROR の 1 回だけ', async () => {
    await run({ plugins: [new LoggingPlugin()], responses });
    expect(heads()).toEqual([
      '🚀 USER MESSAGE RECEIVED', '🏃 INVOCATION STARTING', '🤖 AGENT STARTING',
      '🧠 LLM REQUEST', '🧠 LLM RESPONSE', '📢 EVENT YIELDED',
      '🔧 TOOL STARTING', '🔧 TOOL ERROR', '📢 EVENT YIELDED',
      '🧠 LLM REQUEST', '🧠 LLM RESPONSE', '📢 EVENT YIELDED',
      '🤖 AGENT COMPLETED', '✅ INVOCATION COMPLETED',
    ]);
    expect(out()).toContain('Arguments: {"item":"かさ"}');
    expect(out()).toContain("Error: Error: Error in tool 'find_stock': 台帳に無い");
  });

  test('付けても、付けなくても、答えは同じ', async () => {
    expect(await run({ plugins: [new LoggingPlugin()], responses })).toEqual(await run({ plugins: [], responses }));
  });

  test('後ろのプラグインにも、同じ口が回る（何も返さないので、止めない）', async () => {
    const seen: string[] = [];
    class After extends BasePlugin {
      override async onToolErrorCallback() { seen.push('onToolError'); return { result: '直した' }; }
      override async afterToolCallback({ result }: { result: Record<string, unknown> }) { seen.push(JSON.stringify(result)); return undefined; }
    }
    await run({ plugins: [new LoggingPlugin(), new After('after')], responses });
    expect(seen).toEqual(['onToolError', '{"result":"直した"}']);
    expect(heads().filter((h) => h.includes('TOOL'))).toEqual(['🔧 TOOL STARTING', '🔧 TOOL ERROR']);
  });

  test('実行が投げたら、COMPLETED は書かれない', async () => {
    await expect(run({ plugins: [new LoggingPlugin()], responses, instruction: '店の名前は {shop_name}。' })).rejects.toThrow('shop_name');
    expect(heads()).toEqual(['🚀 USER MESSAGE RECEIVED', '🏃 INVOCATION STARTING', '🤖 AGENT STARTING']);
  });

  test('モデルが投げたら LLM ERROR。実行は続き、COMPLETED まで行く', async () => {
    await run({ plugins: [new LoggingPlugin()], responses: [] });
    expect(heads()).toEqual([
      '🚀 USER MESSAGE RECEIVED', '🏃 INVOCATION STARTING', '🤖 AGENT STARTING', '🧠 LLM REQUEST', '🧠 LLM ERROR',
      '📢 EVENT YIELDED', '🤖 AGENT COMPLETED', '✅ INVOCATION COMPLETED',
    ]);
  });

  test('ストリーミングなら、細切れの 1 つずつも書く', async () => {
    await run({
      plugins: [new LoggingPlugin()],
      responses: [[{ ...say('あ'), partial: true }, say('あい')]],
      runConfig: { streamingMode: StreamingMode.SSE },
    });
    expect(heads().filter((h) => h.includes('RESPONSE'))).toHaveLength(2);
    expect(lines().filter((l) => l.includes('Final Response'))).toEqual(['   Final Response: false', '   Final Response: true']);
  });
});
