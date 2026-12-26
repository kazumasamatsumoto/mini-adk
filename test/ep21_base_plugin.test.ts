import { describe, expect, test } from 'vitest';
import {
  BasePlugin,
  Context,
  FunctionTool,
  InMemoryRunner,
  InvocationContext,
  LlmAgent,
  ScriptedLlm,
  createEvent,
  createSession,
  isBasePlugin,
} from '../src/index.ts';
import type {
  BaseAgent,
  BaseTool,
  Content,
  Event,
  LlmAgentConfig,
  LlmRequest,
  LlmResponse,
  SingleBeforeModelCallback,
} from '../src/index.ts';

// 第 21 回「プラグインとは何か。BasePlugin の形」。
// 本物は adk-js/core/src/plugins/base_plugin.ts の abstract class BasePlugin（137〜547 行）と isBasePlugin（43〜50 行）。
// 「BasePlugin」の確かめる中身は、本物のテスト core/test/plugins/base_plugin_test.ts の同じ名前の場合に合わせた
// （mini-adk に無い割り込み口: ノード・圧縮・道具の選び・resolveModelOverride・beforeModelCall は除く）。
// Runner は、この回では、まだプラグインを受け取らない（第 22 回）。

const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const say = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
const call = (name: string, args: Record<string, unknown> = {}): LlmResponse => ({
  content: { role: 'model', parts: [{ functionCall: { id: 'c1', name, args } }] },
});

const invocationContext = new InvocationContext({ invocationId: 'e-1', session: createSession({ id: 's1', appName: 'app' }) });
const callbackContext = new Context({ invocationContext });
const agent: BaseAgent = new LlmAgent({ name: 'a', model: new ScriptedLlm({ responses: [] }) });
const tool: BaseTool = new FunctionTool({ name: 'echo', description: 'echo', execute: () => 'ok' });
const llmRequest: LlmRequest = { contents: [user('?')] };
const llmResponse = say('もとの返事');
const event = createEvent({ author: 'a' });
const error = new Error('mock error');
const toolParams = { tool, toolArgs: {}, toolContext: callbackContext };

/** 割り込み口の名前と、本物と同じ名前の引数で呼ぶ関数 */
const HOOKS: Record<string, (plugin: BasePlugin) => Promise<unknown>> = {
  onUserMessageCallback: (p) => p.onUserMessageCallback({ invocationContext, userMessage: user('?') }),
  beforeRunCallback: (p) => p.beforeRunCallback({ invocationContext }),
  onEventCallback: (p) => p.onEventCallback({ invocationContext, event }),
  afterRunCallback: (p) => p.afterRunCallback({ invocationContext }),
  onAgentErrorCallback: (p) => p.onAgentErrorCallback({ agent, callbackContext, error }),
  onRunErrorCallback: (p) => p.onRunErrorCallback({ invocationContext, error }),
  beforeAgentCallback: (p) => p.beforeAgentCallback({ agent, callbackContext }),
  afterAgentCallback: (p) => p.afterAgentCallback({ agent, callbackContext }),
  beforeModelCallback: (p) => p.beforeModelCallback({ callbackContext, llmRequest }),
  afterModelCallback: (p) => p.afterModelCallback({ callbackContext, llmResponse }),
  onModelErrorCallback: (p) => p.onModelErrorCallback({ callbackContext, llmRequest, error }),
  beforeToolCallback: (p) => p.beforeToolCallback(toolParams),
  afterToolCallback: (p) => p.afterToolCallback({ ...toolParams, result: {} }),
  onToolErrorCallback: (p) => p.onToolErrorCallback({ ...toolParams, error }),
};

class TestablePlugin extends BasePlugin {
  constructor(name = 'testable_plugin') {
    super(name);
  }
}

class FullOverridePlugin extends BasePlugin {
  readonly seen: string[] = [];
  constructor() {
    super('full_override');
  }
  override async onUserMessageCallback(): Promise<Content | undefined> {
    return user('on_user_message');
  }
  override async beforeRunCallback(): Promise<Content | undefined> {
    return user('before_run');
  }
  override async onEventCallback(): Promise<Event | undefined> {
    return event;
  }
  override async afterRunCallback(): Promise<void> {
    this.seen.push('after_run');
  }
  override async onAgentErrorCallback(): Promise<void> {
    this.seen.push('on_agent_error');
  }
  override async onRunErrorCallback(): Promise<void> {
    this.seen.push('on_run_error');
  }
  override async beforeAgentCallback(): Promise<Content | undefined> {
    return user('before_agent');
  }
  override async afterAgentCallback(): Promise<Content | undefined> {
    return user('after_agent');
  }
  override async beforeModelCallback(): Promise<LlmResponse | undefined> {
    return say('before_model');
  }
  override async afterModelCallback(): Promise<LlmResponse | undefined> {
    return say('after_model');
  }
  override async onModelErrorCallback(): Promise<LlmResponse | undefined> {
    return say('on_model_error');
  }
  override async beforeToolCallback(): Promise<Record<string, unknown> | undefined> {
    return { value: 'before_tool' };
  }
  override async afterToolCallback(): Promise<Record<string, unknown> | undefined> {
    return { value: 'after_tool' };
  }
  override async onToolErrorCallback(): Promise<Record<string, unknown> | undefined> {
    return { value: 'on_tool_error' };
  }
}

describe('BasePlugin', () => {
  test('渡した名前を持つ', () => {
    expect(new TestablePlugin('my_test_plugin').name).toBe('my_test_plugin');
  });

  test('割り込み口は 14 個。どれも BasePlugin のメソッド', () => {
    const methods = Object.getOwnPropertyNames(BasePlugin.prototype).filter((name) => name !== 'constructor');
    expect(methods.sort()).toEqual(Object.keys(HOOKS).sort());
    expect(methods).toHaveLength(14);
  });

  test.each(Object.keys(HOOKS))('%s は、上書きしなければ undefined を返す', async (name) => {
    expect(await HOOKS[name]!(new TestablePlugin())).toBeUndefined();
  });

  test('全部を上書きできる', async () => {
    const plugin = new FullOverridePlugin();
    const results: Record<string, unknown> = {};
    for (const [name, hook] of Object.entries(HOOKS)) {
      results[name] = await hook(plugin);
    }
    expect(results).toEqual({
      onUserMessageCallback: user('on_user_message'),
      beforeRunCallback: user('before_run'),
      onEventCallback: event,
      afterRunCallback: undefined,
      onAgentErrorCallback: undefined,
      onRunErrorCallback: undefined,
      beforeAgentCallback: user('before_agent'),
      afterAgentCallback: user('after_agent'),
      beforeModelCallback: say('before_model'),
      afterModelCallback: say('after_model'),
      onModelErrorCallback: say('on_model_error'),
      beforeToolCallback: { value: 'before_tool' },
      afterToolCallback: { value: 'after_tool' },
      onToolErrorCallback: { value: 'on_tool_error' },
    });
    expect(plugin.seen).toEqual(['after_run', 'on_agent_error', 'on_run_error']);
  });

  test('1 つだけ上書きすると、残りは undefined のまま', async () => {
    class OnlyModel extends BasePlugin {
      override async beforeModelCallback(): Promise<LlmResponse | undefined> {
        return say('準備中');
      }
    }
    const plugin = new OnlyModel('only_model');
    expect(await HOOKS['beforeModelCallback']!(plugin)).toEqual(say('準備中'));
    expect(await HOOKS['afterModelCallback']!(plugin)).toBeUndefined();
    expect(await HOOKS['beforeToolCallback']!(plugin)).toBeUndefined();
  });
});

describe('isBasePlugin', () => {
  test('継いだクラスのインスタンスと、prototype を見分ける', () => {
    expect(isBasePlugin(new TestablePlugin())).toBe(true);
    expect(isBasePlugin(TestablePlugin.prototype)).toBe(true);
  });

  test.each([
    ['undefined', undefined],
    ['null', null],
    ['文字', 'plugin'],
    ['名前だけのオブジェクト', { name: 'x' }],
    ['エージェント', agent],
    ['コールバックの関数', () => undefined],
  ])('%s は、プラグインではない', (_name, value) => {
    expect(isBasePlugin(value)).toBe(false);
  });

  test('ほかの複製の BasePlugin も、同じ記号なら見分ける', () => {
    expect(isBasePlugin({ [Symbol.for('google.adk.basePlugin')]: true })).toBe(true);
    expect(isBasePlugin({ [Symbol.for('google.adk.basePlugin')]: false })).toBe(false);
  });

  test('目印は、項目の一覧には出ない', () => {
    expect(Object.keys(new TestablePlugin())).toEqual(['name']);
    expect(Object.keys(BasePlugin.prototype)).toEqual([]);
  });
});

/** 店番（shop）が、在庫の係（stock）に移し、在庫の係が道具を 1 回使って答える。モデルは shop が 1 回・stock が 2 回 */
async function runShop(shopConfig: Partial<LlmAgentConfig> = {}, stockConfig: Partial<LlmAgentConfig> = {}) {
  const stockModel = new ScriptedLlm({ responses: [call('find_stock'), say('傘は 3 本あります。')] });
  const shopModel = new ScriptedLlm({ responses: [call('transfer_to_agent', { agent_name: 'stock' })] });
  const findStock = new FunctionTool({ name: 'find_stock', description: '在庫を調べる', execute: () => ({ count: 3 }) });
  const stock = new LlmAgent({ name: 'stock', description: '在庫の係', model: stockModel, tools: [findStock], ...stockConfig });
  const shop = new LlmAgent({ name: 'shop', model: shopModel, subAgents: [stock], ...shopConfig });
  const runner = new InMemoryRunner({ agent: shop, appName: 'app' });
  await runner.sessionService.createSession({ appName: 'app', userId: 'u1', sessionId: 's1' });
  const events: Event[] = [];
  for await (const e of runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user('傘はある？') })) {
    events.push(e);
  }
  return { events, modelCalls: { shop: shopModel.requests.length, stock: stockModel.requests.length } };
}

describe('コールバックとの違い', () => {
  test('コールバックは、渡したエージェントでだけ呼ばれる', async () => {
    const log: string[] = [];
    const count: SingleBeforeModelCallback = ({ context }) => void log.push(context.agentName);

    const root = await runShop({ beforeModelCallback: count });
    expect(root.modelCalls).toEqual({ shop: 1, stock: 2 });
    expect(log).toEqual(['shop']);

    log.length = 0;
    await runShop({ beforeModelCallback: count }, { beforeModelCallback: count });
    expect(log).toEqual(['shop', 'stock', 'stock']);
  });

  test('プラグインのメソッドは、手で渡せば、エージェントのコールバックとしても動く（名前の違う引数を直す）', async () => {
    class CountPlugin extends BasePlugin {
      readonly counts: Record<string, number> = {};
      override async beforeModelCallback({ callbackContext }: {
        callbackContext: Context;
        llmRequest: LlmRequest;
      }): Promise<LlmResponse | undefined> {
        this.counts[callbackContext.agentName] = (this.counts[callbackContext.agentName] ?? 0) + 1;
        return undefined;
      }
    }
    const plugin = new CountPlugin('count_plugin');
    const byHand: SingleBeforeModelCallback = ({ context, request }) =>
      plugin.beforeModelCallback({ callbackContext: context, llmRequest: request });
    const { events } = await runShop({ beforeModelCallback: byHand }, { beforeModelCallback: byHand });
    expect(plugin.counts).toEqual({ shop: 1, stock: 2 });
    expect(events.at(-1)?.content?.parts?.[0]?.text).toBe('傘は 3 本あります。');
  });
});
