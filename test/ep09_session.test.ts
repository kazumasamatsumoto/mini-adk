import { afterEach, describe, expect, test, vi } from 'vitest';
import { z } from 'zod';
import {
  FunctionTool,
  InMemorySessionService,
  LlmAgent,
  ScriptedLlm,
  createEvent,
  createSession,
  getContents,
  upsertSessionEvent,
} from '../src/index.ts';
import type { Content, Event, LlmResponse, Session } from '../src/index.ts';

// 第 9 回「Session と SessionService」。
// Session は、1 つの会話の入れ物（id・appName・userId・state・events・lastUpdateTime）。
// InMemorySessionService は、それをメモリの中の表（appName → userId → sessionId）にしまい、
// createSession で作り、getSession で写しを取り出し、appendEvent で出来事を足す。
// appendEvent は、渡された写しと、しまってある本物の、両方に足す（本物の in_memory_session_service.ts 296・343 行）。
// エージェント（LlmAgent）は、session を渡されると、一歩ごとに session.events から依頼の contents を組み直す。
// モデルは、台本どおりに答える偽物（ScriptedLlm）。claude は呼ばない。

const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const textOf = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
const userEvent = (text: string, timestamp?: number): Event =>
  createEvent({ invocationId: 'e-test', author: 'user', content: user(text), timestamp });

const KEY = { appName: 'app', userId: 'u1' };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('sessions/session.ts の createSession', () => {
  test('id と appName だけを渡すと、ほかの項目を空で埋める', () => {
    expect(createSession({ id: 's1', appName: 'app' })).toEqual({
      id: 's1',
      appName: 'app',
      userId: '',
      state: {},
      events: [],
      lastUpdateTime: 0,
    });
  });

  test('渡した項目は、そのまま使う', () => {
    const events = [userEvent('こんにちは')];
    const session = createSession({ id: 's1', appName: 'app', userId: 'u1', state: { a: 1 }, events, lastUpdateTime: 5 });
    expect(session.userId).toBe('u1');
    expect(session.state).toEqual({ a: 1 });
    expect(session.events).toBe(events);
    expect(session.lastUpdateTime).toBe(5);
  });
});

describe('sessions/base_session_service.ts の upsertSessionEvent', () => {
  test('同じ id の出来事が無ければ、後ろに足す', () => {
    const session = createSession({ id: 's1', appName: 'app' });
    const a = userEvent('a');
    const b = userEvent('b');
    upsertSessionEvent(session, a);
    upsertSessionEvent(session, b);
    expect(session.events).toEqual([a, b]);
  });

  test('同じ id の出来事があれば、その場所で置き換える', () => {
    const session = createSession({ id: 's1', appName: 'app' });
    const a = userEvent('a');
    const b = userEvent('b');
    upsertSessionEvent(session, a);
    upsertSessionEvent(session, b);
    const a2 = { ...a, content: user('a2') };
    upsertSessionEvent(session, a2);
    expect(session.events).toEqual([a2, b]);
  });
});

describe('InMemorySessionService の createSession', () => {
  test('id を渡さなければ UUID を作り、events は空、lastUpdateTime は今の時刻', async () => {
    const service = new InMemorySessionService();
    const before = Date.now();
    const session = await service.createSession(KEY);
    expect(session.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(session.appName).toBe('app');
    expect(session.userId).toBe('u1');
    expect(session.events).toEqual([]);
    expect(session.state).toEqual({});
    expect(session.lastUpdateTime).toBeGreaterThanOrEqual(before);
  });

  test('sessionId を渡せば、前後の空白を落として、それを id にする。空白だけなら作る', async () => {
    const service = new InMemorySessionService();
    expect((await service.createSession({ ...KEY, sessionId: '  s1  ' })).id).toBe('s1');
    expect(await service.getSession({ ...KEY, sessionId: 's1' })).toBeDefined();
    expect((await service.createSession({ ...KEY, sessionId: '   ' })).id).toMatch(/^[0-9a-f-]{36}$/);
  });

  test('state を渡せば、そのセッションの state になる', async () => {
    const service = new InMemorySessionService();
    const session = await service.createSession({ ...KEY, sessionId: 's1', state: { city: '東京' } });
    expect(session.state).toEqual({ city: '東京' });
  });

  test('返すのは、しまったものの写し（返ったものを書き換えても、しまったものは変わらない）', async () => {
    const service = new InMemorySessionService();
    const created = await service.createSession({ ...KEY, sessionId: 's1' });
    created.events.push(userEvent('写しに足しただけ'));
    created.state['x'] = 1;
    const got = await service.getSession({ ...KEY, sessionId: 's1' });
    expect(got?.events).toEqual([]);
    expect(got?.state).toEqual({});
  });

  test('同じ sessionId でもう一度作ると、しまってあるものを置き換える（本物と同じ。エラーにしない）', async () => {
    const service = new InMemorySessionService();
    const first = await service.createSession({ ...KEY, sessionId: 's1' });
    await service.appendEvent({ session: first, event: userEvent('1 つ目') });
    await service.createSession({ ...KEY, sessionId: 's1' });
    expect((await service.getSession({ ...KEY, sessionId: 's1' }))?.events).toEqual([]);
  });
});

describe('InMemorySessionService の getSession', () => {
  test('appName・userId・sessionId のどれかが無ければ undefined', async () => {
    const service = new InMemorySessionService();
    await service.createSession({ ...KEY, sessionId: 's1' });
    expect(await service.getSession({ appName: 'other', userId: 'u1', sessionId: 's1' })).toBeUndefined();
    expect(await service.getSession({ appName: 'app', userId: 'u2', sessionId: 's1' })).toBeUndefined();
    expect(await service.getSession({ appName: 'app', userId: 'u1', sessionId: 's2' })).toBeUndefined();
  });

  test('呼ぶたびに、新しい写しを返す（同じ中身・別のオブジェクト）', async () => {
    const service = new InMemorySessionService();
    await service.createSession({ ...KEY, sessionId: 's1' });
    const a = await service.getSession({ ...KEY, sessionId: 's1' });
    const b = await service.getSession({ ...KEY, sessionId: 's1' });
    expect(a).toEqual(b);
    expect(a).not.toBe(b);
    expect(a?.events).not.toBe(b?.events);
  });

  test('写しの events に直接足しても、しまったものには入らない', async () => {
    const service = new InMemorySessionService();
    await service.createSession({ ...KEY, sessionId: 's1' });
    const copy = await service.getSession({ ...KEY, sessionId: 's1' });
    copy!.events.push(userEvent('push しただけ'));
    expect((await service.getSession({ ...KEY, sessionId: 's1' }))?.events).toHaveLength(0);
  });

  test('config.numRecentEvents を渡すと、最後の n 個だけを返す', async () => {
    const service = new InMemorySessionService();
    const session = await service.createSession({ ...KEY, sessionId: 's1' });
    for (const text of ['a', 'b', 'c']) {
      await service.appendEvent({ session, event: userEvent(text) });
    }
    const got = await service.getSession({ ...KEY, sessionId: 's1', config: { numRecentEvents: 2 } });
    expect(got?.events.map((e) => e.content?.parts?.[0]?.text)).toEqual(['b', 'c']);
  });

  test('config.afterTimestamp を渡すと、その時刻より前の出来事を落とす（同じ時刻は残す）', async () => {
    const service = new InMemorySessionService();
    const session = await service.createSession({ ...KEY, sessionId: 's1' });
    await service.appendEvent({ session, event: userEvent('a', 1000) });
    await service.appendEvent({ session, event: userEvent('b', 2000) });
    await service.appendEvent({ session, event: userEvent('c', 3000) });
    const texts = async (afterTimestamp: number) =>
      (await service.getSession({ ...KEY, sessionId: 's1', config: { afterTimestamp } }))?.events.map(
        (e) => e.content?.parts?.[0]?.text,
      );
    expect(await texts(2000)).toEqual(['b', 'c']);
    expect(await texts(500)).toEqual(['a', 'b', 'c']);
    expect(await texts(9000)).toEqual([]);
  });
});

describe('InMemorySessionService の appendEvent', () => {
  test('渡した写しと、しまってあるものの、両方に足す。返すのは渡した出来事', async () => {
    const service = new InMemorySessionService();
    const session = await service.createSession({ ...KEY, sessionId: 's1' });
    const event = userEvent('こんにちは');
    const returned = await service.appendEvent({ session, event });
    expect(returned).toBe(event);
    expect(session.events).toEqual([event]);
    expect((await service.getSession({ ...KEY, sessionId: 's1' }))?.events).toEqual([event]);
  });

  test('lastUpdateTime は、出来事の timestamp になる（写しも、しまったものも）', async () => {
    const service = new InMemorySessionService();
    const session = await service.createSession({ ...KEY, sessionId: 's1' });
    await service.appendEvent({ session, event: userEvent('a', 12345) });
    expect(session.lastUpdateTime).toBe(12345);
    expect((await service.getSession({ ...KEY, sessionId: 's1' }))?.lastUpdateTime).toBe(12345);
  });

  test('actions.stateDelta を、写しとしまったものの state に書く', async () => {
    const service = new InMemorySessionService();
    const session = await service.createSession({ ...KEY, sessionId: 's1', state: { a: 1 } });
    const event = createEvent({ invocationId: 'e-test', author: 'agent', actions: { stateDelta: { b: 2 } } });
    await service.appendEvent({ session, event });
    expect(session.state).toEqual({ a: 1, b: 2 });
    expect((await service.getSession({ ...KEY, sessionId: 's1' }))?.state).toEqual({ a: 1, b: 2 });
  });

  test('同じ id の出来事をもう一度足すと、増やさずに置き換える', async () => {
    const service = new InMemorySessionService();
    const session = await service.createSession({ ...KEY, sessionId: 's1' });
    const event = userEvent('a');
    await service.appendEvent({ session, event });
    await service.appendEvent({ session, event: { ...event, content: user('a2') } });
    const got = await service.getSession({ ...KEY, sessionId: 's1' });
    expect(got?.events).toHaveLength(1);
    expect(got?.events[0]?.content).toEqual(user('a2'));
  });

  test('しまっていないセッションに足すと、写しにだけ入り、警告を出す（投げない）', async () => {
    const service = new InMemorySessionService();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const stray: Session = createSession({ id: 'nope', appName: 'app', userId: 'u1' });
    const event = userEvent('a');
    expect(await service.appendEvent({ session: stray, event })).toBe(event);
    expect(stray.events).toEqual([event]);
    expect(warn).toHaveBeenCalledWith('Failed to append event to session nope: appName app not in sessions');
    expect(await service.getSession({ ...KEY, sessionId: 'nope' })).toBeUndefined();
  });
});

describe('BaseSessionService の getOrCreateSession と deleteSession', () => {
  test('sessionId が無ければ作る。あればそれを返す。無い id なら、その id で作る', async () => {
    const service = new InMemorySessionService();
    const created = await service.getOrCreateSession(KEY);
    await service.appendEvent({ session: created, event: userEvent('a') });
    const again = await service.getOrCreateSession({ ...KEY, sessionId: created.id });
    expect(again.events).toHaveLength(1);
    const fresh = await service.getOrCreateSession({ ...KEY, sessionId: 'new-one' });
    expect(fresh.id).toBe('new-one');
    expect(fresh.events).toEqual([]);
  });

  test('deleteSession で消すと、getSession は undefined。無いものを消しても投げない', async () => {
    const service = new InMemorySessionService();
    await service.createSession({ ...KEY, sessionId: 's1' });
    await service.deleteSession({ ...KEY, sessionId: 's1' });
    expect(await service.getSession({ ...KEY, sessionId: 's1' })).toBeUndefined();
    await expect(service.deleteSession({ ...KEY, sessionId: 's1' })).resolves.toBeUndefined();
  });
});

describe('agents/processors/content_processor_utils.ts の getContents', () => {
  test('content のある出来事の content を、順に並べる（content の無い出来事は飛ばす）', () => {
    const a = userEvent('a');
    const err = createEvent({ invocationId: 'e', author: 'agent', errorCode: 'X', errorMessage: 'x' });
    const b = createEvent({ invocationId: 'e', author: 'agent', content: { role: 'model', parts: [{ text: 'b' }] } });
    expect(getContents([a, err, b])).toEqual([a.content, b.content]);
  });

  test('返すのは content の写し（書き換えても、出来事は変わらない）', () => {
    const a = userEvent('a');
    const [content] = getContents([a]);
    content!.parts!.push({ text: '足した' });
    expect(a.content?.parts).toHaveLength(1);
  });
});

describe('LlmAgent に session を渡す', () => {
  /** 呼ぶ側（第 10 回の Runner がする仕事）: 取り出し → 質問を足す → 出来事を足しながら回す */
  async function turn(service: InMemorySessionService, agent: LlmAgent, sessionId: string, text: string): Promise<Event[]> {
    const session = await service.getSession({ ...KEY, sessionId });
    if (!session) throw new Error('no session');
    await service.appendEvent({ session, event: userEvent(text) });
    const events: Event[] = [];
    for await (const event of agent.runAsync({ session })) {
      await service.appendEvent({ session, event });
      events.push(event);
    }
    return events;
  }

  test('2 回目の質問のとき、モデルへの依頼に 1 回目のやり取りが入っている', async () => {
    const model = new ScriptedLlm({ responses: [textOf('覚えました'), textOf('タロウさんです')] });
    const agent = new LlmAgent({ name: 'memory_agent', model });
    const service = new InMemorySessionService();
    await service.createSession({ ...KEY, sessionId: 's1' });

    await turn(service, agent, 's1', '私はタロウです');
    await turn(service, agent, 's1', '私の名前は？');

    expect(model.requests[0]?.contents).toEqual([user('私はタロウです')]);
    expect(model.requests[1]?.contents).toEqual([
      user('私はタロウです'),
      { role: 'model', parts: [{ text: '覚えました' }] },
      user('私の名前は？'),
    ]);
    const stored = await service.getSession({ ...KEY, sessionId: 's1' });
    expect(stored?.events.map((e) => e.author)).toEqual(['user', 'memory_agent', 'user', 'memory_agent']);
  });

  test('別のセッションには、1 回目のやり取りが入らない', async () => {
    const model = new ScriptedLlm({ responses: [textOf('覚えました'), textOf('分かりません')] });
    const agent = new LlmAgent({ name: 'memory_agent', model });
    const service = new InMemorySessionService();
    await service.createSession({ ...KEY, sessionId: 's1' });
    await service.createSession({ ...KEY, sessionId: 's2' });

    await turn(service, agent, 's1', '私はタロウです');
    await turn(service, agent, 's2', '私の名前は？');

    expect(model.requests[1]?.contents).toEqual([user('私の名前は？')]);
  });

  test('道具を使う一歩の間も、呼ぶ側が足した出来事を、次の一歩の依頼で読む', async () => {
    const tool = new FunctionTool({
      name: 'get_weather',
      description: '天気',
      parameters: z.object({ city: z.string() }),
      execute: () => ({ weather: '雨' }),
    });
    const model = new ScriptedLlm({
      responses: [
        { content: { role: 'model', parts: [{ functionCall: { name: 'get_weather', args: { city: '東京' } } }] } },
        textOf('雨です'),
      ],
    });
    const agent = new LlmAgent({ name: 'weather_agent', model, tools: [tool] });
    const service = new InMemorySessionService();
    await service.createSession({ ...KEY, sessionId: 's1' });

    const events = await turn(service, agent, 's1', '東京の天気は？');

    expect(events).toHaveLength(3);
    const second = model.requests[1]?.contents ?? [];
    expect(second).toHaveLength(3);
    expect(second[1]?.parts?.[0]?.functionCall?.name).toBe('get_weather');
    expect(second[2]?.parts?.[0]?.functionResponse?.response).toEqual({ weather: '雨' });
  });

  test('呼ぶ側が出来事を足さなければ、次の一歩の依頼に入らない（エージェントは session.events だけを読む）', async () => {
    const model = new ScriptedLlm({ responses: [textOf('はい')] });
    const agent = new LlmAgent({ name: 'a', model });
    const session = createSession({ id: 's', appName: 'app', userId: 'u1', events: [userEvent('こんにちは')] });
    for await (const _ of agent.runAsync({ session })) {
      // 足さない
    }
    expect(model.requests[0]?.contents).toEqual([user('こんにちは')]);
    expect(session.events).toHaveLength(1);
  });

  test('invocationId を渡せば、出来事の invocationId はそれになる', async () => {
    const model = new ScriptedLlm({ responses: [textOf('はい')] });
    const agent = new LlmAgent({ name: 'a', model });
    const session = createSession({ id: 's', appName: 'app', events: [userEvent('こんにちは')] });
    const events: Event[] = [];
    for await (const event of agent.runAsync({ session, invocationId: 'e-given' })) {
      events.push(event);
    }
    expect(events[0]?.invocationId).toBe('e-given');
  });

  test('newMessage も session も無いとき、両方あるときは、投げる', async () => {
    const agent = new LlmAgent({ name: 'a', model: new ScriptedLlm({ responses: [] }) });
    const session = createSession({ id: 's', appName: 'app' });
    await expect(agent.runAsync({}).next()).rejects.toThrow('newMessage か session のどちらか 1 つを渡す');
    await expect(agent.runAsync({ session, newMessage: user('x') }).next()).rejects.toThrow(
      'newMessage か session のどちらか 1 つを渡す',
    );
  });
});
