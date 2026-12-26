import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  AgentTool,
  BasePlugin,
  Context,
  FunctionTool,
  InMemoryRunner,
  InMemorySessionService,
  InvocationContext,
  LlmAgent,
  PluginManager,
  Runner,
  ScriptedLlm,
  createEvent,
  createSession,
} from '../src/index.ts';
import type { BaseAgent, BaseTool, Content, Event, LlmRequest, LlmResponse, PluginCallbackName } from '../src/index.ts';

// 第 22 回「PluginManager。登録したプラグインを順に呼び、最初に値を返した所で止める。Runner のどこから呼ばれるか」。
// 本物は adk-js/core/src/plugins/plugin_manager.ts の class PluginManager（66〜586 行）と、runner/runner.ts の呼ぶ行。
// 「PluginManager」の確かめる中身は、本物のテスト core/test/plugins/plugin_manager_test.ts の同じ場合に、
// 「Runner から」は core/test/runner/runner_test.ts・runner_plugin_lifecycle_test.ts のプラグインの場合に合わせた。

const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const model = (text: string): Content => ({ role: 'model', parts: [{ text }] });
const say = (text: string): LlmResponse => ({ content: model(text) });
const call = (name: string, args: Record<string, unknown> = {}): LlmResponse => ({
  content: { role: 'model', parts: [{ functionCall: { id: 'c1', name, args } }] },
});
const textOf = (event?: Event) => event?.content?.parts?.[0]?.text;

const invocationContext = new InvocationContext({ invocationId: 'e-1', session: createSession({ id: 's1', appName: 'app' }) });
const callbackContext = new Context({ invocationContext });
const agent: BaseAgent = new LlmAgent({ name: 'a', model: new ScriptedLlm({ responses: [] }) });
const tool: BaseTool = new FunctionTool({ name: 'echo', description: 'echo', execute: () => 'ok' });
const llmRequest: LlmRequest = { contents: [user('?')] };
const llmResponse = say('もとの返事');
const event = createEvent({ author: 'a' });
const error = new Error('mock error');
const toolParams = { tool, toolArgs: {}, toolContext: callbackContext };

/** 割り込み口の名前と、それを回す PluginManager のメソッド */
const RUNS: Record<PluginCallbackName, (manager: PluginManager) => Promise<unknown>> = {
  onUserMessageCallback: (m) => m.runOnUserMessageCallback({ userMessage: user('?'), invocationContext }),
  beforeRunCallback: (m) => m.runBeforeRunCallback({ invocationContext }),
  onEventCallback: (m) => m.runOnEventCallback({ invocationContext, event }),
  afterRunCallback: (m) => m.runAfterRunCallback({ invocationContext }),
  onAgentErrorCallback: (m) => m.runOnAgentErrorCallback({ agent, callbackContext, error }),
  onRunErrorCallback: (m) => m.runOnRunErrorCallback({ invocationContext, error }),
  beforeAgentCallback: (m) => m.runBeforeAgentCallback({ agent, callbackContext }),
  afterAgentCallback: (m) => m.runAfterAgentCallback({ agent, callbackContext }),
  beforeModelCallback: (m) => m.runBeforeModelCallback({ callbackContext, llmRequest }),
  afterModelCallback: (m) => m.runAfterModelCallback({ callbackContext, llmResponse }),
  onModelErrorCallback: (m) => m.runOnModelErrorCallback({ callbackContext, llmRequest, error }),
  beforeToolCallback: (m) => m.runBeforeToolCallback(toolParams),
  afterToolCallback: (m) => m.runAfterToolCallback({ ...toolParams, result: {} }),
  onToolErrorCallback: (m) => m.runOnToolErrorCallback({ ...toolParams, error }),
};
const NAMES = Object.keys(RUNS) as PluginCallbackName[];
/** 知らせるだけの 2 つと、返すものの無い afterRunCallback を除いた、値を返せる口 */
const VALUE_NAMES = NAMES.filter((n) => !['afterRunCallback', 'onAgentErrorCallback', 'onRunErrorCallback'].includes(n));

/** 呼ばれた口の名前を log に残し、returns にあれば返し、throws にあれば投げるプラグイン */
class TestPlugin extends BasePlugin {
  readonly log: string[];
  readonly returns: Partial<Record<PluginCallbackName, unknown>>;
  readonly throws: Partial<Record<PluginCallbackName, unknown>>;

  constructor(
    name: string,
    options: {
      log?: string[];
      returns?: Partial<Record<PluginCallbackName, unknown>>;
      throws?: Partial<Record<PluginCallbackName, unknown>>;
    } = {},
  ) {
    super(name);
    this.log = options.log ?? [];
    this.returns = options.returns ?? {};
    this.throws = options.throws ?? {};
  }

  private async handle<T>(name: PluginCallbackName): Promise<T> {
    this.log.push(`${this.name}.${name}`);
    if (name in this.throws) throw this.throws[name];
    return this.returns[name] as T;
  }

  override onUserMessageCallback() { return this.handle<Content | undefined>('onUserMessageCallback'); }
  override beforeRunCallback() { return this.handle<Content | undefined>('beforeRunCallback'); }
  override onEventCallback() { return this.handle<Event | undefined>('onEventCallback'); }
  override afterRunCallback() { return this.handle<void>('afterRunCallback'); }
  override onAgentErrorCallback() { return this.handle<void>('onAgentErrorCallback'); }
  override onRunErrorCallback() { return this.handle<void>('onRunErrorCallback'); }
  override beforeAgentCallback() { return this.handle<Content | undefined>('beforeAgentCallback'); }
  override afterAgentCallback() { return this.handle<Content | undefined>('afterAgentCallback'); }
  override beforeModelCallback() { return this.handle<LlmResponse | undefined>('beforeModelCallback'); }
  override afterModelCallback() { return this.handle<LlmResponse | undefined>('afterModelCallback'); }
  override onModelErrorCallback() { return this.handle<LlmResponse | undefined>('onModelErrorCallback'); }
  override beforeToolCallback() { return this.handle<Record<string, unknown> | undefined>('beforeToolCallback'); }
  override afterToolCallback() { return this.handle<Record<string, unknown> | undefined>('afterToolCallback'); }
  override onToolErrorCallback() { return this.handle<Record<string, unknown> | undefined>('onToolErrorCallback'); }
}

afterEach(() => vi.restoreAllMocks());

describe('PluginManager', () => {
  test('登録して、名前で取り出す。無い名前なら undefined', () => {
    const manager = new PluginManager();
    expect(manager.hasPlugins).toBe(false);
    const plugin = new TestPlugin('p1');
    manager.registerPlugin(plugin);
    expect(manager.hasPlugins).toBe(true);
    expect(manager.getPlugin('p1')).toBe(plugin);
    expect(manager.getPlugin('p2')).toBeUndefined();
  });

  test('getPlugins は、登録した順の写しを返す', () => {
    const [p1, p2, p3] = [new TestPlugin('p1'), new TestPlugin('p2'), new TestPlugin('p3')];
    const manager = new PluginManager([p1, p2]);
    const snapshot = manager.getPlugins();
    expect(snapshot).toEqual([p1, p2]);
    manager.registerPlugin(p3);
    expect(snapshot).toEqual([p1, p2]);
    expect(manager.getPlugins()).toEqual([p1, p2, p3]);
  });

  test('同じプラグインも、同じ名前のプラグインも、2 つ目は投げる', () => {
    const plugin = new TestPlugin('p1');
    const manager = new PluginManager([plugin]);
    expect(() => manager.registerPlugin(plugin)).toThrow("Plugin 'p1' already registered.");
    expect(() => manager.registerPlugin(new TestPlugin('p1'))).toThrow("Plugin with name 'p1' already registered.");
  });

  test.each(NAMES)('%s: 誰も返さなければ、登録した順に全員を呼び、undefined を返す', async (name) => {
    const log: string[] = [];
    const manager = new PluginManager([new TestPlugin('p1', { log }), new TestPlugin('p2', { log })]);
    expect(await RUNS[name](manager)).toBeUndefined();
    expect(log).toEqual([`p1.${name}`, `p2.${name}`]);
  });

  test.each(VALUE_NAMES)('%s: 1 つ目が値を返したら、それを返し、2 つ目は呼ばない', async (name) => {
    const log: string[] = [];
    const value = { from: 'p1' };
    const manager = new PluginManager([
      new TestPlugin('p1', { log, returns: { [name]: value } }),
      new TestPlugin('p2', { log, returns: { [name]: { from: 'p2' } } }),
    ]);
    expect(await RUNS[name](manager)).toBe(value);
    expect(log).toEqual([`p1.${name}`]);
  });

  test.each(VALUE_NAMES)('%s: 投げたら、プラグインと口の名前を付けて投げ直し、もとのエラーは cause に残す', async (name) => {
    const log: string[] = [];
    const original = new Error('こわれた');
    const manager = new PluginManager([
      new TestPlugin('p1', { log, throws: { [name]: original } }),
      new TestPlugin('p2', { log }),
    ]);
    const thrown = await RUNS[name](manager).then(() => undefined, (e: unknown) => e as Error);
    expect(thrown?.message).toBe(`Error in plugin 'p1' during '${name}' callback: Error: こわれた`);
    expect(thrown?.cause).toBe(original);
    expect(log).toEqual([`p1.${name}`]);
  });

  test.each(['onAgentErrorCallback', 'onRunErrorCallback'] as const)(
    '%s: 値を返しても、投げても止まらず、全員に知らせる',
    async (name) => {
      const written = vi.spyOn(console, 'error').mockImplementation(() => {});
      const log: string[] = [];
      const manager = new PluginManager([
        new TestPlugin('p1', { log, returns: { [name]: 'ignored' } }),
        new TestPlugin('p2', { log, throws: { [name]: undefined } }),
        new TestPlugin('p3', { log }),
      ]);
      expect(await RUNS[name](manager)).toBeUndefined();
      expect(log).toEqual([`p1.${name}`, `p2.${name}`, `p3.${name}`]);
      expect(written).toHaveBeenCalledOnce();
    },
  );
});

/** 1 人のエージェントを、渡したプラグインを付けた Runner で 1 回回す */
async function run(
  plugins: BasePlugin[],
  { responses = [say('はい。')], config = {} }: {
    responses?: LlmResponse[];
    config?: Partial<ConstructorParameters<typeof LlmAgent>[0]>;
  } = {},
) {
  const llm = new ScriptedLlm({ responses });
  const sessionService = new InMemorySessionService();
  const runner = new Runner({
    appName: 'app',
    agent: new LlmAgent({ name: 'shop', model: llm, ...config }),
    sessionService,
    plugins,
  });
  const key = { appName: 'app', userId: 'u1', sessionId: 's1' };
  await sessionService.createSession(key);
  const events: Event[] = [];
  let thrown: unknown;
  try {
    for await (const e of runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user('傘はある？') })) {
      events.push(e);
    }
  } catch (e) {
    thrown = e;
  }
  const saved = (await sessionService.getSession(key))!.events;
  return { events, saved, thrown, llm, runner };
}
const echo = new FunctionTool({ name: 'echo', description: 'echo', execute: () => ({ ok: true }) });
const broken = new FunctionTool({
  name: 'broken',
  description: 'broken',
  execute: () => {
    throw new Error('在庫の表が開けない');
  },
});

describe('Runner から', () => {
  test('渡さなければ、プラグインは無い。渡せば、登録した順に持つ', async () => {
    const service = new InMemorySessionService();
    expect(new Runner({ appName: 'app', agent, sessionService: service }).pluginManager.getPlugins()).toEqual([]);
    const plugins = [new TestPlugin('p1'), new TestPlugin('p2')];
    expect(new Runner({ appName: 'app', agent, sessionService: service, plugins }).pluginManager.getPlugins()).toEqual(plugins);
    expect(new InMemoryRunner({ agent, plugins }).pluginManager.getPlugins()).toEqual(plugins);
  });

  test('1 回の実行で、割り込み口が呼ばれる順（道具を 1 回使う場合）', async () => {
    const log: string[] = [];
    await run([new TestPlugin('p', { log })], { responses: [call('echo'), say('はい。')], config: { tools: [echo] } });
    expect(log.map((l) => l.slice(2))).toEqual([
      'onUserMessageCallback',
      'beforeRunCallback',
      'beforeAgentCallback',
      'beforeModelCallback',
      'afterModelCallback',
      'onEventCallback',
      'beforeToolCallback',
      'afterToolCallback',
      'onEventCallback',
      'beforeModelCallback',
      'afterModelCallback',
      'onEventCallback',
      'afterAgentCallback',
      'afterRunCallback',
    ]);
  });

  test('onUserMessageCallback が返すと、差し替えた質問がしまわれ、モデルにも届く', async () => {
    const { saved, llm } = await run([new TestPlugin('p', { returns: { onUserMessageCallback: user('傘は？（差し替え）') } })]);
    expect(textOf(saved[0])).toBe('傘は？（差し替え）');
    expect(llm.requests[0]!.contents.at(-1)).toEqual(user('傘は？（差し替え）'));
  });

  test('beforeRunCallback が返すと、エージェントは動かず、それが答えになってしまわれる。afterRunCallback は呼ばれる', async () => {
    const log: string[] = [];
    const { events, saved, llm } = await run([new TestPlugin('p', { log, returns: { beforeRunCallback: model('準備中です。') } })]);
    expect(events.map(textOf)).toEqual(['準備中です。']);
    expect(events[0]!.author).toBe('model');
    expect(saved.map(textOf)).toEqual(['傘はある？', '準備中です。']);
    expect(llm.requests).toHaveLength(0);
    expect(log).toEqual(['p.onUserMessageCallback', 'p.beforeRunCallback', 'p.onEventCallback', 'p.afterRunCallback']);
  });

  test('onEventCallback が返すと、しまう前に差し替わる。id・時刻・実行の id は、もとのまま', async () => {
    const changed = createEvent({ author: '', invocationId: 'e-other', content: model('（伏せました）') });
    const { events, saved } = await run([new TestPlugin('p', { returns: { onEventCallback: changed } })]);
    expect(textOf(events[0])).toBe('（伏せました）');
    expect(textOf(saved[1])).toBe('（伏せました）');
    expect(saved[1]!.id).toBe(events[0]!.id);
    expect(events[0]!.id).not.toBe(changed.id);
    expect(events[0]!.invocationId).toBe(saved[0]!.invocationId);
    expect(events[0]!.author).toBe('shop');
  });

  test('並べる順で、2 つ目の記録が残るかが変わる', async () => {
    const closed = (log: string[]) => new TestPlugin('closed', { log, returns: { beforeRunCallback: model('準備中です。') } });
    const first: string[] = [];
    await run([closed(first), new TestPlugin('record', { log: first })]);
    expect(first).not.toContain('record.beforeRunCallback');
    const second: string[] = [];
    await run([new TestPlugin('record', { log: second }), closed(second)]);
    expect(second).toContain('record.beforeRunCallback');
  });

  test('beforeRunCallback が投げると、エージェントは動かず、onRunErrorCallback に知らせて投げ直す。afterRunCallback は呼ばない', async () => {
    const log: string[] = [];
    const original = new Error('こわれた');
    const { thrown, llm } = await run([
      new TestPlugin('p1', { log, throws: { beforeRunCallback: original } }),
      new TestPlugin('p2', { log }),
    ]);
    expect((thrown as Error).cause).toBe(original);
    expect(llm.requests).toHaveLength(0);
    expect(log).toEqual([
      'p1.onUserMessageCallback',
      'p2.onUserMessageCallback',
      'p1.beforeRunCallback',
      'p1.onRunErrorCallback',
      'p2.onRunErrorCallback',
    ]);
  });

  test('afterRunCallback が投げると、onRunErrorCallback に知らせて投げる', async () => {
    const log: string[] = [];
    const { thrown, events } = await run([new TestPlugin('p', { log, throws: { afterRunCallback: new Error('後で') } })]);
    expect(events).toHaveLength(1);
    expect((thrown as Error).message).toContain("during 'afterRunCallback'");
    expect(log.slice(-2)).toEqual(['p.afterRunCallback', 'p.onRunErrorCallback']);
  });

  test('受け取る側が途中でやめても、afterRunCallback は呼ばれる', async () => {
    const log: string[] = [];
    const runner = new InMemoryRunner({
      agent: new LlmAgent({ name: 'shop', model: new ScriptedLlm({ responses: [call('echo'), say('はい。')] }), tools: [echo] }),
      appName: 'app',
      plugins: [new TestPlugin('p', { log })],
    });
    for await (const _ of runner.runEphemeral({ userId: 'u1', newMessage: user('?') })) break;
    expect(log.at(-1)).toBe('p.afterRunCallback');
    expect(log).not.toContain('p.onRunErrorCallback');
  });

  test('途中で止める合図（abort）のエラーは、失敗として知らせない', async () => {
    const log: string[] = [];
    const controller = new AbortController();
    const plugin = new TestPlugin('p', { log });
    plugin.beforeRunCallback = async () => {
      controller.abort();
      throw controller.signal.reason;
    };
    const runner = new InMemoryRunner({ agent, appName: 'app', plugins: [plugin] });
    await runner.sessionService.createSession({ appName: 'app', userId: 'u1', sessionId: 's1' });
    const drain = async () => {
      for await (const _ of runner.runAsync({
        userId: 'u1', sessionId: 's1', newMessage: user('?'), abortSignal: controller.signal,
      })) { /* 読むだけ */ }
    };
    await expect(drain()).rejects.toThrow("during 'beforeRunCallback'");
    expect(log).toEqual(['p.onUserMessageCallback', 'p.afterRunCallback']);
  });
});

describe('エージェント・モデル・道具から', () => {
  test('beforeAgentCallback が返すと、エージェントは動かず、それが答えになる', async () => {
    const { events, llm } = await run([new TestPlugin('p', { returns: { beforeAgentCallback: model('休みです。') } })]);
    expect(events.map((e) => [e.author, textOf(e)])).toEqual([['shop', '休みです。']]);
    expect(llm.requests).toHaveLength(0);
  });

  test('afterAgentCallback が返すと、出来事が 1 つ足される', async () => {
    const { events } = await run([new TestPlugin('p', { returns: { afterAgentCallback: model('以上です。') } })]);
    expect(events.map(textOf)).toEqual(['はい。', '以上です。']);
  });

  test('beforeModelCallback が返すと、モデルも、エージェントのコールバックも呼ばれない', async () => {
    const callback = vi.fn(() => undefined);
    const { events, llm } = await run([new TestPlugin('p', { returns: { beforeModelCallback: say('準備中') } })], {
      config: { beforeModelCallback: callback },
    });
    expect(textOf(events[0])).toBe('準備中');
    expect(llm.requests).toHaveLength(0);
    expect(callback).not.toHaveBeenCalled();
  });

  test('プラグインが返さなければ、エージェントのコールバックが、後から呼ばれる', async () => {
    const log: string[] = [];
    await run([new TestPlugin('p', { log })], {
      config: { beforeModelCallback: () => void log.push('callback.before'), afterModelCallback: () => void log.push('callback.after') },
    });
    expect(log.filter((l) => /Model|callback/.test(l))).toEqual([
      'p.beforeModelCallback', 'callback.before', 'p.afterModelCallback', 'callback.after',
    ]);
  });

  test('afterModelCallback が返すと、返事が差し替わる', async () => {
    const { events } = await run([new TestPlugin('p', { returns: { afterModelCallback: say('（直した）') } })]);
    expect(textOf(events[0])).toBe('（直した）');
  });

  test('onModelErrorCallback が返すと、エラーの代わりに、それが返事になる', async () => {
    const { events, thrown } = await run([new TestPlugin('p', { returns: { onModelErrorCallback: say('混み合っています。') } })], { responses: [] });
    expect(thrown).toBeUndefined();
    expect(events.map((e) => [e.author, textOf(e), e.errorCode])).toEqual([['shop', '混み合っています。', undefined]]);
  });

  test('onModelErrorCallback が返さなければ、今までどおり errorCode の出来事になる', async () => {
    const { events } = await run([new TestPlugin('p')], { responses: [] });
    expect(events.map((e) => e.errorCode)).toEqual(['UNKNOWN_ERROR']);
  });

  test('beforeToolCallback が返すと、道具は動かず、それが結果になる', async () => {
    const execute = vi.fn(() => ({ ok: true }));
    const spy = new FunctionTool({ name: 'echo', description: 'echo', execute });
    const { events } = await run([new TestPlugin('p', { returns: { beforeToolCallback: { blocked: true } } })], {
      responses: [call('echo'), say('はい。')],
      config: { tools: [spy] },
    });
    expect(events[1]!.content!.parts![0]!.functionResponse!.response).toEqual({ blocked: true });
    expect(execute).not.toHaveBeenCalled();
  });

  test('afterToolCallback が返すと、結果が差し替わる', async () => {
    const { events } = await run([new TestPlugin('p', { returns: { afterToolCallback: { count: 0 } } })], {
      responses: [call('echo'), say('はい。')],
      config: { tools: [echo] },
    });
    expect(events[1]!.content!.parts![0]!.functionResponse!.response).toEqual({ count: 0 });
  });

  test.each([['投げた道具', 'broken'], ['無い道具', 'no_such_tool']])('onToolErrorCallback は、%s でも呼ばれ、返せば結果になる', async (_label, name) => {
    const log: string[] = [];
    const options = { responses: [call(name), say('はい。')], config: { tools: [broken] } };
    const fixed = await run([new TestPlugin('p', { log, returns: { onToolErrorCallback: { hint: '後でもう一度' } } })], options);
    expect(log).toContain('p.onToolErrorCallback');
    expect(fixed.events[1]!.content!.parts![0]!.functionResponse!.response).toEqual({ hint: '後でもう一度' });
    const plain = await run([new TestPlugin('p')], options);
    expect(plain.events[1]!.content!.parts![0]!.functionResponse!.response).toHaveProperty('error');
  });

  test('エージェントが投げると、onAgentErrorCallback、onRunErrorCallback の順に知らせ、もとのエラーを投げる', async () => {
    const log: string[] = [];
    // 指示文の {topic} が state に無いので、モデルを呼ぶ前に投げる
    const { thrown } = await run([new TestPlugin('p1', { log }), new TestPlugin('p2', { log })], { config: { instruction: '{topic} の係' } });
    expect((thrown as Error).message).toContain('topic');
    expect(log.slice(-4)).toEqual([
      'p1.onAgentErrorCallback', 'p2.onAgentErrorCallback', 'p1.onRunErrorCallback', 'p2.onRunErrorCallback',
    ]);
    expect(log).not.toContain('p1.afterRunCallback');
  });

  test('移した相手にも、同じプラグインが効く', async () => {
    const seen: string[] = [];
    const plugin = new TestPlugin('p');
    plugin.beforeModelCallback = async (...args: unknown[]) => {
      seen.push((args[0] as { callbackContext: Context }).callbackContext.agentName);
      return undefined;
    };
    const stock = new LlmAgent({ name: 'stock', description: '在庫の係', model: new ScriptedLlm({ responses: [say('3 本です。')] }) });
    await run([plugin], { responses: [call('transfer_to_agent', { agent_name: 'stock' })], config: { subAgents: [stock] } });
    expect(seen).toEqual(['shop', 'stock']);
  });

  test('AgentTool の子にも、親のプラグインが渡る。includePlugins: false なら渡らない', async () => {
    const childRuns = async (includePlugins?: boolean) => {
      const log: string[] = [];
      const child = new LlmAgent({ name: 'stock', description: '在庫の係', model: new ScriptedLlm({ responses: [say('3 本です。')] }) });
      await run([new TestPlugin('p', { log })], {
        responses: [call('stock', { request: '傘は？' }), say('はい。')],
        config: { tools: [new AgentTool({ agent: child, includePlugins })] },
      });
      return log.filter((l) => l === 'p.beforeRunCallback').length;
    };
    expect(await childRuns()).toBe(2);
    expect(await childRuns(false)).toBe(1);
  });
});
