import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import {
  Context,
  FunctionTool,
  InMemoryRunner,
  InMemorySessionService,
  LlmAgent,
  ReadonlyContext,
  ScriptedLlm,
  State,
  appendInstructions,
  createEvent,
  createSession,
  injectSessionState,
  mergeStates,
  trimTempDeltaState,
} from '../src/index.ts';
import type { BaseTool, Content, Event, InstructionProvider, LlmRequest, LlmResponse } from '../src/index.ts';

// 第 11 回「State。stateDelta と、指示文への埋め込み」。
// 書く側: 道具が toolContext.state.set を呼ぶと、State は value（session.state）と delta（この呼び出しの actions.stateDelta）の両方に書く。
//   本物は adk-js/core/src/sessions/state.ts の State（29〜196 行）と、agents/context.ts の constructor（88〜105 行）。
// 移す側: Runner の appendEvent が、出来事の stateDelta を state に移す。
//   本物は sessions/base_session_service.ts の appendEvent（170〜180 行）・applyStateEntries（209〜234 行）・
//   trimTempDeltaState（253〜271 行）・mergeStates（300〜316 行）と、in_memory_session_service.ts の appendEvent（292〜348 行）。
// 読む側: 指示文の {key} を、session.state の値で埋める。
//   本物は agents/instructions.ts の injectSessionState（167〜273 行）と、processors/instructions_llm_request_processor.ts（74〜88・139〜154 行）。
// モデルは、台本どおりに答える偽物（ScriptedLlm）。claude は呼ばない。

const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const textOf = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
const callOf = (...names: string[]): LlmResponse => ({
  content: { role: 'model', parts: names.map((name) => ({ functionCall: { name, args: {} } })) },
});
const tool = (name: string, execute: (toolContext: Context) => unknown) =>
  new FunctionTool({ name, description: name, parameters: z.object({}), execute: (_args, toolContext) => execute(toolContext!) });
const KEY = { appName: 'app', userId: 'u1', sessionId: 's1' };

async function collect(generator: AsyncGenerator<Event, void, undefined>): Promise<Event[]> {
  const events: Event[] = [];
  for await (const event of generator) {
    events.push(event);
  }
  return events;
}

async function makeRunner(
  responses: LlmResponse[],
  config: { tools?: BaseTool[]; instruction?: string | InstructionProvider; outputKey?: string; state?: Record<string, unknown> } = {},
) {
  const { state, ...agentConfig } = config;
  const model = new ScriptedLlm({ responses });
  const agent = new LlmAgent({ name: 'memo_agent', model, ...agentConfig });
  const runner = new InMemoryRunner({ agent, appName: 'app' });
  await runner.sessionService.createSession({ ...KEY, state });
  const ask = (text: string, stateDelta?: Record<string, unknown>) =>
    collect(runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user(text), stateDelta }));
  const systemOf = (n: number) => model.requests[n]?.config?.systemInstruction;
  return { model, runner, ask, systemOf };
}

const contextOf = (state: Record<string, unknown>) =>
  new ReadonlyContext({ session: createSession({ id: 's1', appName: 'app', state }) });

describe('sessions/state.ts の State', () => {
  test('set は value と delta の両方に書く', () => {
    const value: Record<string, unknown> = {};
    const delta: Record<string, unknown> = {};
    new State(value, delta).set('memo', '傘');
    expect(value).toEqual({ memo: '傘' });
    expect(delta).toEqual({ memo: '傘' });
  });

  test('get は delta を先に見て、無ければ value、それも無ければ既定の値', () => {
    const state = new State({ a: 1, b: 1 }, { a: 2 });
    expect(state.get('a')).toBe(2);
    expect(state.get('b')).toBe(1);
    expect(state.get('c')).toBeUndefined();
    expect(state.get('c', 9)).toBe(9);
  });

  test('toString のような、もとからある名前は、無いものとして扱う', () => {
    const state = new State();
    expect(state.has('toString')).toBe(false);
    expect(state.get('toString')).toBeUndefined();
  });

  test('__proto__ という名前でも、自分の項目として入る（原型を書き換えない）', () => {
    const value: Record<string, unknown> = {};
    const state = new State(value, {});
    state.set('__proto__', { polluted: true });
    expect(Object.hasOwn(value, '__proto__')).toBe(true);
    expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
    expect(state.get('__proto__')).toEqual({ polluted: true });
  });

  test('has は value か delta のどちらかにあれば true', () => {
    const state = new State({ a: undefined }, { b: 1 });
    expect(state.has('a')).toBe(true);
    expect(state.has('b')).toBe(true);
    expect(state.has('c')).toBe(false);
  });

  test('setDefault は、無いときだけ書く', () => {
    const delta: Record<string, unknown> = {};
    const state = new State({ a: 1 }, delta);
    expect(state.setDefault('a', 5)).toBe(1);
    expect(delta).toEqual({});
    expect(state.setDefault('b', 5)).toBe(5);
    expect(delta).toEqual({ b: 5 });
  });

  test('update・hasDelta・toRecord', () => {
    const value = { a: 1 };
    const state = new State(value, {});
    expect(state.hasDelta()).toBe(false);
    state.update({ b: 2, c: 3 });
    expect(state.hasDelta()).toBe(true);
    expect(value).toEqual({ a: 1, b: 2, c: 3 });
    expect(state.toRecord()).toEqual({ a: 1, b: 2, c: 3 });
  });

  test('頭の言葉は app: / user: / temp:', () => {
    expect([State.APP_PREFIX, State.USER_PREFIX, State.TEMP_PREFIX]).toEqual(['app:', 'user:', 'temp:']);
  });
});

describe('agents/context.ts の Context.state・agents/readonly_context.ts の ReadonlyContext.state', () => {
  test('Context の state.set は、session.state と actions.stateDelta に書く', () => {
    const session = createSession({ id: 's1', appName: 'app' });
    const toolContext = new Context({ invocationContext: { session } });
    toolContext.state.set('memo', '傘');
    expect(session.state).toEqual({ memo: '傘' });
    expect(toolContext.actions.stateDelta).toEqual({ memo: '傘' });
  });

  test('ReadonlyContext の state は session.state を読む。delta は毎回、空の新しいもの', () => {
    const context = contextOf({ memo: '傘' });
    expect(context.state.get('memo')).toBe('傘');
    expect(context.state.hasDelta()).toBe(false);
    expect(context.state).not.toBe(context.state);
  });

  test('invocationContext を渡さなくても作れる（第 8 回までの使い方）', () => {
    const toolContext = new Context();
    toolContext.state.set('memo', '傘');
    expect(toolContext.actions.stateDelta).toEqual({ memo: '傘' });
  });
});

describe('sessions/base_session_service.ts の appendEvent（stateDelta を state に移す）', () => {
  const deltaEvent = (stateDelta: Record<string, unknown>) => createEvent({ invocationId: 'e-1', author: 'a', actions: { stateDelta } });

  test('temp: は渡された session.state に残り、出来事としまったものには残らない', async () => {
    const service = new InMemorySessionService();
    const session = await service.createSession(KEY);
    const event = await service.appendEvent({ session, event: deltaEvent({ memo: '傘', 'temp:draft': '下書き' }) });
    expect(session.state).toEqual({ memo: '傘', 'temp:draft': '下書き' });
    expect(event.actions.stateDelta).toEqual({ memo: '傘' });
    const stored = await service.getSession(KEY);
    expect(stored?.state).toEqual({ memo: '傘' });
    expect(stored?.events[0]?.actions.stateDelta).toEqual({ memo: '傘' });
  });

  test('user: は同じユーザーの別のセッションから見え、別のユーザーからは見えない', async () => {
    const service = new InMemorySessionService();
    const session = await service.createSession(KEY);
    await service.appendEvent({ session, event: deltaEvent({ memo: '傘', 'user:name': 'タロウ' }) });
    const sameUser = await service.createSession({ ...KEY, sessionId: 's2' });
    expect(sameUser.state).toEqual({ 'user:name': 'タロウ' });
    const otherUser = await service.createSession({ ...KEY, userId: 'u2' });
    expect(otherUser.state).toEqual({});
  });

  test('app: は同じアプリの全員から見え、別のアプリからは見えない', async () => {
    const service = new InMemorySessionService();
    const session = await service.createSession(KEY);
    await service.appendEvent({ session, event: deltaEvent({ 'app:notice': '休み' }) });
    expect((await service.createSession({ ...KEY, userId: 'u2' })).state).toEqual({ 'app:notice': '休み' });
    expect((await service.createSession({ ...KEY, appName: 'other' })).state).toEqual({});
  });

  test('createSession に渡した state も、頭の言葉で分ける。temp: は入れない', async () => {
    const service = new InMemorySessionService();
    const created = await service.createSession({ ...KEY, state: { a: 1, 'user:name': 'タロウ', 'app:notice': '休み', 'temp:x': 1 } });
    expect(created.state).toEqual({ a: 1, 'user:name': 'タロウ', 'app:notice': '休み' });
    expect((await service.createSession({ ...KEY, sessionId: 's2' })).state).toEqual({ 'user:name': 'タロウ', 'app:notice': '休み' });
  });

  test('trimTempDeltaState は、temp: だけを出来事から外す', () => {
    const event = trimTempDeltaState(deltaEvent({ a: 1, 'temp:x': 2, 'user:y': 3 }));
    expect(event.actions.stateDelta).toEqual({ a: 1, 'user:y': 3 });
  });

  test('mergeStates は、app: と user: を付け直して 1 つにする。中のものは写し', () => {
    const list = [1];
    const merged = mergeStates({ notice: '休み' }, { name: 'タロウ' }, { list });
    expect(merged).toEqual({ list: [1], 'app:notice': '休み', 'user:name': 'タロウ' });
    expect(merged['list']).not.toBe(list);
  });
});

describe('agents/instructions.ts の injectSessionState（指示文の {key} を埋める）', () => {
  test('{key} を state の値で置き換える。同じ key が 2 回あってもよい', async () => {
    expect(await injectSessionState('{name}さん。{ name } と呼ぶ。', contextOf({ name: 'タロウ' }))).toBe('タロウさん。タロウ と呼ぶ。');
  });

  test('{user:name}・{app:notice} のように、頭の言葉の付いた key も埋める', async () => {
    const context = contextOf({ 'user:name': 'タロウ', 'app:notice': '休み' });
    expect(await injectSessionState('{user:name}/{app:notice}', context)).toBe('タロウ/休み');
  });

  test('無い key は投げる（本物の 91 行と同じ文）', async () => {
    await expect(injectSessionState('{name}', contextOf({}))).rejects.toThrow('Context variable not found: `name`.');
  });

  test('{key?} は、無ければ空の文字。あれば値', async () => {
    expect(await injectSessionState('[{name?}]', contextOf({}))).toBe('[]');
    expect(await injectSessionState('[{name?}]', contextOf({ name: 'タロウ' }))).toBe('[タロウ]');
  });

  test('null と undefined は空の文字、オブジェクトと配列は JSON、数は文字に', async () => {
    const context = contextOf({ a: null, b: { x: 1 }, c: [1, 2], d: 3 });
    expect(await injectSessionState('{a}|{b}|{c}|{d}', context)).toBe('|{"x":1}|[1,2]|3');
  });

  test('名前として読めない波かっこと、$ や \\ のすぐ後の波かっこは、そのまま残す', async () => {
    const template = '{"city": "東京"} ${name} \\{name} {a-b} {other:name} {}';
    expect(await injectSessionState(template, contextOf({ name: 'タロウ' }))).toBe(template);
  });

  test('入れた値の中の {key} は、もう埋めない', async () => {
    expect(await injectSessionState('{a}', contextOf({ a: '{b}', b: 'x' }))).toBe('{b}');
  });

  test('toString のような、もとからある名前は、無いものとして投げる', async () => {
    await expect(injectSessionState('{toString}', contextOf({}))).rejects.toThrow('Context variable not found');
  });
});

describe('models/llm_request.ts の appendInstructions', () => {
  test('指示文が無ければ入れ、あれば空行をはさんで足す', () => {
    const llmRequest: LlmRequest = { contents: [] };
    appendInstructions(llmRequest, ['一つ目']);
    expect(llmRequest.config?.systemInstruction).toBe('一つ目');
    appendInstructions(llmRequest, ['二つ目', '三つ目']);
    expect(llmRequest.config?.systemInstruction).toBe('一つ目\n\n二つ目\n\n三つ目');
    appendInstructions(llmRequest, []);
    expect(llmRequest.config?.systemInstruction).toBe('一つ目\n\n二つ目\n\n三つ目');
  });
});

describe('LlmAgent と Runner を通した State', () => {
  test('道具が state.set した値が、次の一歩の指示文と、次の質問の指示文に入る', async () => {
    const { ask, systemOf, runner } = await makeRunner([callOf('save'), textOf('覚えました'), textOf('傘です')], {
      instruction: 'メモ: [{memo?}]',
      tools: [tool('save', (ctx) => ctx.state.set('memo', '傘'))],
    });
    const events = await ask('傘を覚えて');
    expect(events.map((e) => e.actions.stateDelta)).toEqual([{}, { memo: '傘' }, {}]);
    expect(systemOf(0)).toBe('メモ: []');
    expect(systemOf(1)).toBe('メモ: [傘]');
    await ask('何だった？');
    expect(systemOf(2)).toBe('メモ: [傘]');
    expect((await runner.sessionService.getSession(KEY))?.state).toEqual({ memo: '傘' });
  });

  // 3 通りの書き方 × 3 か所の読む所。state.set が 2 か所に書く理由を、1 つずつ抜いて確かめる
  const ways: [string, (ctx: Context) => void, unknown, string, string][] = [
    ['state.set（両方）', (ctx) => ctx.state.set('memo', '傘'), '傘', 'メモ: [傘]', 'メモ: [傘]'],
    ['session.state だけ', (ctx) => { ctx.invocationContext.session.state['memo'] = '傘'; }, '傘', 'メモ: [傘]', 'メモ: []'],
    ['actions.stateDelta だけ', (ctx) => { ctx.actions.stateDelta['memo'] = '傘'; }, null, 'メモ: [傘]', 'メモ: [傘]'],
  ];
  test.each(ways)('%s: 同時に動く隣の道具・次の一歩・次の質問', async (_name, write, sibling, nextStep, nextQuestion) => {
    let seen: unknown = '読んでいない';
    const { ask, systemOf } = await makeRunner([callOf('save', 'peek'), textOf('はい'), textOf('はい')], {
      instruction: 'メモ: [{memo?}]',
      tools: [tool('save', write), tool('peek', (ctx) => { seen = ctx.state.get('memo') ?? null; })],
    });
    await ask('1 回目');
    await ask('2 回目');
    expect(seen).toBe(sibling);
    expect(systemOf(1)).toBe(nextStep);
    expect(systemOf(2)).toBe(nextQuestion);
  });

  test('temp: は、同じ実行の次の一歩までは見え、次の質問では消えている', async () => {
    const { ask, systemOf } = await makeRunner([callOf('save'), textOf('はい'), textOf('はい')], {
      instruction: '[{temp:draft?}]',
      tools: [tool('save', (ctx) => ctx.state.set('temp:draft', '下書き'))],
    });
    await ask('1 回目');
    await ask('2 回目');
    expect([systemOf(0), systemOf(1), systemOf(2)]).toEqual(['[]', '[下書き]', '[]']);
  });

  test('指示文の key が無ければ、モデルを呼ぶ前に呼ぶ側まで投げる（errorCode の出来事にはならない）', async () => {
    const { ask, model, runner } = await makeRunner([textOf('はい')], { instruction: '{name}さんに答える。' });
    await expect(ask('こんにちは')).rejects.toThrow('Context variable not found: `name`.');
    expect(model.requests).toHaveLength(0);
    expect((await runner.sessionService.getSession(KEY))?.events.map((e) => e.author)).toEqual(['user']);
  });

  test('指示文を関数で渡すと、埋め込みはしない。関数は ReadonlyContext を受け取る', async () => {
    const { ask, systemOf } = await makeRunner([textOf('はい')], {
      instruction: (context) => `${context.state.get<string>('name')} {name}`,
      state: { name: 'タロウ' },
    });
    await ask('こんにちは');
    expect(systemOf(0)).toBe('タロウ {name}');
  });

  test('outputKey を付けると、最後の答えの文章を stateDelta に書く。途中の出来事には書かない', async () => {
    const { ask, runner } = await makeRunner([callOf('noop'), textOf('京都')], { outputKey: 'city', tools: [tool('noop', () => 'ok')] });
    const events = await ask('おすすめは？');
    expect(events.map((e) => e.actions.stateDelta)).toEqual([{}, {}, { city: '京都' }]);
    expect((await runner.sessionService.getSession(KEY))?.state).toEqual({ city: '京都' });
  });

  test('outputKey は、文章の無い最後の出来事（失敗）では書かない', async () => {
    const { ask, runner } = await makeRunner([{ errorCode: '500', errorMessage: 'だめ' }], { outputKey: 'city', state: { city: '奈良' } });
    await ask('おすすめは？');
    expect((await runner.sessionService.getSession(KEY))?.state).toEqual({ city: '奈良' });
  });

  test('Runner.runAsync の stateDelta は、質問の出来事に載り、最初の指示文から使える', async () => {
    const { ask, systemOf, runner } = await makeRunner([textOf('はい')], { instruction: '{name}さんに答える。' });
    await ask('こんにちは', { name: 'タロウ' });
    expect(systemOf(0)).toBe('タロウさんに答える。');
    const stored = await runner.sessionService.getSession(KEY);
    expect(stored?.events[0]?.actions.stateDelta).toEqual({ name: 'タロウ' });
    expect(stored?.state).toEqual({ name: 'タロウ' });
  });

  test('session を渡さずに agent.runAsync を呼んでも、実行の間の state は使える', async () => {
    const model = new ScriptedLlm({ responses: [callOf('save'), textOf('はい')] });
    const agent = new LlmAgent({ name: 'a', model, instruction: '[{memo?}]', tools: [tool('save', (ctx) => ctx.state.set('memo', '傘'))] });
    for await (const _ of agent.runAsync({ newMessage: user('覚えて') })) {
      // 流すだけ
    }
    expect(model.requests.map((r) => r.config?.systemInstruction)).toEqual(['[]', '[傘]']);
    expect(model.requests[1]?.contents).toHaveLength(3);
  });
});
