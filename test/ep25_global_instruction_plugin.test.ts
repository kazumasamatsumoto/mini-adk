import { afterEach, describe, expect, test } from 'vitest';
import {
  AgentTool,
  BasePlugin,
  Context,
  FunctionTool,
  GlobalInstructionPlugin,
  InMemoryRunner,
  InvocationContext,
  LlmAgent,
  LoggingPlugin,
  ReadonlyContext,
  ScriptedLlm,
  SequentialAgent,
  createSession,
  isBasePlugin,
  resetLogger,
  setLogger,
} from '../src/index.ts';
import type { BaseAgent, Content, Event, InstructionProvider, LlmRequest, LlmResponse } from '../src/index.ts';

// 第 25 回「プラグインの残り」。作ったのは GlobalInstructionPlugin だけ。
// 本物は adk-js/core/src/plugins/global_instruction_plugin.ts。
// 確かめる中身は、本物のテスト core/test/plugins/global_instruction_plugin_test.ts の同じ場合に合わせた
// （指示文が配列・Part・Content の場合は、mini-adk の指示文が文字だけなので除いた）。

const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const say = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
const call = (name: string, args: Record<string, unknown> = {}): LlmResponse => ({
  content: { role: 'model', parts: [{ functionCall: { name, args } }] },
});

const newContext = (state: Record<string, unknown> = { user_id: 'test_user_123' }) => {
  const session = createSession({ id: 'session-1', appName: 'test-app', userId: 'user-1', state });
  return new Context({ invocationContext: new InvocationContext({ invocationId: 'inv-1', session }) });
};

/** 口を 1 回呼び、返った値と、呼んだ後の依頼を返す */
const apply = async (
  plugin: GlobalInstructionPlugin,
  llmRequest: LlmRequest = { contents: [], config: { systemInstruction: '' } },
  callbackContext = newContext(),
) => {
  const result = await plugin.beforeModelCallback({ callbackContext, llmRequest });
  return { result, llmRequest, instruction: llmRequest.config?.systemInstruction };
};

/** エージェントを Runner で 1 回動かす */
const run = async (agent: BaseAgent, plugins: BasePlugin[], state: Record<string, unknown> = {}) => {
  const runner = new InMemoryRunner({ agent, appName: 'test-app', plugins });
  await runner.sessionService.createSession({ appName: 'test-app', userId: 'u1', sessionId: 's1', state });
  const events: Event[] = [];
  for await (const event of runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user('Hi') })) {
    events.push(event);
  }
  return { runner, events };
};
const instructionsOf = (llm: ScriptedLlm) => llm.requests.map((request) => request.config?.systemInstruction);

afterEach(() => resetLogger());

describe('名前と形', () => {
  test('既定の名前は global_instruction', () => {
    expect(new GlobalInstructionPlugin('instruction').name).toBe('global_instruction');
  });

  test('名前は 2 つ目の引数で替えられる', () => {
    expect(new GlobalInstructionPlugin('instruction', 'custom_name').name).toBe('custom_name');
  });

  test('BasePlugin を継いでいる', () => {
    expect(isBasePlugin(new GlobalInstructionPlugin('instruction'))).toBe(true);
  });
});

describe('beforeModelCallback', () => {
  test('文字の指示を入れる。値は返さない（返すと、モデルが呼ばれなくなる）', async () => {
    const { result, instruction } = await apply(new GlobalInstructionPlugin('You are a helpful assistant.'));
    expect(result).toBeUndefined();
    expect(instruction).toBe('You are a helpful assistant.');
  });

  test('関数の指示。ReadonlyContext を受け取り、返した文を入れる', async () => {
    let received: unknown;
    const provider: InstructionProvider = async (context) => {
      received = context;
      return `You are assistant for user ${context.state.get('user_id')}.`;
    };
    const { result, instruction } = await apply(new GlobalInstructionPlugin(provider));
    expect(result).toBeUndefined();
    expect(received).toBeInstanceOf(ReadonlyContext);
    expect(instruction).toBe('You are assistant for user test_user_123.');
  });

  test('空の文字・渡さない・空を返す関数なら、指示文に触らない', async () => {
    for (const plugin of [
      new GlobalInstructionPlugin(''),
      new GlobalInstructionPlugin(),
      new GlobalInstructionPlugin(async () => ''),
    ]) {
      const { instruction } = await apply(plugin, { contents: [], config: { systemInstruction: 'Original instruction' } });
      expect(instruction).toBe('Original instruction');
    }
  });

  test('何もしないときは、config も作らない', async () => {
    const { llmRequest } = await apply(new GlobalInstructionPlugin(''), { contents: [] });
    expect(llmRequest.config).toBeUndefined();
  });

  test('もとの指示文があれば、空行をはさんで前に足す', async () => {
    const { instruction } = await apply(new GlobalInstructionPlugin('You are a helpful assistant.'), {
      contents: [],
      config: { systemInstruction: 'Existing instructions.' },
    });
    expect(instruction).toBe('You are a helpful assistant.\n\nExisting instructions.');
  });

  test('config が無い依頼・指示文が undefined の依頼にも入れる', async () => {
    const plugin = new GlobalInstructionPlugin('Global instruction.');
    expect((await apply(plugin, { contents: [] })).instruction).toBe('Global instruction.');
    expect((await apply(plugin, { contents: [], config: { systemInstruction: undefined } })).instruction).toBe('Global instruction.');
  });

  test('文字の指示の {key} は、state の値で埋める', async () => {
    const { instruction } = await apply(new GlobalInstructionPlugin('Welcome back, user: {user_id}.'));
    expect(instruction).toBe('Welcome back, user: test_user_123.');
  });

  test('関数が返した文の {key} は、埋めない', async () => {
    const { instruction } = await apply(new GlobalInstructionPlugin(() => 'user: {user_id}'));
    expect(instruction).toBe('user: {user_id}');
  });

  test('もとの指示文の側の {key} には触らない', async () => {
    const { instruction } = await apply(new GlobalInstructionPlugin('G'), { contents: [], config: { systemInstruction: '{user_id}' } });
    expect(instruction).toBe('G\n\n{user_id}');
  });

  test('発言の列と道具には触らない', async () => {
    const contents = [user('Hi')];
    const tools = [{ functionDeclarations: [{ name: 't' }] }];
    const { llmRequest } = await apply(new GlobalInstructionPlugin('G'), { contents, config: { tools } });
    expect(llmRequest.contents).toBe(contents);
    expect(llmRequest.config?.tools).toBe(tools);
  });

  test('無い {key} は投げる。{key?} なら空になる', async () => {
    await expect(apply(new GlobalInstructionPlugin('{nobody}'))).rejects.toThrow('Context variable not found: `nobody`.');
    expect((await apply(new GlobalInstructionPlugin('A{nobody?}B'))).instruction).toBe('AB');
  });
});

describe('Runner に付けて動かす', () => {
  test('エージェントの指示文の前に入る', async () => {
    const llm = new ScriptedLlm({ responses: [say('Hello')] });
    await run(new LlmAgent({ name: 'test_agent', model: llm, instruction: 'Agent specific instruction.' }), [
      new GlobalInstructionPlugin('Global application instruction.'),
    ]);
    expect(instructionsOf(llm)).toEqual(['Global application instruction.\n\nAgent specific instruction.']);
  });

  test('1 か所に書けば、全部のエージェントに入る', async () => {
    const first = new ScriptedLlm({ responses: [say('1')] });
    const second = new ScriptedLlm({ responses: [say('2')] });
    const pipeline = new SequentialAgent({
      name: 'pipeline',
      subAgents: [
        new LlmAgent({ name: 'first', model: first, instruction: 'A' }),
        new LlmAgent({ name: 'second', model: second }),
      ],
    });
    await run(pipeline, [new GlobalInstructionPlugin('G')]);
    expect(instructionsOf(first)).toEqual(['G\n\nA']);
    expect(instructionsOf(second)).toEqual(['G']);
  });

  test('道具にしたエージェント（AgentTool）の中にも入る', async () => {
    const child = new ScriptedLlm({ responses: [say('child')] });
    const parent = new ScriptedLlm({ responses: [call('child', { request: 'x' }), say('done')] });
    const tool = new AgentTool({ agent: new LlmAgent({ name: 'child', description: 'c', model: child, instruction: 'C' }) });
    await run(new LlmAgent({ name: 'parent', model: parent, instruction: 'P', tools: [tool] }), [new GlobalInstructionPlugin('G')]);
    expect(instructionsOf(child)).toEqual(['G\n\nC']);
    expect(instructionsOf(parent)).toEqual(['G\n\nP', 'G\n\nP']);
  });

  test('モデルを何回呼んでも、重ならない（依頼は、一歩ごとに作り直す）', async () => {
    const llm = new ScriptedLlm({ responses: [call('noop'), call('noop'), say('done')] });
    const noop = new FunctionTool({ name: 'noop', description: 'n', execute: () => ({ ok: true }) });
    await run(new LlmAgent({ name: 'a', model: llm, instruction: 'A', tools: [noop] }), [new GlobalInstructionPlugin('G')]);
    expect(instructionsOf(llm)).toEqual(['G\n\nA', 'G\n\nA', 'G\n\nA']);
  });

  test('会話（Session）には残らない', async () => {
    const llm = new ScriptedLlm({ responses: [say('Hello')] });
    const { runner } = await run(new LlmAgent({ name: 'a', model: llm, instruction: 'A' }), [new GlobalInstructionPlugin('GLOBAL')]);
    const session = await runner.sessionService.getSession({ appName: 'test-app', userId: 'u1', sessionId: 's1' });
    expect(session!.events).toHaveLength(2);
    expect(JSON.stringify(session)).not.toContain('GLOBAL');
  });

  test('2 つ付けるなら、名前を分ける。後に付けた方が前に来る', async () => {
    const llm = new ScriptedLlm({ responses: [say('Hello')] });
    const agent = new LlmAgent({ name: 'a', model: llm, instruction: 'A' });
    await run(agent, [new GlobalInstructionPlugin('G1', 'one'), new GlobalInstructionPlugin('G2', 'two')]);
    expect(instructionsOf(llm)).toEqual(['G2\n\nG1\n\nA']);
    expect(() => new InMemoryRunner({ agent, plugins: [new GlobalInstructionPlugin('G1'), new GlobalInstructionPlugin('G2')] })).toThrow(
      "Plugin with name 'global_instruction' already registered.",
    );
  });

  test('先に値を返すプラグインがいれば、呼ばれない。モデルも呼ばれない', async () => {
    let asked = 0;
    class Cached extends BasePlugin {
      override async beforeModelCallback() {
        return say('cached');
      }
    }
    const llm = new ScriptedLlm({ responses: [] });
    const plugin = new GlobalInstructionPlugin(() => {
      asked += 1;
      return 'G';
    });
    const { events } = await run(new LlmAgent({ name: 'a', model: llm }), [new Cached('cached'), plugin]);
    expect(events.at(-1)?.content?.parts?.[0]?.text).toBe('cached');
    expect([asked, llm.requests.length]).toEqual([0, 0]);
  });

  test('ログのプラグインより前に付けると、ログに全体の指示も出る。後ろだと出ない', async () => {
    const logged = async (plugins: BasePlugin[]) => {
      const lines: string[] = [];
      const write = (...args: unknown[]) => void lines.push(args.join(' '));
      setLogger({ log: write, debug: write, info: write, warn: write, error: write, setLogLevel: () => {} });
      const llm = new ScriptedLlm({ responses: [say('Hello')] });
      await run(new LlmAgent({ name: 'a', model: llm, instruction: 'A' }), plugins);
      expect(instructionsOf(llm)).toEqual(['GLOBAL\n\nA']);
      return lines.join('\n').includes('GLOBAL');
    };
    expect(await logged([new GlobalInstructionPlugin('GLOBAL'), new LoggingPlugin()])).toBe(true);
    expect(await logged([new LoggingPlugin(), new GlobalInstructionPlugin('GLOBAL')])).toBe(false);
  });

  test('無い {key} を書くと、モデルを呼ばずに、エラーの出来事で終わる', async () => {
    const llm = new ScriptedLlm({ responses: [say('Hello')] });
    const { events } = await run(new LlmAgent({ name: 'a', model: llm }), [new GlobalInstructionPlugin('{shop}')]);
    expect(llm.requests).toHaveLength(0);
    expect(events.at(-1)?.errorMessage).toContain("Error in plugin 'global_instruction' during 'beforeModelCallback' callback");
    expect(events.at(-1)?.errorMessage).toContain('Context variable not found: `shop`.');
  });
});
