import { describe, expect, test, vi } from 'vitest';
import {
  AgentTool,
  BaseAgent,
  Context,
  FunctionTool,
  InMemoryRunner,
  InvocationContext,
  LlmAgent,
  Runner,
  ScriptedLlm,
  SequentialAgent,
  createEvent,
  createSession,
  isAgentTool,
} from '../src/index.ts';
import type { Content, CreateEventParams, Event, LlmAgentConfig, LlmRequest, LlmResponse } from '../src/index.ts';
import { z } from 'zod';

// 第 16 回「AgentTool（エージェントをツールにする）」。
// 本物は adk-js/core/src/tools/agent_tool.ts の class AgentTool（189〜390 行）:
//   constructor（206〜216 行。名前と説明は包んだエージェントから）・_getDeclaration（218〜253 行。引数は request の文字 1 つ）・
//   runAsync（255〜389 行。新しい Runner と InMemorySessionService で、使い捨てのセッションを作って子を回し、最後の発言の文章を返す）。
// 呼ぶ側は agents/functions.ts の callToolAsync（228 行の tool.runAsync({args, toolContext})）。
// 確かめる中身は、本物のテスト（adk-js/core/test/tools/agent_tool_test.ts）の同じ名前の場合に合わせた。
// モデルは、台本どおりに答える偽物（ScriptedLlm）。claude は呼ばない。

const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const say = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
const call = (name: string, args: Record<string, unknown> = {}): LlmResponse => ({
  content: { role: 'model', parts: [{ functionCall: { id: 'c1', name, args } }] },
});
const agent = (name: string, responses: LlmResponse[] = [], config: Partial<LlmAgentConfig> = {}) =>
  new LlmAgent({ name, model: new ScriptedLlm({ responses }), ...config });
const modelOf = (a: LlmAgent) => a.model as ScriptedLlm;
const textsOf = (request: LlmRequest | undefined) =>
  (request?.contents ?? []).map((content) => `${content.role}: ${content.parts?.map((part) => part.text ?? '').join(' | ')}`);

/** 決めた出来事を順に出すだけのエージェント（中身の無い出来事・考えの Part などを試す） */
class FixedAgent extends BaseAgent {
  readonly seen: InvocationContext[] = [];
  constructor(name: string, private readonly events: (ctx: InvocationContext) => CreateEventParams[]) {
    super({ name });
  }
  protected override async *runAsyncImpl(ctx: InvocationContext): AsyncGenerator<Event, void, void> {
    this.seen.push(ctx);
    for (const e of this.events(ctx)) {
      yield createEvent({ invocationId: ctx.invocationId, author: this.name, ...e });
    }
  }
}

/** 道具を直に呼ぶための Context。親のセッションは appName・userId・state を決めて作る */
function toolContextOf(params: { appName?: string; userId?: string; state?: Record<string, unknown>; abortSignal?: AbortSignal } = {}) {
  const session = createSession({
    id: 'parent-session',
    appName: params.appName ?? 'parent_app',
    userId: params.userId ?? 'u1',
    state: params.state ?? {},
  });
  const invocationContext = new InvocationContext({ invocationId: 'e-parent', session, abortSignal: params.abortSignal });
  return new Context({ invocationContext });
}

describe('AgentTool の形', () => {
  test('名前と説明は、包んだエージェントのもの（説明が無ければ空の文字）', () => {
    const tool = new AgentTool({ agent: agent('translator', [], { description: '日本語を英語に直す' }) });
    expect(tool.name).toBe('translator');
    expect(tool.description).toBe('日本語を英語に直す');
    expect(new AgentTool({ agent: agent('plain') }).description).toBe('');
  });

  test('isAgentTool は AgentTool だけを見分ける', () => {
    const tool = new AgentTool({ agent: agent('a') });
    expect(isAgentTool(tool)).toBe(true);
    expect(isAgentTool(new FunctionTool({ name: 'f', description: 'f', execute: async () => 'x' }))).toBe(false);
    expect(isAgentTool(null)).toBe(false);
    expect(isAgentTool({})).toBe(false);
  });

  test('関数の宣言は、引数が request（文字）1 つ', () => {
    const tool = new AgentTool({ agent: agent('translator', [], { description: '英語に直す' }) });
    expect(tool._getDeclaration()).toEqual({
      name: 'translator',
      description: '英語に直す',
      parameters: {
        type: 'OBJECT',
        properties: { request: { type: 'STRING' } },
        required: ['request'],
      },
    });
  });

  test('processLlmRequest で、ほかの道具と同じように依頼に入る（toolsDict と config.tools）', async () => {
    const tool = new AgentTool({ agent: agent('translator', [], { description: '英語に直す' }) });
    const llmRequest: LlmRequest = { contents: [] };
    await tool.processLlmRequest({ llmRequest });
    expect(llmRequest.toolsDict?.['translator']).toBe(tool);
    expect(llmRequest.config?.tools?.[0]?.functionDeclarations?.map((d) => d.name)).toEqual(['translator']);
  });
});

describe('AgentTool.runAsync を直に呼ぶ', () => {
  test('request の文字を、子への user の質問にして、子の最後の答えの文字を返す', async () => {
    const child = agent('translator', [say('Hello')]);
    const tool = new AgentTool({ agent: child });
    const result = await tool.runAsync({ args: { request: 'こんにちは' }, toolContext: toolContextOf() });
    expect(result).toBe('Hello');
    expect(textsOf(modelOf(child).requests[0])).toEqual(['user: こんにちは']);
  });

  test('子のセッションは、親の appName と userId で作る', async () => {
    const child = new FixedAgent('child', () => [{ content: { role: 'model', parts: [{ text: 'ok' }] } }]);
    await new AgentTool({ agent: child }).runAsync({ args: { request: 'q' }, toolContext: toolContextOf({ appName: 'shop', userId: 'u9' }) });
    expect(child.seen[0]?.session.appName).toBe('shop');
    expect(child.seen[0]?.session.userId).toBe('u9');
    expect(child.seen[0]?.session.id).not.toBe('parent-session');
  });

  test('親の appName が空なら、包んだエージェントの名前を appName にする', async () => {
    const child = new FixedAgent('child', () => [{ content: { role: 'model', parts: [{ text: 'ok' }] } }]);
    await new AgentTool({ agent: child }).runAsync({ args: { request: 'q' }, toolContext: toolContextOf({ appName: '' }) });
    expect(child.seen[0]?.session.appName).toBe('child');
  });

  test('呼ぶたびに、新しいセッションで回す（子は前の呼び出しを覚えていない）', async () => {
    const child = agent('translator', [say('Hello'), say('Thanks')]);
    const tool = new AgentTool({ agent: child });
    const toolContext = toolContextOf();
    expect(await tool.runAsync({ args: { request: 'こんにちは' }, toolContext })).toBe('Hello');
    expect(await tool.runAsync({ args: { request: 'ありがとう' }, toolContext })).toBe('Thanks');
    expect(textsOf(modelOf(child).requests[1])).toEqual(['user: ありがとう']);
  });

  test('親の state は子に写る。temp: と _adk で始まるキーは写らない', async () => {
    const child = agent('writer', [say('書いた')], { instruction: '話題は {topic}。' });
    const toolContext = toolContextOf({ state: { topic: '秋', 'temp:draft': '下書き', _adk_secret: 'x', 'user:name': '太郎' } });
    await new AgentTool({ agent: child }).runAsync({ args: { request: '書いて' }, toolContext });
    expect(modelOf(child).requests[0]?.config?.systemInstruction).toBe('話題は 秋。');
    const fixed = new FixedAgent('peek', () => [{ content: { role: 'model', parts: [{ text: 'ok' }] } }]);
    await new AgentTool({ agent: fixed }).runAsync({ args: { request: 'q' }, toolContext });
    const childState = fixed.seen[0]?.session.state ?? {};
    expect(childState['topic']).toBe('秋');
    expect(childState['user:name']).toBe('太郎');
    expect('temp:draft' in childState).toBe(false);
    expect('_adk_secret' in childState).toBe(false);
  });

  test('子の出来事の stateDelta は、親の toolContext.state に写る（temp: は写らない）', async () => {
    const child = new FixedAgent('child', () => [
      { actions: { stateDelta: { found: '月', 'temp:scratch': 1 } } },
      { content: { role: 'model', parts: [{ text: 'ok' }] } },
    ]);
    const toolContext = toolContextOf();
    await new AgentTool({ agent: child }).runAsync({ args: { request: 'q' }, toolContext });
    expect(toolContext.state.get('found')).toBe('月');
    expect(toolContext.actions.stateDelta).toEqual({ found: '月' });
  });

  test('stateDelta のキーが全部 temp: なら、親の state は書かない', async () => {
    const child = new FixedAgent('child', () => [
      { actions: { stateDelta: { 'temp:a': 1, 'temp:b': 2 } } },
      { content: { role: 'model', parts: [{ text: 'ok' }] } },
    ]);
    const toolContext = toolContextOf();
    await new AgentTool({ agent: child }).runAsync({ args: { request: 'q' }, toolContext });
    expect(toolContext.actions.stateDelta).toEqual({});
  });

  test('考え（thought）の Part は外し、文章の Part は改行でつなぐ', async () => {
    const child = new FixedAgent('child', () => [
      { content: { role: 'model', parts: [{ text: '考え中', thought: true }, { text: '1 行目' }, { text: '2 行目' }] } },
    ]);
    const result = await new AgentTool({ agent: child }).runAsync({ args: { request: 'q' }, toolContext: toolContextOf() });
    expect(result).toBe('1 行目\n2 行目');
  });

  test('中身の無い出来事が後に続いても、中身のある最後の出来事の文章を返す', async () => {
    const child = new FixedAgent('child', () => [
      { content: { role: 'model', parts: [{ text: '先' }] } },
      { content: { role: 'model', parts: [{ text: '後' }] } },
      {},
      { content: { role: 'model', parts: [] } },
    ]);
    const result = await new AgentTool({ agent: child }).runAsync({ args: { request: 'q' }, toolContext: toolContextOf() });
    expect(result).toBe('後');
  });

  test('中身のある出来事が 1 つも無ければ、空の文字を返す', async () => {
    const child = new FixedAgent('child', () => [{}, { content: { role: 'model', parts: [] } }]);
    const result = await new AgentTool({ agent: child }).runAsync({ args: { request: 'q' }, toolContext: toolContextOf() });
    expect(result).toBe('');
  });

  test('始める前に止められていたら、子を回さずに空の文字を返す', async () => {
    const controller = new AbortController();
    controller.abort();
    const child = agent('child', [say('呼ばれないはず')]);
    const result = await new AgentTool({ agent: child }).runAsync({
      args: { request: 'q' },
      toolContext: toolContextOf({ abortSignal: controller.signal }),
    });
    expect(result).toBe('');
    expect(modelOf(child).requests.length).toBe(0);
  });

  test('途中で止められたら、そこで抜けて何も返さない（undefined）', async () => {
    // 本物のテストと同じく、Runner の runAsync を、1 つ出してから止める偽物に差し替える
    const controller = new AbortController();
    const spy = vi.spyOn(Runner.prototype, 'runAsync').mockImplementation(async function* () {
      yield createEvent({ author: 'child', content: { role: 'model', parts: [{ text: 'hello' }] } });
      controller.abort();
      yield createEvent({ author: 'child', content: { role: 'model', parts: [{ text: 'world' }] } });
    });
    try {
      const result = await new AgentTool({ agent: agent('child') }).runAsync({
        args: { request: 'q' },
        toolContext: toolContextOf({ abortSignal: controller.signal }),
      });
      expect(result).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  test('skipSummarization: true でも、toolContext.actions には書かない', async () => {
    const child = agent('child', [say('ok')]);
    const toolContext = toolContextOf();
    await new AgentTool({ agent: child, skipSummarization: true }).runAsync({ args: { request: 'q' }, toolContext });
    expect(toolContext.actions.skipSummarization).toBeUndefined();
  });

  test('toolContext が無ければ投げる', async () => {
    await expect(new AgentTool({ agent: agent('child') }).runAsync({ args: { request: 'q' } })).rejects.toThrow('AgentTool needs toolContext.');
  });

  test('モデルを持たないエージェント（SequentialAgent）も包める。最後の子の答えが返る', async () => {
    const first = agent('first', [say('案')]);
    const second = agent('second', [say('仕上げ')]);
    const pipeline = new SequentialAgent({ name: 'pipeline', subAgents: [first, second] });
    const result = await new AgentTool({ agent: pipeline }).runAsync({ args: { request: 'q' }, toolContext: toolContextOf() });
    expect(result).toBe('仕上げ');
  });
});

describe('親の LlmAgent の道具として（Runner で回す）', () => {
  async function runParent(parent: LlmAgent, question: string, state?: Record<string, unknown>) {
    const runner = new InMemoryRunner({ agent: parent, appName: 'app' });
    await runner.sessionService.createSession({ appName: 'app', userId: 'u1', sessionId: 's1', state });
    const events: Event[] = [];
    for await (const event of runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user(question) })) {
      events.push(event);
    }
    const session = await runner.sessionService.getSession({ appName: 'app', userId: 'u1', sessionId: 's1' });
    return { events, session };
  }

  test('関数の結果は { result: 子の答え }。親のモデルは、それを読んでもう 1 回答える', async () => {
    const translator = agent('translator', [say('Hello')], { description: '英語に直す' });
    const parent = agent('host', [call('translator', { request: 'こんにちは' }), say('英語では Hello です')], {
      tools: [new AgentTool({ agent: translator })],
    });
    const { events } = await runParent(parent, '「こんにちは」を英語で');
    expect(events.map((e) => e.author)).toEqual(['host', 'host', 'host']);
    expect(events[1]?.content?.parts?.[0]?.functionResponse).toEqual({ id: 'c1', name: 'translator', response: { result: 'Hello' } });
    expect(modelOf(parent).requests.length).toBe(2);
    expect(modelOf(parent).requests[1]?.contents.at(-1)?.parts?.[0]?.functionResponse?.response).toEqual({ result: 'Hello' });
    expect(events.at(-1)?.content?.parts?.[0]?.text).toBe('英語では Hello です');
  });

  test('子は親の会話を読まない。子の会話は、親のセッションに残らない', async () => {
    const translator = agent('translator', [say('Hello')]);
    const parent = agent('host', [call('translator', { request: 'こんにちは' }), say('Hello です')], {
      tools: [new AgentTool({ agent: translator })],
    });
    const { session } = await runParent(parent, '「こんにちは」を英語で');
    expect(textsOf(modelOf(translator).requests[0])).toEqual(['user: こんにちは']);
    expect(session?.events.map((e) => e.author)).toEqual(['user', 'host', 'host', 'host']);
    expect(session?.events.some((e) => e.author === 'translator')).toBe(false);
  });

  test('子が書いた state は、関数の結果の出来事に載って、親のセッションに残る（temp: は残らない）', async () => {
    const save = new FunctionTool({
      name: 'save',
      description: '覚える',
      parameters: z.object({ word: z.string() }),
      execute: async ({ word }, toolContext) => {
        toolContext!.state.set('word', word);
        toolContext!.state.set('temp:note', 'メモ');
        return 'saved';
      },
    });
    const child = agent('keeper', [call('save', { word: '月' }), say('覚えた')], { tools: [save] });
    const parent = agent('host', [call('keeper', { request: '月を覚えて' }), say('覚えました')], {
      tools: [new AgentTool({ agent: child })],
    });
    const { events, session } = await runParent(parent, '月を覚えて', { topic: '秋' });
    expect(events[1]?.actions.stateDelta).toEqual({ word: '月' });
    expect(session?.state['word']).toBe('月');
    expect('temp:note' in (session?.state ?? {})).toBe(false);
  });
});
