import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import {
  FunctionTool,
  InMemoryRunner,
  InMemorySessionService,
  LlmAgent,
  Runner,
  ScriptedLlm,
  SessionNotFoundError,
  createEvent,
} from '../src/index.ts';
import type { BaseTool, Content, Event, LlmResponse } from '../src/index.ts';

// 第 10 回「Runner」。
// Runner は、全部をつなぐ係。runAsync の中で、
//   セッションを取り出す（resolveSession → getSession）→ 質問を user の出来事にして足す（appendNewMessageToSession → appendEvent）
//   → エージェントを回す（agent.runAsync）→ 出来事を 1 つ受けるたびに足し（processAndAppendEvent → appendEvent）、それから yield する。
// 本物は adk-js/core/src/runner/runner.ts の runAsync → runAsyncInternal（404〜593 行）・resolveSession（316〜325 行）・
// appendNewMessageToSession（651〜704 行）・runAsyncWithPlugins（944〜1020 行）・runRoot（1162〜1171 行）・processAndAppendEvent（1179〜1222 行）。
// InMemoryRunner は、しまう係に InMemorySessionService を入れた Runner（in_memory_runner.ts 38〜86 行）。
// モデルは、台本どおりに答える偽物（ScriptedLlm）。claude は呼ばない。

const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const textOf = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
const KEY = { appName: 'app', userId: 'u1', sessionId: 's1' };

/** 1 回の runAsync で流れてきた出来事を全部集める */
async function collect(generator: AsyncGenerator<Event, void, undefined>): Promise<Event[]> {
  const events: Event[] = [];
  for await (const event of generator) {
    events.push(event);
  }
  return events;
}

function makeRunner(responses: LlmResponse[], tools: BaseTool[] = []) {
  const model = new ScriptedLlm({ responses });
  const agent = new LlmAgent({ name: 'memo_agent', model, tools });
  const sessionService = new InMemorySessionService();
  const runner = new Runner({ appName: 'app', agent, sessionService });
  return { model, agent, sessionService, runner };
}

describe('runner/runner.ts の Runner の constructor', () => {
  test('渡した appName・agent・sessionService を持つ。autoCreateSession の既定は false', () => {
    const { agent, sessionService, runner } = makeRunner([]);
    expect(runner.appName).toBe('app');
    expect(runner.agent).toBe(agent);
    expect(runner.sessionService).toBe(sessionService);
    expect(runner.autoCreateSession).toBe(false);
  });

  test('agent が無ければ投げる（本物の 277〜281 行と同じ文）', () => {
    expect(
      () =>
        new Runner({
          appName: 'app',
          agent: undefined as unknown as LlmAgent,
          sessionService: new InMemorySessionService(),
        }),
    ).toThrow('agent must be provided in runner constructor');
  });
});

describe('Runner.runAsync（セッションを取り出す）', () => {
  test('セッションが無ければ SessionNotFoundError を投げる。モデルは呼ばない', async () => {
    const { model, runner } = makeRunner([textOf('はい')]);
    const error = await collect(runner.runAsync({ userId: 'u1', sessionId: 'nope', newMessage: user('こんにちは') })).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(SessionNotFoundError);
    expect((error as Error).name).toBe('SessionNotFoundError');
    expect((error as Error).message).toBe('Session not found: nope (appName=app, userId=u1)');
    expect(model.requests).toHaveLength(0);
  });

  test('autoCreateSession: true なら、無いセッションを作ってから回す', async () => {
    const model = new ScriptedLlm({ responses: [textOf('はい')] });
    const sessionService = new InMemorySessionService();
    const runner = new Runner({
      appName: 'app',
      agent: new LlmAgent({ name: 'memo_agent', model }),
      sessionService,
      autoCreateSession: true,
    });
    const events = await collect(runner.runAsync({ userId: 'u1', sessionId: 'new1', newMessage: user('こんにちは') }));
    expect(events).toHaveLength(1);
    const stored = await sessionService.getSession({ appName: 'app', userId: 'u1', sessionId: 'new1' });
    expect(stored?.events.map((e) => e.author)).toEqual(['user', 'memo_agent']);
  });

  test('newMessage も invocationId も無ければ投げる', async () => {
    const { sessionService, runner } = makeRunner([textOf('はい')]);
    await sessionService.createSession(KEY);
    await expect(collect(runner.runAsync({ userId: 'u1', sessionId: 's1' }))).rejects.toThrow(
      'Running an agent requires either a newMessage or an invocationId',
    );
  });

  test('はじめから止まっていれば、何も足さずに終わる', async () => {
    const { model, sessionService, runner } = makeRunner([textOf('はい')]);
    await sessionService.createSession(KEY);
    const controller = new AbortController();
    controller.abort();
    const events = await collect(
      runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user('こんにちは'), abortSignal: controller.signal }),
    );
    expect(events).toEqual([]);
    expect(model.requests).toHaveLength(0);
    const stored = await sessionService.getSession(KEY);
    expect(stored?.events).toHaveLength(0);
  });
});

describe('Runner.runAsync（質問を足す）', () => {
  test('質問を author が user の出来事にして、セッションに足してからエージェントを回す', async () => {
    const { model, sessionService, runner } = makeRunner([textOf('こんにちは。')]);
    await sessionService.createSession(KEY);
    await collect(runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user('こんにちは') }));

    const stored = await sessionService.getSession(KEY);
    const first = stored!.events[0]!;
    expect(first.author).toBe('user');
    expect(first.content).toEqual(user('こんにちは'));
    // モデルへの 1 回目の依頼に、足した質問が入っている（エージェントは session.events を読む）
    expect(model.requests[0]!.contents).toEqual([user('こんにちは')]);
  });

  test('role が user でない質問は、role を user に直す（本物の 420〜422 行）', async () => {
    const { model, sessionService, runner } = makeRunner([textOf('はい')]);
    await sessionService.createSession(KEY);
    await collect(runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: { parts: [{ text: 'role なし' }] } }));
    expect(model.requests[0]!.contents).toEqual([user('role なし')]);
  });

  test('parts が空の質問は投げる（本物の 661〜663 行と同じ文）', async () => {
    const { model, sessionService, runner } = makeRunner([textOf('はい')]);
    await sessionService.createSession(KEY);
    await expect(
      collect(runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: { role: 'user', parts: [] } })),
    ).rejects.toThrow('No parts in the newMessage.');
    expect(model.requests).toHaveLength(0);
  });

  test('質問の出来事と、エージェントの出来事は、同じ invocationId（e- で始まる）を持つ', async () => {
    const { sessionService, runner } = makeRunner([textOf('はい')]);
    await sessionService.createSession(KEY);
    const events = await collect(runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user('こんにちは') }));
    const stored = await sessionService.getSession(KEY);
    const invocationId = stored!.events[0]!.invocationId;
    expect(invocationId).toMatch(/^e-/);
    expect(events[0]!.invocationId).toBe(invocationId);
  });

  test('invocationId を渡せば、それを使う', async () => {
    const { sessionService, runner } = makeRunner([textOf('はい')]);
    await sessionService.createSession(KEY);
    await collect(
      runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user('こんにちは'), invocationId: 'e-given' }),
    );
    const stored = await sessionService.getSession(KEY);
    expect(stored!.events.map((e) => e.invocationId)).toEqual(['e-given', 'e-given']);
  });
});

describe('Runner.runAsync（出来事を足して yield）', () => {
  test('受け取った時点で、その出来事はもうセッションにしまってある（足してから yield する）', async () => {
    const getWeather = new FunctionTool({
      name: 'get_weather',
      description: '都市の今の天気を返す。',
      parameters: z.object({ city: z.string() }),
      execute: ({ city }) => ({ city, weather: '雨' }),
    });
    const { sessionService, runner } = makeRunner(
      [
        { content: { role: 'model', parts: [{ functionCall: { name: 'get_weather', args: { city: '東京' } } }] } },
        textOf('東京は雨です。'),
      ],
      [getWeather],
    );
    await sessionService.createSession(KEY);

    const storedCounts: number[] = [];
    const storedLastIds: string[] = [];
    const receivedIds: string[] = [];
    for await (const event of runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user('東京の天気は？') })) {
      const stored = await sessionService.getSession(KEY);
      storedCounts.push(stored!.events.length);
      storedLastIds.push(stored!.events.at(-1)!.id);
      receivedIds.push(event.id);
    }
    // 関数呼び出し・関数の結果・答えの 3 つ。どれも、受け取った時点で、しまったものの最後に入っている
    expect(receivedIds).toHaveLength(3);
    expect(storedCounts).toEqual([2, 3, 4]);
    expect(storedLastIds).toEqual(receivedIds);
  });

  test('1 つ目で break すると、しまってあるのは質問と 1 つ目だけ。道具も 2 回目のモデルも動かない', async () => {
    let toolRuns = 0;
    const getWeather = new FunctionTool({
      name: 'get_weather',
      description: '都市の今の天気を返す。',
      parameters: z.object({ city: z.string() }),
      execute: () => {
        toolRuns++;
        return '雨';
      },
    });
    const { model, sessionService, runner } = makeRunner(
      [
        { content: { role: 'model', parts: [{ functionCall: { name: 'get_weather', args: { city: '東京' } } }] } },
        textOf('東京は雨です。'),
      ],
      [getWeather],
    );
    await sessionService.createSession(KEY);
    for await (const event of runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user('東京の天気は？') })) {
      expect(event.content?.parts?.[0]?.functionCall?.name).toBe('get_weather');
      break;
    }
    const stored = await sessionService.getSession(KEY);
    expect(stored!.events.map((e) => e.author)).toEqual(['user', 'memo_agent']);
    expect(toolRuns).toBe(0);
    expect(model.requests).toHaveLength(1);
  });

  test('2 回目の runAsync の依頼に、1 回目の質問と答えが入る（同じセッション）', async () => {
    const { model, sessionService, runner } = makeRunner([textOf('タロウさんですね。'), textOf('タロウです。')]);
    await sessionService.createSession(KEY);
    await collect(runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user('私はタロウです。') }));
    await collect(runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user('私の名前は？') }));
    expect(model.requests[1]!.contents).toEqual([
      user('私はタロウです。'),
      textOf('タロウさんですね。').content,
      user('私の名前は？'),
    ]);
    const stored = await sessionService.getSession(KEY);
    expect(stored!.events.map((e) => e.author)).toEqual(['user', 'memo_agent', 'user', 'memo_agent']);
    // 2 回の実行は、別の invocationId
    expect(stored!.events[0]!.invocationId).not.toBe(stored!.events[2]!.invocationId);
  });

  test('invocationId の無い出来事には、その実行の invocationId を入れてから足す（本物の 1190〜1192 行）', async () => {
    const sessionService = new InMemorySessionService();
    const agent = new LlmAgent({ name: 'memo_agent', model: new ScriptedLlm({ responses: [] }) });
    // エージェントの代わりに、invocationId の無い出来事を 1 つだけ流す
    agent.runAsync = async function* () {
      yield createEvent({ author: 'memo_agent', content: { role: 'model', parts: [{ text: 'id なし' }] } });
    };
    const runner = new Runner({ appName: 'app', agent, sessionService });
    await sessionService.createSession(KEY);
    const events = await collect(
      runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user('こんにちは'), invocationId: 'e-run' }),
    );
    expect(events[0]!.invocationId).toBe('e-run');
    const stored = await sessionService.getSession(KEY);
    expect(stored!.events[1]!.invocationId).toBe('e-run');
  });

  test('途中で止めると、その先の出来事を yield しない', async () => {
    const controller = new AbortController();
    const getWeather = new FunctionTool({
      name: 'get_weather',
      description: '都市の今の天気を返す。',
      parameters: z.object({ city: z.string() }),
      execute: () => {
        controller.abort();
        return '雨';
      },
    });
    const { model, sessionService, runner } = makeRunner(
      [
        { content: { role: 'model', parts: [{ functionCall: { name: 'get_weather', args: { city: '東京' } } }] } },
        textOf('東京は雨です。'),
      ],
      [getWeather],
    );
    await sessionService.createSession(KEY);
    const events = await collect(
      runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user('東京の天気は？'), abortSignal: controller.signal }),
    );
    // 関数呼び出しの出来事だけ。道具の中で止めたので、結果の出来事は yield しない
    expect(events).toHaveLength(1);
    expect(model.requests).toHaveLength(1);
  });
});

describe('Runner.runEphemeral', () => {
  test('セッションを作らずに呼べる。質問がモデルへの依頼に入る', async () => {
    const { model, runner } = makeRunner([textOf('はい')]);
    const events = await collect(runner.runEphemeral({ userId: 'u1', newMessage: user('こんにちは') }));
    expect(events.map((e) => e.author)).toEqual(['memo_agent']);
    expect(events[0]!.invocationId).toMatch(/^e-/);
    expect(model.requests[0]!.contents).toEqual([user('こんにちは')]);
  });

  test('回している間はセッションがあり、終わると getSession が undefined を返す', async () => {
    const sessionService = new InMemorySessionService();
    const created: string[] = [];
    const original = sessionService.createSession.bind(sessionService);
    sessionService.createSession = async (request) => {
      const session = await original(request);
      created.push(session.id);
      return session;
    };
    const runner = new Runner({
      appName: 'app',
      agent: new LlmAgent({ name: 'memo_agent', model: new ScriptedLlm({ responses: [textOf('はい')] }) }),
      sessionService,
    });
    let storedDuring = 0;
    for await (const _event of runner.runEphemeral({ userId: 'u1', newMessage: user('こんにちは') })) {
      const during = await sessionService.getSession({ appName: 'app', userId: 'u1', sessionId: created[0]! });
      storedDuring = during!.events.length;
    }
    expect(created).toHaveLength(1);
    expect(storedDuring).toBe(2);
    const after = await sessionService.getSession({ appName: 'app', userId: 'u1', sessionId: created[0]! });
    expect(after).toBeUndefined();
  });

  test('途中で break しても、セッションは消える（finally）', async () => {
    const sessionService = new InMemorySessionService();
    const created: string[] = [];
    const original = sessionService.createSession.bind(sessionService);
    sessionService.createSession = async (request) => {
      const session = await original(request);
      created.push(session.id);
      return session;
    };
    const runner = new Runner({
      appName: 'app',
      agent: new LlmAgent({ name: 'memo_agent', model: new ScriptedLlm({ responses: [textOf('はい')] }) }),
      sessionService,
    });
    for await (const _event of runner.runEphemeral({ userId: 'u1', newMessage: user('こんにちは') })) {
      break;
    }
    const after = await sessionService.getSession({ appName: 'app', userId: 'u1', sessionId: created[0]! });
    expect(after).toBeUndefined();
  });
});

describe('runner/in_memory_runner.ts の InMemoryRunner', () => {
  test('しまう係は InMemorySessionService。appName の既定は InMemoryRunner', () => {
    const agent = new LlmAgent({ name: 'memo_agent', model: new ScriptedLlm({ responses: [] }) });
    const runner = new InMemoryRunner({ agent });
    expect(runner).toBeInstanceOf(Runner);
    expect(runner.sessionService).toBeInstanceOf(InMemorySessionService);
    expect(runner.appName).toBe('InMemoryRunner');
    expect(runner.agent).toBe(agent);
  });

  test('appName を渡せば、それを使う。Runner と同じに回る', async () => {
    const model = new ScriptedLlm({ responses: [textOf('はい')] });
    const runner = new InMemoryRunner({ agent: new LlmAgent({ name: 'memo_agent', model }), appName: 'memo_app' });
    await runner.sessionService.createSession({ appName: 'memo_app', userId: 'u1', sessionId: 's1' });
    const events = await collect(runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user('こんにちは') }));
    expect(events.map((e) => e.author)).toEqual(['memo_agent']);
    const stored = await runner.sessionService.getSession({ appName: 'memo_app', userId: 'u1', sessionId: 's1' });
    expect(stored!.events).toHaveLength(2);
  });

  test('runner ごとに、別の InMemorySessionService を持つ', () => {
    const agent = new LlmAgent({ name: 'memo_agent', model: new ScriptedLlm({ responses: [] }) });
    expect(new InMemoryRunner({ agent }).sessionService).not.toBe(new InMemoryRunner({ agent }).sessionService);
  });
});
