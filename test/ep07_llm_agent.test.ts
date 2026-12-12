import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import {
  BaseLlm,
  FunctionTool,
  LlmAgent,
  LlmCallsLimitExceededError,
  ScriptedLlm,
  ClaudeCliLlm,
  convertFunctionPartsToText,
  createEvent,
  getFunctionCalls,
  getFunctionResponses,
  handleFunctionCallsAsync,
  isFinalResponse,
} from '../src/index.ts';
import type { BaseTool, Content, Event, LlmRequest, LlmResponse } from '../src/index.ts';

// 第 7 回「エージェントループ」。
// 呼ぶ側（このテスト）が LlmAgent.runAsync に質問を 1 つ渡すと、呼ばれる側（LlmAgent）が
//   モデルを呼ぶ → 関数呼び出しがあれば道具を動かす → 結果を足して、もう一度モデルを呼ぶ
// を、モデルが関数を呼ばずに答える（isFinalResponse）まで while (true) で繰り返し、出来事（Event）を yield で返すことを確かめる。
// モデルは、台本どおりに答える偽物（ScriptedLlm）。claude は呼ばない。

const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const callOf = (name: string, args: Record<string, unknown>): LlmResponse => ({
  content: { role: 'model', parts: [{ functionCall: { name, args } }] },
});
const textOf = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });

/**
 * 出来事のうち、第 7 回で確かめていた項目だけを残す（第 8 回で足した id・invocationId・actions・longRunningToolIds・
 * branch・timestamp を外す）。その残りは、これまでどおり toEqual でまるごと確かめる。新しい項目は test/ep08_event.test.ts で確かめる。
 */
const ep07Fields = ({ id, invocationId, actions, longRunningToolIds, branch, timestamp, ...rest }: Event) => rest;

async function collect(generator: AsyncGenerator<Event, void, void>): Promise<Event[]> {
  const out: Event[] = [];
  for await (const event of generator) {
    out.push(event);
  }
  return out;
}

/** 呼ばれた引数を残す、天気の道具 */
function weatherTool() {
  const calls: Record<string, unknown>[] = [];
  const tool = new FunctionTool({
    name: 'get_weather',
    description: '都市の今の天気を返す。',
    parameters: z.object({ city: z.string() }),
    execute: ({ city }) => {
      calls.push({ city });
      return { city, weather: '雨' };
    },
  });
  return { tool, calls };
}

describe('events/event.ts の getFunctionCalls・getFunctionResponses・isFinalResponse', () => {
  test('関数呼び出しと関数の結果を、parts から順に取り出す', () => {
    const event: Event = createEvent({
      author: 'a',
      content: {
        role: 'model',
        parts: [{ text: 'x' }, { functionCall: { name: 'f' } }, { functionCall: { name: 'g' } }],
      },
    });
    expect(getFunctionCalls(event).map((c) => c.name)).toEqual(['f', 'g']);
    expect(getFunctionResponses(event)).toEqual([]);
    expect(getFunctionCalls(createEvent({ author: 'a' }))).toEqual([]);
  });

  test('関数呼び出しも関数の結果も無ければ、最後の答え', () => {
    expect(isFinalResponse(createEvent({ author: 'a', content: { role: 'model', parts: [{ text: '晴れ' }] } }))).toBe(true);
    expect(isFinalResponse(createEvent({ author: 'a', errorCode: 'UNKNOWN_ERROR', errorMessage: 'x' }))).toBe(true);
    expect(isFinalResponse(createEvent({ author: 'a', content: { role: 'model', parts: [{ functionCall: { name: 'f' } }] } }))).toBe(false);
    expect(
      isFinalResponse(createEvent({ author: 'a', content: { role: 'user', parts: [{ functionResponse: { name: 'f', response: {} } }] } })),
    ).toBe(false);
  });
});

describe('LlmAgent のループ', () => {
  test('モデルが文章だけで答えたら、モデルを 1 回呼んで、出来事を 1 つ返して終わる', async () => {
    const model = new ScriptedLlm({ responses: [textOf('こんにちは')] });
    const agent = new LlmAgent({ name: 'helper', model, instruction: '短く答える。' });
    const events = await collect(agent.runAsync({ newMessage: user('やあ') }));
    expect(events.map(ep07Fields)).toEqual([{ author: 'helper', content: { role: 'model', parts: [{ text: 'こんにちは' }] } }]);
    expect(model.requests).toHaveLength(1);
    expect(model.requests[0]?.contents).toEqual([user('やあ')]);
    expect(model.requests[0]?.config?.systemInstruction).toBe('短く答える。');
  });

  test('モデル → 関数呼び出し → 道具を動かす → もう一度モデル、と回り、文章の答えで止まる', async () => {
    const { tool, calls } = weatherTool();
    const model = new ScriptedLlm({ responses: [callOf('get_weather', { city: '東京' }), textOf('東京は雨。傘が要る。')] });
    const agent = new LlmAgent({ name: 'weather_agent', model, tools: [tool] });
    const events = await collect(agent.runAsync({ newMessage: user('東京で傘は要る？') }));

    // 出来事は 3 つ: 関数呼び出し（モデル）・関数の結果（道具）・最後の答え（モデル）
    expect(events).toHaveLength(3);
    const [callEvent, responseEvent, finalEvent] = events as [Event, Event, Event];
    expect(getFunctionCalls(callEvent)).toHaveLength(1);
    expect(isFinalResponse(callEvent)).toBe(false);
    expect(responseEvent.author).toBe('weather_agent');
    expect(responseEvent.content?.role).toBe('user');
    expect(getFunctionResponses(responseEvent)).toEqual([
      { id: getFunctionCalls(callEvent)[0]?.id, name: 'get_weather', response: { city: '東京', weather: '雨' } },
    ]);
    expect(isFinalResponse(responseEvent)).toBe(false);
    expect(finalEvent.content?.parts).toEqual([{ text: '東京は雨。傘が要る。' }]);
    expect(isFinalResponse(finalEvent)).toBe(true);

    // 道具は、モデルが作った引数で 1 回だけ動いた。モデルは 2 回呼ばれた
    expect(calls).toEqual([{ city: '東京' }]);
    expect(model.requests).toHaveLength(2);
  });

  test('2 回目の依頼には、質問・関数呼び出し・関数の結果の 3 つの発言が並ぶ（1 回目の依頼は書き換えない）', async () => {
    const { tool } = weatherTool();
    const model = new ScriptedLlm({ responses: [callOf('get_weather', { city: '東京' }), textOf('雨')] });
    const agent = new LlmAgent({ name: 'weather_agent', model, tools: [tool] });
    await collect(agent.runAsync({ newMessage: user('東京の天気は？') }));
    const [first, second] = model.requests as [LlmRequest, LlmRequest];
    expect(first.contents).toEqual([user('東京の天気は？')]);
    expect(second.contents.map((c) => c.role)).toEqual(['user', 'model', 'user']);
    expect(second.contents[1]?.parts?.[0]?.functionCall?.name).toBe('get_weather');
    expect(second.contents[2]?.parts?.[0]?.functionResponse?.response).toEqual({ city: '東京', weather: '雨' });
    // 一歩ごとに依頼を作り直すので、道具の宣言はどちらにも 1 つずつ（同じ名前の道具のエラーにならない）
    expect(first).not.toBe(second);
    expect(first.config?.tools?.[0]?.functionDeclarations?.map((d) => d.name)).toEqual(['get_weather']);
    expect(second.config?.tools?.[0]?.functionDeclarations?.map((d) => d.name)).toEqual(['get_weather']);
    expect(Object.keys(second.toolsDict ?? {})).toEqual(['get_weather']);
  });

  test('id の無い関数呼び出しに adk- で始まる id を付け、関数の結果に同じ id を入れる', async () => {
    const { tool } = weatherTool();
    const model = new ScriptedLlm({ responses: [callOf('get_weather', { city: '東京' }), textOf('雨')] });
    const agent = new LlmAgent({ name: 'a', model, tools: [tool] });
    const [callEvent, responseEvent] = (await collect(agent.runAsync({ newMessage: user('?') }))) as [Event, Event];
    const id = getFunctionCalls(callEvent)[0]?.id;
    expect(id).toMatch(/^adk-[0-9a-f-]{36}$/);
    expect(getFunctionResponses(responseEvent)[0]?.id).toBe(id);
  });

  test('1 回の返事に関数呼び出しが 2 つあれば、2 つとも動かし、結果を 1 つの出来事に呼び出しの順で並べる', async () => {
    const { tool, calls } = weatherTool();
    const model = new ScriptedLlm({
      responses: [
        {
          content: {
            role: 'model',
            parts: [
              { functionCall: { name: 'get_weather', args: { city: '東京' } } },
              { functionCall: { name: 'get_weather', args: { city: '大阪' } } },
            ],
          },
        },
        textOf('どちらも雨'),
      ],
    });
    const agent = new LlmAgent({ name: 'a', model, tools: [tool] });
    const events = await collect(agent.runAsync({ newMessage: user('東京と大阪は？') }));
    expect(events).toHaveLength(3);
    expect(getFunctionResponses(events[1] as Event).map((r) => r.response)).toEqual([
      { city: '東京', weather: '雨' },
      { city: '大阪', weather: '雨' },
    ]);
    expect(calls).toHaveLength(2);
  });

  test('関数を 2 回続けて呼ぶ返事なら、モデルを 3 回呼ぶ', async () => {
    const { tool } = weatherTool();
    const model = new ScriptedLlm({
      responses: [callOf('get_weather', { city: '東京' }), callOf('get_weather', { city: '大阪' }), textOf('両方雨')],
    });
    const agent = new LlmAgent({ name: 'a', model, tools: [tool] });
    const events = await collect(agent.runAsync({ newMessage: user('?') }));
    expect(events).toHaveLength(5);
    expect(model.requests).toHaveLength(3);
    expect(model.requests[2]?.contents).toHaveLength(5);
  });

  test('道具が投げたら、エラーの文を関数の結果にして、ループを続ける', async () => {
    const broken = new FunctionTool({
      name: 'broken',
      description: '必ず失敗する',
      execute: () => {
        throw new Error('こわれた');
      },
    });
    const model = new ScriptedLlm({ responses: [callOf('broken', {}), textOf('失敗した')] });
    const agent = new LlmAgent({ name: 'a', model, tools: [broken] });
    const events = await collect(agent.runAsync({ newMessage: user('?') }));
    expect(getFunctionResponses(events[1] as Event)[0]?.response).toEqual({ error: "Error in tool 'broken': こわれた" });
    expect(events).toHaveLength(3);
  });

  test('知らない道具の名前なら、見つからないというエラーを関数の結果にする', async () => {
    const model = new ScriptedLlm({ responses: [callOf('nope', {}), textOf('無い')] });
    const agent = new LlmAgent({ name: 'a', model });
    const events = await collect(agent.runAsync({ newMessage: user('?') }));
    expect(getFunctionResponses(events[1] as Event)[0]).toMatchObject({
      name: 'nope',
      response: { error: 'Function nope is not found in the toolsDict.' },
    });
  });

  test('モデルが errorCode の返事を返したら、それを出来事にして止まる', async () => {
    const model = new ScriptedLlm({ responses: [{ errorCode: '404', errorMessage: 'no model' }] });
    const agent = new LlmAgent({ name: 'a', model });
    const events = await collect(agent.runAsync({ newMessage: user('?') }));
    expect(events.map(ep07Fields)).toEqual([{ author: 'a', errorCode: '404', errorMessage: 'no model' }]);
  });

  test('モデルが Error を投げたら、runAndHandleError が errorCode の出来事にして止まる', async () => {
    const model = new ScriptedLlm({ responses: [] }); // 台本が空なので、1 回目で投げる
    const agent = new LlmAgent({ name: 'a', model });
    const events = await collect(agent.runAsync({ newMessage: user('?') }));
    expect(events.map(ep07Fields)).toEqual([
      { author: 'a', errorCode: 'UNKNOWN_ERROR', errorMessage: 'ScriptedLlm: 台本が尽きた（1 回目の呼び出し）' },
    ]);
  });

  test('投げられた Error の message が {"error": {code, message}} の JSON なら、その code と message を使う', async () => {
    class JsonErrorLlm extends BaseLlm {
      override async *generateContentAsync(): AsyncGenerator<LlmResponse, void> {
        throw new Error(JSON.stringify({ error: { code: 429, message: 'too many' } }));
      }
    }
    const agent = new LlmAgent({ name: 'a', model: new JsonErrorLlm({ model: 'x' }) });
    const events = await collect(agent.runAsync({ newMessage: user('?') }));
    expect(events.map(ep07Fields)).toEqual([{ author: 'a', errorCode: '429', errorMessage: 'too many' }]);
  });

  test('Error でないものが投げられたら、そのまま投げ直す', async () => {
    class StringThrowLlm extends BaseLlm {
      override async *generateContentAsync(): AsyncGenerator<LlmResponse, void> {
        throw 'boom';
      }
    }
    const agent = new LlmAgent({ name: 'a', model: new StringThrowLlm({ model: 'x' }) });
    await expect(collect(agent.runAsync({ newMessage: user('?') }))).rejects.toBe('boom');
  });

  test('関数を呼び続けるモデルは、maxLlmCalls を超えた所で止まる（超えた 1 回はモデルを呼ばない）', async () => {
    const { tool } = weatherTool();
    let called = 0;
    class LoopingLlm extends BaseLlm {
      override async *generateContentAsync(): AsyncGenerator<LlmResponse, void> {
        called++;
        yield callOf('get_weather', { city: '東京' });
      }
    }
    const agent = new LlmAgent({ name: 'a', model: new LoopingLlm({ model: 'x' }), tools: [tool] });
    const events = await collect(agent.runAsync({ newMessage: user('?'), runConfig: { maxLlmCalls: 3 } }));
    expect(called).toBe(3);
    // 3 回 × （関数呼び出し・関数の結果）＋ 最後のエラーの出来事
    expect(events).toHaveLength(7);
    expect(ep07Fields(events.at(-1)!)).toEqual({
      author: 'a',
      errorCode: 'UNKNOWN_ERROR',
      errorMessage: 'Max number of llm calls limit of 3 exceeded',
    });
  });

  test('maxLlmCalls の既定は 500', () => {
    expect(new LlmCallsLimitExceededError('x').name).toBe('LlmCallsLimitExceededError');
    const agent = new LlmAgent({ name: 'a', model: new ScriptedLlm({ responses: [] }) });
    expect(agent.name).toBe('a');
    expect(LlmAgent.DEFAULT_MAX_LLM_CALLS).toBe(500);
  });

  test('はじめから止まっていれば、モデルを呼ばずに何も返さない', async () => {
    const model = new ScriptedLlm({ responses: [textOf('x')] });
    const agent = new LlmAgent({ name: 'a', model });
    const controller = new AbortController();
    controller.abort();
    const events = await collect(agent.runAsync({ newMessage: user('?'), abortSignal: controller.signal }));
    expect(events).toEqual([]);
    expect(model.requests).toHaveLength(0);
  });

  test('途中で止めたら、次のモデルの呼び出しの前に終わる。abortSignal はモデルにも渡る', async () => {
    const controller = new AbortController();
    const signals: (AbortSignal | undefined)[] = [];
    const { tool } = weatherTool();
    class SpyLlm extends BaseLlm {
      override async *generateContentAsync(_r: LlmRequest, _s?: boolean, abortSignal?: AbortSignal): AsyncGenerator<LlmResponse, void> {
        signals.push(abortSignal);
        yield callOf('get_weather', { city: '東京' });
      }
    }
    const agent = new LlmAgent({ name: 'a', model: new SpyLlm({ model: 'x' }), tools: [tool] });
    const events: Event[] = [];
    for await (const event of agent.runAsync({ newMessage: user('?'), abortSignal: controller.signal })) {
      events.push(event);
      if (getFunctionResponses(event).length > 0) controller.abort();
    }
    expect(events).toHaveLength(2);
    expect(signals).toEqual([controller.signal]);
  });

  test('渡した newMessage は書き換えない', async () => {
    const message = user('?');
    const model = new ScriptedLlm({ responses: [textOf('x')] });
    await collect(new LlmAgent({ name: 'a', model }).runAsync({ newMessage: message }));
    expect(message).toEqual(user('?'));
  });
});

describe('agents/functions.ts の handleFunctionCallsAsync', () => {
  const toolsDictOf = (...tools: BaseTool[]): Record<string, BaseTool> =>
    Object.fromEntries(tools.map((tool) => [tool.name, tool]));

  test('関数呼び出しが無ければ null', async () => {
    const event = await handleFunctionCallsAsync({ functionCallEvent: createEvent({ author: 'a' }), toolsDict: {}, author: 'a' });
    expect(event).toBeNull();
  });

  test('道具の戻り値がオブジェクトでなければ { result }、配列なら { results } に包む', async () => {
    const str = new FunctionTool({ name: 'str', description: 's', execute: () => 'ok' });
    const arr = new FunctionTool({ name: 'arr', description: 'a', execute: () => [1, 2] });
    const event = await handleFunctionCallsAsync({
      functionCallEvent: createEvent({
        author: 'a',
        content: { role: 'model', parts: [{ functionCall: { name: 'str', id: 'c1' } }, { functionCall: { name: 'arr', id: 'c2' } }] },
      }),
      toolsDict: toolsDictOf(str, arr),
      author: 'a',
    });
    expect(ep07Fields(event!)).toEqual({
      author: 'a',
      content: {
        role: 'user',
        parts: [
          { functionResponse: { id: 'c1', name: 'str', response: { result: 'ok' } } },
          { functionResponse: { id: 'c2', name: 'arr', response: { results: [1, 2] } } },
        ],
      },
    });
  });

  test('toString のような、辞書の自分の項目でない名前は、見つからない扱い', async () => {
    const event = await handleFunctionCallsAsync({
      functionCallEvent: createEvent({ author: 'a', content: { role: 'model', parts: [{ functionCall: { name: 'toString' } }] } }),
      toolsDict: {},
      author: 'a',
    });
    expect(getFunctionResponses(event as Event)[0]?.response).toEqual({ error: 'Function toString is not found in the toolsDict.' });
  });

  test('道具には、モデルの引数の写しを渡す', async () => {
    const seen: unknown[] = [];
    const tool = new FunctionTool({
      name: 't',
      description: 't',
      execute: (args) => {
        seen.push(args);
        (args as Record<string, unknown>)['x'] = 2;
        return {};
      },
    });
    const args = { x: 1 };
    await handleFunctionCallsAsync({
      functionCallEvent: createEvent({ author: 'a', content: { role: 'model', parts: [{ functionCall: { name: 't', args } }] } }),
      toolsDict: toolsDictOf(tool),
      author: 'a',
    });
    expect(seen).toEqual([{ x: 2 }]);
    expect(args).toEqual({ x: 1 });
  });
});

describe('ClaudeCliLlm の convertFunctionPartsToText（第 7 回: 関数呼び出しと関数の結果も入力の文章にする）', () => {
  const history: Content[] = [
    user('東京の天気は？'),
    { role: 'model', parts: [{ functionCall: { id: 'adk-1', name: 'get_weather', args: { city: '東京' } } }] },
    { role: 'user', parts: [{ functionResponse: { id: 'adk-1', name: 'get_weather', response: { weather: '雨' } } }] },
  ];

  test('関数呼び出しと関数の結果を、名前と JSON の文章の Part にする。もとの列は書き換えない', () => {
    const before = structuredClone(history);
    const converted = convertFunctionPartsToText(history);
    expect(converted).toEqual([
      user('東京の天気は？'),
      { role: 'model', parts: [{ text: '[関数呼び出し] get_weather {"city":"東京"}' }] },
      { role: 'user', parts: [{ text: '[関数の結果] get_weather {"weather":"雨"}' }] },
    ]);
    expect(history).toEqual(before);
  });

  test('ClaudeCliLlm は、直した文章を claude の入力（-p）にする', async () => {
    const args: string[][] = [];
    const llm = new ClaudeCliLlm({
      runCommand: async (_command, a) => {
        args.push([...a]);
        return JSON.stringify({ is_error: false, structured_output: { text: '雨です' } });
      },
    });
    for await (const _ of llm.generateContentAsync({ contents: history })) {
      // 受け取るだけ
    }
    expect(args[0]?.[1]).toBe(
      [
        'user: 東京の天気は？',
        'model: [関数呼び出し] get_weather {"city":"東京"}',
        'user: [関数の結果] get_weather {"weather":"雨"}',
      ].join('\n'),
    );
  });
});
