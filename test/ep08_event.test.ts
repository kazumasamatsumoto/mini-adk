import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import {
  BaseLlm,
  Context,
  FunctionTool,
  LlmAgent,
  ScriptedLlm,
  createEvent,
  createEventActions,
  createNewEventId,
  getFunctionCalls,
  getFunctionResponses,
  handleFunctionCallsAsync,
  isDefaultEventActions,
  isFinalResponse,
  mergeEventActions,
  mergeParallelFunctionResponseEvents,
  newInvocationContextId,
} from '../src/index.ts';
import type { BaseTool, Content, Event, LlmResponse } from '../src/index.ts';

// 第 8 回「Event」。
// 出来事（Event）は、モデルの返事（LlmResponse）に、id・invocationId・author・actions（EventActions）・timestamp などを足したもの。
// 作るのは createEvent、actions の入れ物を作るのは createEventActions、いくつかの actions を 1 つにするのは mergeEventActions。
// エージェント（LlmAgent）は、出来事を AsyncGenerator で 1 つずつ yield し、受け取る側が引いた分だけ進む。
// モデルは、台本どおりに答える偽物（ScriptedLlm）。claude は呼ばない。

const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const callOf = (name: string, args: Record<string, unknown>): LlmResponse => ({
  content: { role: 'model', parts: [{ functionCall: { name, args } }] },
});
const textOf = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });

async function collect(generator: AsyncGenerator<Event, void, void>): Promise<Event[]> {
  const out: Event[] = [];
  for await (const event of generator) {
    out.push(event);
  }
  return out;
}

const toolsDictOf = (...tools: BaseTool[]): Record<string, BaseTool> =>
  Object.fromEntries(tools.map((tool) => [tool.name, tool]));

describe('events/event_actions.ts の createEventActions', () => {
  test('何も渡さなければ、入れ物の項目（stateDelta・artifactDelta）を空のオブジェクトにして返す', () => {
    expect(createEventActions()).toEqual({ stateDelta: {}, artifactDelta: {} });
  });

  test('渡した項目は、既定の上に重ねる', () => {
    const actions = createEventActions({ skipSummarization: true, stateDelta: { a: 1 } });
    expect(actions).toEqual({ skipSummarization: true, stateDelta: { a: 1 }, artifactDelta: {} });
  });

  test('毎回、新しいオブジェクトを返す（渡したオブジェクトそのものではない）', () => {
    const state = { escalate: true };
    const actions = createEventActions(state);
    expect(actions).not.toBe(state);
    expect(createEventActions().stateDelta).not.toBe(createEventActions().stateDelta);
  });

  test('isDefaultEventActions: 何も入っていなければ true。1 つでも入れば false（false を入れても）', () => {
    expect(isDefaultEventActions(createEventActions())).toBe(true);
    expect(isDefaultEventActions(createEventActions({ stateDelta: { a: 1 } }))).toBe(false);
    expect(isDefaultEventActions(createEventActions({ skipSummarization: false }))).toBe(false);
    expect(isDefaultEventActions(createEventActions({ transferToAgent: 'b' }))).toBe(false);
  });
});

describe('events/event_actions.ts の mergeEventActions', () => {
  test('stateDelta は中のオブジェクトまで重ね、artifactDelta は項目ごとに重ね、ほかは後のものが勝つ', () => {
    const merged = mergeEventActions([
      { stateDelta: { user: { name: 'a', age: 1 } }, artifactDelta: { 'x.txt': 0 }, escalate: false },
      { stateDelta: { user: { age: 2 }, b: true }, artifactDelta: { 'y.txt': 1 }, escalate: true, skipSummarization: true },
    ]);
    expect(merged).toEqual({
      stateDelta: { user: { name: 'a', age: 2 }, b: true },
      artifactDelta: { 'x.txt': 0, 'y.txt': 1 },
      escalate: true,
      skipSummarization: true,
    });
  });

  test('渡したものは書き換えない。target を渡すと、それを最初に重ねる', () => {
    const target = createEventActions({ stateDelta: { a: { x: 1 } } });
    const source = { stateDelta: { a: { y: 2 } } };
    const merged = mergeEventActions([source], target);
    expect(merged.stateDelta).toEqual({ a: { x: 1, y: 2 } });
    expect(target.stateDelta).toEqual({ a: { x: 1 } });
    expect(source.stateDelta).toEqual({ a: { y: 2 } });
  });

  test('__proto__ のような危ない名前は重ねない', () => {
    const incoming = JSON.parse('{"__proto__": {"polluted": true}, "ok": 1}') as Record<string, unknown>;
    const merged = mergeEventActions([{ stateDelta: incoming }]);
    expect(merged.stateDelta).toEqual({ ok: 1 });
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });
});

describe('events/event.ts の createEvent', () => {
  test('何も渡さなくても、id・invocationId・actions・longRunningToolIds・timestamp がそろう', () => {
    const before = Date.now();
    const event = createEvent();
    expect(event.id).toMatch(/^[A-Za-z0-9]{8}$/);
    expect(event.invocationId).toBe('');
    expect(event.author).toBeUndefined();
    expect(event.actions).toEqual({ stateDelta: {}, artifactDelta: {} });
    expect(event.longRunningToolIds).toEqual([]);
    expect(event.branch).toBeUndefined();
    expect(event.timestamp).toBeGreaterThanOrEqual(before);
    expect(event.timestamp).toBeLessThanOrEqual(Date.now());
  });

  test('渡した id・invocationId・author・timestamp はそのまま。actions は createEventActions で入れ物をそろえる', () => {
    const event = createEvent({
      id: 'ev1',
      invocationId: 'e-1',
      author: 'agent',
      timestamp: 123,
      content: { role: 'model', parts: [{ text: 'やあ' }] },
      actions: { escalate: true },
    });
    expect(event).toEqual({
      id: 'ev1',
      invocationId: 'e-1',
      author: 'agent',
      timestamp: 123,
      content: { role: 'model', parts: [{ text: 'やあ' }] },
      actions: { stateDelta: {}, artifactDelta: {}, escalate: true },
      longRunningToolIds: [],
    });
  });

  test('createNewEventId は、英数字 8 文字。呼ぶたびに違う', () => {
    const ids = new Set(Array.from({ length: 50 }, () => createNewEventId()));
    expect(ids.size).toBe(50);
    for (const id of ids) {
      expect(id).toMatch(/^[A-Za-z0-9]{8}$/);
    }
  });

  test('出来事を広げて重ねると、id はもとの出来事のまま、actions は新しい入れ物になる', () => {
    const base = createEvent({ invocationId: 'e-1', author: 'a' });
    const merged = createEvent({ ...base, ...textOf('こんにちは') });
    expect(merged.id).toBe(base.id);
    expect(merged.invocationId).toBe('e-1');
    expect(merged.content?.parts).toEqual([{ text: 'こんにちは' }]);
    expect(merged.actions).toEqual(base.actions);
    expect(merged.actions).not.toBe(base.actions);
  });

  test('newInvocationContextId は e- で始まる', () => {
    expect(newInvocationContextId()).toMatch(/^e-[0-9a-f-]{36}$/);
  });
});

describe('events/event.ts の isFinalResponse（第 8 回: actions も見る）', () => {
  test('actions.skipSummarization なら、関数の結果があっても最後の答え', () => {
    const response = createEvent({
      content: { role: 'user', parts: [{ functionResponse: { name: 'f', response: {} } }] },
    });
    expect(isFinalResponse(response)).toBe(false);
    response.actions.skipSummarization = true;
    expect(isFinalResponse(response)).toBe(true);
  });

  test('longRunningToolIds があれば、関数呼び出しがあっても最後の答え', () => {
    const call = createEvent({ content: { role: 'model', parts: [{ functionCall: { name: 'f', id: 'c1' } }] } });
    expect(isFinalResponse(call)).toBe(false);
    expect(isFinalResponse(createEvent({ ...call, longRunningToolIds: ['c1'] }))).toBe(true);
  });
});

describe('agents/functions.ts（第 8 回: 結果を createEvent で作り、道具が書いた actions を載せる）', () => {
  test('道具は toolContext.actions に書ける。書いたものが、結果の出来事の actions になる', async () => {
    const seen: (string | undefined)[] = [];
    const tool = new FunctionTool({
      name: 'remember',
      description: 'r',
      execute: (_args, toolContext) => {
        seen.push(toolContext?.functionCallId);
        toolContext!.actions.stateDelta['city'] = '東京';
        return { ok: true };
      },
    });
    const functionCallEvent = createEvent({
      invocationId: 'e-1',
      author: 'a',
      content: { role: 'model', parts: [{ functionCall: { name: 'remember', id: 'c1' } }] },
    });
    const event = await handleFunctionCallsAsync({ functionCallEvent, toolsDict: toolsDictOf(tool), author: 'a', invocationId: 'e-1' });
    expect(seen).toEqual(['c1']);
    expect(event?.invocationId).toBe('e-1');
    expect(event?.author).toBe('a');
    expect(event?.id).toMatch(/^[A-Za-z0-9]{8}$/);
    expect(event?.id).not.toBe(functionCallEvent.id);
    expect(event?.actions).toEqual({ stateDelta: { city: '東京' }, artifactDelta: {} });
    expect(getFunctionResponses(event!)).toEqual([{ id: 'c1', name: 'remember', response: { ok: true } }]);
  });

  test('道具を 2 つ同時に動かしたら、結果の出来事を 1 つにまとめ、actions も mergeEventActions で 1 つにする', async () => {
    const a = new FunctionTool({
      name: 'a',
      description: 'a',
      execute: (_args, toolContext) => {
        toolContext!.actions.stateDelta['a'] = 1;
        return 'A';
      },
    });
    const b = new FunctionTool({
      name: 'b',
      description: 'b',
      execute: (_args, toolContext) => {
        toolContext!.actions.stateDelta['b'] = 2;
        toolContext!.actions.skipSummarization = true;
        return 'B';
      },
    });
    const event = await handleFunctionCallsAsync({
      functionCallEvent: createEvent({
        content: { role: 'model', parts: [{ functionCall: { name: 'a', id: 'c1' } }, { functionCall: { name: 'b', id: 'c2' } }] },
      }),
      toolsDict: toolsDictOf(a, b),
      author: 'agent',
      invocationId: 'e-2',
    });
    expect(event?.content).toEqual({
      role: 'user',
      parts: [
        { functionResponse: { id: 'c1', name: 'a', response: { result: 'A' } } },
        { functionResponse: { id: 'c2', name: 'b', response: { result: 'B' } } },
      ],
    });
    expect(event?.actions).toEqual({ stateDelta: { a: 1, b: 2 }, artifactDelta: {}, skipSummarization: true });
    expect(event?.invocationId).toBe('e-2');
    expect(event?.author).toBe('agent');
  });

  test('mergeParallelFunctionResponseEvents: 1 つならそのまま返し、0 個なら投げる。時刻は最初の出来事のもの', () => {
    const one = createEvent({ author: 'a' });
    expect(mergeParallelFunctionResponseEvents([one])).toBe(one);
    expect(() => mergeParallelFunctionResponseEvents([])).toThrow('No function response events provided.');
    const first = createEvent({ author: 'a', invocationId: 'e-1', timestamp: 10, content: { role: 'user', parts: [{ text: '1' }] } });
    const second = createEvent({ author: 'a', invocationId: 'e-1', timestamp: 20, content: { role: 'user', parts: [{ text: '2' }] } });
    const merged = mergeParallelFunctionResponseEvents([first, second]);
    expect(merged.timestamp).toBe(10);
    expect(merged.content?.parts).toEqual([{ text: '1' }, { text: '2' }]);
    expect(merged.id).not.toBe(first.id);
  });

  test('見つからない道具の結果も、出来事（actions は空の入れ物）', async () => {
    const event = await handleFunctionCallsAsync({
      functionCallEvent: createEvent({ content: { role: 'model', parts: [{ functionCall: { name: 'nope', id: 'c1' } }] } }),
      toolsDict: {},
      author: 'a',
    });
    expect(event?.actions).toEqual({ stateDelta: {}, artifactDelta: {} });
    expect(event?.invocationId).toBe('');
    expect(getFunctionResponses(event!)[0]?.response).toEqual({ error: 'Function nope is not found in the toolsDict.' });
  });

  test('Context: eventActions を渡さなければ、新しい入れ物を作る。actions は同じものを返す', () => {
    const ctx = new Context({ functionCallId: 'c1' });
    expect(ctx.actions).toBe(ctx.eventActions);
    expect(ctx.actions).toEqual({ stateDelta: {}, artifactDelta: {} });
    expect(ctx.functionCallId).toBe('c1');
    const shared = createEventActions();
    expect(new Context({ eventActions: shared }).actions).toBe(shared);
  });
});

describe('LlmAgent が流す出来事（第 8 回）', () => {
  function weather(skip = false) {
    const calls: string[] = [];
    const tool = new FunctionTool({
      name: 'get_weather',
      description: '天気',
      parameters: z.object({ city: z.string() }),
      execute: ({ city }, toolContext) => {
        calls.push(city);
        if (skip) {
          toolContext!.actions.skipSummarization = true;
        }
        return { city, weather: '雨' };
      },
    });
    return { tool, calls };
  }

  test('1 回の実行の出来事は、同じ invocationId（e- で始まる）を持ち、id はそれぞれ違う。author はエージェントの名前', async () => {
    const { tool } = weather();
    const model = new ScriptedLlm({ responses: [callOf('get_weather', { city: '東京' }), textOf('雨です')] });
    const agent = new LlmAgent({ name: 'weather_agent', model, tools: [tool] });
    const events = await collect(agent.runAsync({ newMessage: user('東京は？') }));
    expect(events).toHaveLength(3);
    const invocationIds = new Set(events.map((e) => e.invocationId));
    expect(invocationIds.size).toBe(1);
    expect([...invocationIds][0]).toMatch(/^e-/);
    expect(new Set(events.map((e) => e.id)).size).toBe(3);
    expect(events.map((e) => e.author)).toEqual(['weather_agent', 'weather_agent', 'weather_agent']);
    for (const event of events) {
      expect(event.actions).toEqual({ stateDelta: {}, artifactDelta: {} });
      expect(event.longRunningToolIds).toEqual([]);
    }
    // 時刻は、流れた順に並ぶ（同じミリ秒のこともある）
    const times = events.map((e) => e.timestamp);
    expect([...times].sort((x, y) => x - y)).toEqual(times);
  });

  test('実行するたびに、invocationId は変わる', async () => {
    const run = async () => {
      const agent = new LlmAgent({ name: 'a', model: new ScriptedLlm({ responses: [textOf('x')] }) });
      return (await collect(agent.runAsync({ newMessage: user('?') })))[0]?.invocationId;
    };
    expect(await run()).not.toBe(await run());
  });

  test('道具が skipSummarization を書くと、結果の出来事が最後の答えになり、モデルをもう呼ばずに止まる', async () => {
    const { tool, calls } = weather(true);
    const model = new ScriptedLlm({ responses: [callOf('get_weather', { city: '東京' }), textOf('呼ばれないはず')] });
    const agent = new LlmAgent({ name: 'a', model, tools: [tool] });
    const events = await collect(agent.runAsync({ newMessage: user('?') }));
    expect(events).toHaveLength(2);
    expect(events[1]?.actions.skipSummarization).toBe(true);
    expect(isFinalResponse(events[1]!)).toBe(true);
    expect(calls).toEqual(['東京']);
    expect(model.requests).toHaveLength(1);
  });

  test('受け取る側が 1 つ目の出来事で break すると、その先は動かない（道具も、2 回目のモデルも）', async () => {
    const { tool, calls } = weather();
    const model = new ScriptedLlm({ responses: [callOf('get_weather', { city: '東京' }), textOf('雨')] });
    const agent = new LlmAgent({ name: 'a', model, tools: [tool] });
    const seen: Event[] = [];
    for await (const event of agent.runAsync({ newMessage: user('?') })) {
      seen.push(event);
      break;
    }
    expect(getFunctionCalls(seen[0]!)).toHaveLength(1);
    expect(calls).toEqual([]);
    expect(model.requests).toHaveLength(1);
  });

  test('runAsync を呼んだだけでは、モデルは呼ばれない（1 つ目を引いたときに動き出す）', async () => {
    const model = new ScriptedLlm({ responses: [textOf('x')] });
    const generator = new LlmAgent({ name: 'a', model }).runAsync({ newMessage: user('?') });
    expect(model.requests).toHaveLength(0);
    const first = await generator.next();
    expect(first.done).toBe(false);
    expect(model.requests).toHaveLength(1);
    expect((await generator.next()).done).toBe(true);
  });

  test('モデルの失敗の出来事も createEvent で作る（同じ invocationId・空の actions）', async () => {
    class FailingLlm extends BaseLlm {
      override async *generateContentAsync(): AsyncGenerator<LlmResponse, void> {
        throw new Error('こわれた');
      }
    }
    const agent = new LlmAgent({ name: 'a', model: new FailingLlm({ model: 'x' }) });
    const [event] = await collect(agent.runAsync({ newMessage: user('?') }));
    expect(event?.errorCode).toBe('UNKNOWN_ERROR');
    expect(event?.errorMessage).toBe('こわれた');
    expect(event?.invocationId).toMatch(/^e-/);
    expect(event?.id).toMatch(/^[A-Za-z0-9]{8}$/);
    expect(event?.actions).toEqual({ stateDelta: {}, artifactDelta: {} });
  });
});
