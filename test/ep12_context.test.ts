import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import {
  CallbackContext,
  Context,
  FunctionTool,
  InMemoryRunner,
  InvocationContext,
  LlmAgent,
  LlmCallsLimitExceededError,
  ReadonlyContext,
  ScriptedLlm,
  ToolContext,
  createEvent,
  createEventActions,
  createRunConfig,
  createSession,
  handleFunctionCallsAsync,
  requireAgent,
} from '../src/index.ts';
import type { BaseTool, Content, Event, LlmRequest, LlmResponse, ToolProcessLlmRequest } from '../src/index.ts';

// 第 12 回「InvocationContext と ToolContext」。
// 外側の箱 InvocationContext … 1 回の実行で 1 つ。Runner が作り、エージェントが自分用に写し（agent だけ差し替え）、道具まで届く。
//   本物は adk-js/core/src/agents/invocation_context.ts の class InvocationContext（297〜783 行）。
//   作る側は runner/runner.ts の createInvocationContext（595〜649 行）と agents/base_agent.ts の createInvocationContext（542〜549 行）。
// 内側の箱 Context … 道具の呼び出し 1 つに 1 つ。functionCallId と actions を持ち、外側の箱を指す。
//   本物は agents/context.ts の class Context（62〜268 行）と agents/readonly_context.ts（17〜78 行）。作る側は agents/functions.ts 582〜587 行。
//   ToolContext と CallbackContext は、同じ Context の別名（tools/tool_context.ts 21〜24 行）。
// モデルは、台本どおりに答える偽物（ScriptedLlm）。claude は呼ばない。

const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const textOf = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
const callOf = (...names: string[]): LlmResponse => ({
  content: { role: 'model', parts: names.map((name, i) => ({ functionCall: { id: `c${i + 1}`, name, args: {} } })) },
});
const tool = (name: string, execute: (toolContext: Context) => unknown) =>
  new FunctionTool({ name, description: name, parameters: z.object({}), execute: (_args, toolContext) => execute(toolContext!) });

async function collect(generator: AsyncGenerator<Event, void, undefined>): Promise<Event[]> {
  const events: Event[] = [];
  for await (const event of generator) {
    events.push(event);
  }
  return events;
}

const session = (state: Record<string, unknown> = {}) => createSession({ id: 's1', appName: 'app', userId: 'u1', state });
const agentOf = (responses: LlmResponse[], tools: BaseTool[] = [], name = 'a') => {
  const model = new ScriptedLlm({ responses });
  return { model, agent: new LlmAgent({ name, model, tools }) };
};
const runnerOf = async (responses: LlmResponse[], tools: BaseTool[]) => {
  const { model, agent } = agentOf(responses, tools);
  const runner = new InMemoryRunner({ agent, appName: 'app' });
  await runner.sessionService.createSession({ appName: 'app', userId: 'u1', sessionId: 's1' });
  return { model, agent, runner };
};

describe('InvocationContext（1 回の実行で 1 つの箱）', () => {
  test('渡したものを持つ。appName と userId は session から。endInvocation の既定は false', () => {
    const s = session();
    const controller = new AbortController();
    const context = new InvocationContext({ invocationId: 'e-1', session: s, userContent: user('?'), abortSignal: controller.signal });
    expect(context.invocationId).toBe('e-1');
    expect(context.session).toBe(s);
    expect(context.appName).toBe('app');
    expect(context.userId).toBe('u1');
    expect(context.userContent).toEqual(user('?'));
    expect(context.abortSignal).toBe(controller.signal);
    expect(context.endInvocation).toBe(false);
    expect(context.agent).toBeUndefined();
  });

  test('incrementLlmCallCount: maxLlmCalls を超えたら投げる', () => {
    const context = new InvocationContext({ invocationId: 'e-1', session: session(), runConfig: createRunConfig({ maxLlmCalls: 2 }) });
    context.incrementLlmCallCount();
    context.incrementLlmCallCount();
    expect(() => context.incrementLlmCallCount()).toThrow(LlmCallsLimitExceededError);
    expect(() => context.incrementLlmCallCount()).toThrow('Max number of llm calls limit of 2 exceeded');
  });

  test('maxLlmCalls が 0 以下か、runConfig が無ければ、上限なし', () => {
    for (const runConfig of [createRunConfig({ maxLlmCalls: 0 }), undefined]) {
      const context = new InvocationContext({ invocationId: 'e-1', session: session(), runConfig });
      for (let i = 0; i < 600; i++) context.incrementLlmCallCount();
    }
  });

  test('clone: 渡した項目だけを差し替える。session は同じもの、endInvocation は別々', () => {
    const original = new InvocationContext({ invocationId: 'e-1', session: session(), userContent: user('前') });
    const copy = original.clone({ userContent: user('後') });
    expect(copy).toBeInstanceOf(InvocationContext);
    expect(copy.userContent).toEqual(user('後'));
    expect(original.userContent).toEqual(user('前'));
    expect(copy.session).toBe(original.session);
    copy.endInvocation = true;
    expect(original.endInvocation).toBe(false);
  });

  test('clone しても、モデルを呼んだ回数は、同じ数え係で数える', () => {
    const original = new InvocationContext({ invocationId: 'e-1', session: session(), runConfig: createRunConfig({ maxLlmCalls: 2 }) });
    const copy = original.clone();
    original.incrementLlmCallCount();
    copy.incrementLlmCallCount();
    expect(() => original.incrementLlmCallCount()).toThrow(LlmCallsLimitExceededError);
  });

  test('別に作った箱どうしは、回数を分け合わない', () => {
    const make = () => new InvocationContext({ invocationId: 'e-1', session: session(), runConfig: createRunConfig({ maxLlmCalls: 1 }) });
    make().incrementLlmCallCount();
    expect(() => make().incrementLlmCallCount()).not.toThrow();
  });

  test('requireAgent: agent があれば返し、無ければ投げる', () => {
    const { agent } = agentOf([]);
    expect(requireAgent(new InvocationContext({ invocationId: 'e-1', session: session(), agent }))).toBe(agent);
    expect(() => requireAgent(new InvocationContext({ invocationId: 'e-1', session: session() }))).toThrow('InvocationContext.agent is not set');
  });
});

describe('createRunConfig', () => {
  test('maxLlmCalls の既定は 500。渡せばそれを使う', () => {
    expect(createRunConfig().maxLlmCalls).toBe(500);
    expect(createRunConfig({ maxLlmCalls: 3 }).maxLlmCalls).toBe(3);
  });
});

describe('ReadonlyContext と Context（外側の箱を指す窓口）', () => {
  const make = () => {
    const { agent } = agentOf([], [], 'weather_agent');
    const controller = new AbortController();
    return new InvocationContext({ invocationId: 'e-1', session: session({ memo: '傘' }), userContent: user('東京は？'), agent, abortSignal: controller.signal });
  };

  test('読むもの（質問・実行の id・ユーザー・セッション・エージェントの名前）は、外側の箱から引く', () => {
    const invocationContext = make();
    const context = new ReadonlyContext(invocationContext);
    expect(context.invocationContext).toBe(invocationContext);
    expect(context.userContent).toBe(invocationContext.userContent);
    expect(context.invocationId).toBe('e-1');
    expect(context.userId).toBe('u1');
    expect(context.sessionId).toBe('s1');
    expect(context.agentName).toBe('weather_agent');
    expect(context.session).toBe(invocationContext.session);
    expect(context.state.get('memo')).toBe('傘');
  });

  test('agent の無い箱で agentName を読むと、名前の付いたエラー', () => {
    const context = new ReadonlyContext(new InvocationContext({ invocationId: 'e-1', session: session() }));
    expect(() => context.agentName).toThrow('InvocationContext.agent is not set');
  });

  test('Context は ReadonlyContext を継ぎ、functionCallId・actions・abortSignal を足す', () => {
    const invocationContext = make();
    const context = new Context({ invocationContext, functionCallId: 'c1' });
    expect(context).toBeInstanceOf(ReadonlyContext);
    expect(context.functionCallId).toBe('c1');
    expect(context.abortSignal).toBe(invocationContext.abortSignal);
    expect(context.userContent).toEqual(user('東京は？'));
    expect(context.actions).toEqual(createEventActions());
  });

  test('同じ箱から Context を 2 つ作ると、actions は別々、session.state は同じ', () => {
    const invocationContext = make();
    const a = new Context({ invocationContext, functionCallId: 'c1' });
    const b = new Context({ invocationContext, functionCallId: 'c2' });
    a.state.set('memo', '長靴');
    expect(a.actions.stateDelta).toEqual({ memo: '長靴' });
    expect(b.actions.stateDelta).toEqual({});
    expect(b.state.get('memo')).toBe('長靴');
    expect(a.invocationContext).toBe(b.invocationContext);
  });

  test('ToolContext と CallbackContext は、Context の別名（同じクラス）', () => {
    expect(ToolContext).toBe(Context);
    expect(CallbackContext).toBe(Context);
  });
});

describe('道具まで届く', () => {
  test('同時に動いた 2 つの道具の toolContext: 箱は別々、指す InvocationContext は同じ', async () => {
    const seen: Context[] = [];
    const tools = [tool('one', (c) => void seen.push(c)), tool('two', (c) => void seen.push(c))];
    const { agent, runner } = await runnerOf([callOf('one', 'two'), textOf('はい')], tools);
    const events = await collect(runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user('東京は？') }));
    const [a, b] = seen as [Context, Context];
    expect(a).not.toBe(b);
    expect([a.functionCallId, b.functionCallId]).toEqual(['c1', 'c2']);
    expect(a.actions).not.toBe(b.actions);
    expect(a.invocationContext).toBe(b.invocationContext);
    expect(a.userContent).toEqual(user('東京は？'));
    expect(a.userId).toBe('u1');
    expect(a.sessionId).toBe('s1');
    expect(a.agentName).toBe('a');
    expect(requireAgent(a.invocationContext)).toBe(agent);
    expect(a.invocationId).toBe(events[0]!.invocationId);
  });

  test('次の一歩でも、指す InvocationContext は同じ。次の質問では、新しい箱', async () => {
    const seen: Context[] = [];
    const { runner } = await runnerOf([callOf('one'), callOf('one'), textOf('はい'), callOf('one'), textOf('はい')], [tool('one', (c) => void seen.push(c))]);
    for (const text of ['1', '2']) {
      await collect(runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user(text) }));
    }
    expect(seen).toHaveLength(3);
    expect(seen[0]!.invocationContext).toBe(seen[1]!.invocationContext);
    expect(seen[0]!.invocationContext).not.toBe(seen[2]!.invocationContext);
    expect(seen[0]!.invocationId).not.toBe(seen[2]!.invocationId);
  });

  test('結果の出来事の author と invocationId は、InvocationContext から', async () => {
    const { agent } = agentOf([], [], 'weather_agent');
    const invocationContext = new InvocationContext({ invocationId: 'e-9', session: session(), agent });
    const functionCallEvent = createEvent({ author: 'weather_agent', ...callOf('one') });
    const event = await handleFunctionCallsAsync({ invocationContext, functionCallEvent, toolsDict: { one: tool('one', () => 'ok') } });
    expect(event?.author).toBe('weather_agent');
    expect(event?.invocationId).toBe('e-9');
  });

  test('processLlmRequest にも toolContext を渡す。actions は、モデルの返事の出来事のもの', async () => {
    class NoteTool extends FunctionTool {
      override async processLlmRequest(request: ToolProcessLlmRequest): Promise<void> {
        await super.processLlmRequest(request);
        expect(request.toolContext!.functionCallId).toBeUndefined();
        request.toolContext!.actions.stateDelta['asked_by'] = request.toolContext!.userId;
      }
    }
    const { runner } = await runnerOf([textOf('はい')], [new NoteTool({ name: 'note', description: 'note', execute: () => 'ok' })]);
    const events = await collect(runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user('?') }));
    expect(events[0]!.actions.stateDelta).toEqual({ asked_by: 'u1' });
  });
});

describe('エージェントは、自分用の写しを作る', () => {
  test('道具が endInvocation を true にすると、結果の出来事まで流して、次のモデル呼び出しをせずに止まる', async () => {
    const stop = tool('stop', (c) => {
      c.invocationContext.endInvocation = true;
      return 'ok';
    });
    const { model, runner } = await runnerOf([callOf('stop'), textOf('ここには来ない')], [stop]);
    const events = await collect(runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user('?') }));
    expect(events).toHaveLength(2);
    expect(events[1]!.content?.parts?.[0]?.functionResponse?.name).toBe('stop');
    expect(model.requests).toHaveLength(1);
  });

  test('endInvocation は、呼んだ側の箱には伝わらない。agent も、呼んだ側の箱はもとのまま', async () => {
    let inner: InvocationContext | undefined;
    const stop = tool('stop', (c) => {
      inner = c.invocationContext;
      inner.endInvocation = true;
    });
    const { agent } = agentOf([callOf('stop')], [stop]);
    const parent = new InvocationContext({ invocationId: 'e-1', session: session() });
    await collect(agent.runAsync(parent));
    expect(inner).not.toBe(parent);
    expect(inner!.session).toBe(parent.session);
    expect(inner!.endInvocation).toBe(true);
    expect(parent.endInvocation).toBe(false);
    expect(inner!.agent).toBe(agent);
    expect(parent.agent).toBeUndefined();
  });

  test('endInvocation がはじめから true の箱を渡すと、モデルを呼ばずに終わる', async () => {
    const { model, agent } = agentOf([textOf('来ない')]);
    const parent = new InvocationContext({ invocationId: 'e-1', session: session(), endInvocation: true });
    expect(await collect(agent.runAsync(parent))).toEqual([]);
    expect(model.requests).toHaveLength(0);
  });

  test('1 つの箱で 2 人を回すと、maxLlmCalls は 2 人あわせて数える', async () => {
    const first = agentOf([textOf('1'), textOf('1')], [], 'first');
    const second = agentOf([textOf('2')], [], 'second');
    const parent = new InvocationContext({ invocationId: 'e-1', session: session(), runConfig: createRunConfig({ maxLlmCalls: 1 }) });
    expect((await collect(first.agent.runAsync(parent)))[0]?.content?.parts?.[0]?.text).toBe('1');
    const events = await collect(second.agent.runAsync(parent));
    expect(events[0]?.errorMessage).toBe('Max number of llm calls limit of 1 exceeded');
    expect(second.model.requests).toHaveLength(0);
  });

  test('Runner は、渡した runConfig と abortSignal も箱に入れる', async () => {
    const controller = new AbortController();
    let seen: Context | undefined;
    const { runner } = await runnerOf([callOf('one'), textOf('はい')], [tool('one', (c) => void (seen = c))]);
    await collect(runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user('?'), runConfig: { maxLlmCalls: 7 }, abortSignal: controller.signal }));
    expect(seen!.invocationContext.runConfig?.maxLlmCalls).toBe(7);
    expect(seen!.abortSignal).toBe(controller.signal);
    expect(seen!.invocationContext.sessionService).toBe(runner.sessionService);
  });
});

describe('前の回までの呼び方', () => {
  test('agent.runAsync({ newMessage }) でも、道具は質問を読める', async () => {
    let seen: Context | undefined;
    const { agent } = agentOf([callOf('one'), textOf('はい')], [tool('one', (c) => void (seen = c))]);
    const events = await collect(agent.runAsync({ newMessage: user('東京は？') }));
    expect(events).toHaveLength(3);
    expect(seen!.userContent).toEqual(user('東京は？'));
    const llmRequest: LlmRequest = { contents: [] };
    await tool('one', () => 'ok').processLlmRequest({ llmRequest });
    expect(Object.keys(llmRequest.toolsDict ?? {})).toEqual(['one']);
  });
});
