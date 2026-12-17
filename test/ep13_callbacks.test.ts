import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { CallbackContext, FunctionTool, InMemoryRunner, LlmAgent, ScriptedLlm, createEvent, handleFunctionCallsAsync } from '../src/index.ts';
import type { BaseTool, Content, Context, Event, LlmAgentConfig, LlmResponse } from '../src/index.ts';

// 第 13 回「コールバック（モデルとツールの前後）」。
// モデルの前後 … 本物は adk-js/core/src/agents/llm_agent.ts の callLlmAsync（3119〜3235 行）が、
//   handleBeforeModelCallback（3237〜3279 行）と handleAfterModelCallback（3331〜3411 行）を呼ぶ。
// 道具の前後 … 本物は agents/functions.ts の executeSingleFunctionCall（572〜764 行。前は 623〜632 行、後は 702〜712 行）。
// 配列に直す所 … llm_agent.ts の normalizeCallbackArray（1426〜1434 行）と canonical〜Callbacks（1442〜1473 行）。
// モデルは、台本どおりに答える偽物（ScriptedLlm）。claude は呼ばない。

const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const say = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
const call = (args: Record<string, unknown> = {}, ...names: string[]): LlmResponse => ({
  content: { role: 'model', parts: names.map((name, i) => ({ functionCall: { id: `c${i + 1}`, name, args } })) },
});
const textOf = (event: Event | undefined) => event?.content?.parts?.map((part) => part.text ?? '').join('');
const responseOf = (event: Event | undefined) => event?.content?.parts?.[0]?.functionResponse?.response;

/** 動かした回数を数える道具。受け取った引数をそのまま返す */
const echoTool = (name = 'echo', execute?: (args: Record<string, unknown>) => unknown) => {
  const calls: Record<string, unknown>[] = [];
  const tool = new FunctionTool({
    name,
    description: name,
    execute: (args) => {
      calls.push(args);
      return execute ? execute(args) : { got: args };
    },
  });
  return { tool, calls };
};

/** 質問を 1 つ渡し、出来事を全部集める。セッションも返す */
async function run(responses: LlmResponse[], config: Partial<LlmAgentConfig> = {}, runConfig?: { maxLlmCalls: number }) {
  const model = new ScriptedLlm({ responses });
  const runner = new InMemoryRunner({ agent: new LlmAgent({ name: 'a', model, ...config }), appName: 'app' });
  await runner.sessionService.createSession({ appName: 'app', userId: 'u1', sessionId: 's1' });
  const events: Event[] = [];
  for await (const event of runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user('?'), runConfig })) {
    events.push(event);
  }
  const session = await runner.sessionService.getSession({ appName: 'app', userId: 'u1', sessionId: 's1' });
  return { model, events, session: session! };
}

describe('呼ばれる順', () => {
  test('モデルの前 → モデル → モデルの後 → 道具の前 → 道具 → 道具の後 → モデルの前 → モデル → モデルの後', async () => {
    const log: string[] = [];
    const { tool } = echoTool('echo', () => {
      log.push('道具');
      return 'ok';
    });
    const { model, events } = await run([call({}, 'echo'), say('終わり')], {
      tools: [tool],
      beforeModelCallback: () => void log.push('モデルの前'),
      afterModelCallback: () => void log.push('モデルの後'),
      beforeToolCallback: () => void log.push('道具の前'),
      afterToolCallback: () => void log.push('道具の後'),
    });
    expect(log).toEqual(['モデルの前', 'モデルの後', '道具の前', '道具', '道具の後', 'モデルの前', 'モデルの後']);
    expect(model.requests).toHaveLength(2);
    expect(textOf(events.at(-1))).toBe('終わり');
  });

  test('コールバックを渡さなければ、今までと同じに動く', async () => {
    const { events } = await run([say('はい')]);
    expect(events).toHaveLength(1);
    expect(textOf(events[0])).toBe('はい');
  });
});

describe('beforeModelCallback', () => {
  test('返事を返すと、モデルを呼ばず、それが返事の出来事になる。モデルの後は呼ばれない', async () => {
    let after = 0;
    const { model, events, session } = await run([], {
      beforeModelCallback: () => say('代わりの答え'),
      afterModelCallback: () => void after++,
    });
    expect(model.requests).toHaveLength(0);
    expect(after).toBe(0);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ author: 'a', content: { role: 'model', parts: [{ text: '代わりの答え' }] } });
    expect(session.events.map(textOf)).toEqual(['?', '代わりの答え']);
  });

  test('返事を返すと、モデルを呼んだ回数に数えない', async () => {
    let n = 0;
    const { tool } = echoTool();
    // 1 回目と 2 回目はコールバックが道具を頼み、3 回目だけモデルを呼ぶ。上限は 1 回
    const { model, events } = await run(
      [say('モデルの答え')],
      { tools: [tool], beforeModelCallback: () => (++n <= 2 ? call({}, 'echo') : undefined) },
      { maxLlmCalls: 1 },
    );
    expect(model.requests).toHaveLength(1);
    expect(textOf(events.at(-1))).toBe('モデルの答え');
    expect(events.some((event) => event.errorCode)).toBe(false);
  });

  test('何も返さずに request を書き換えると、書き換えた依頼がモデルに届く', async () => {
    const { model } = await run([say('はい')], {
      beforeModelCallback: ({ request }) => {
        request.contents.push(user('足した文'));
      },
    });
    expect(model.requests[0]!.contents.map((content) => content.parts?.[0]?.text)).toEqual(['?', '足した文']);
  });

  test('await する（Promise を返してもよい）', async () => {
    const { model, events } = await run([], { beforeModelCallback: async () => say('あとから') });
    expect(model.requests).toHaveLength(0);
    expect(textOf(events[0])).toBe('あとから');
  });

  test('context は CallbackContext。state に書くと、モデルの返事の出来事の stateDelta に載る', async () => {
    let context: Context | undefined;
    const { events, session } = await run([say('はい')], {
      beforeModelCallback: (params) => {
        context = params.context;
        params.context.state.set('seen', 1);
      },
    });
    expect(context).toBeInstanceOf(CallbackContext);
    expect(context!.functionCallId).toBeUndefined();
    expect(context!.agentName).toBe('a');
    expect(events[0]!.actions.stateDelta).toEqual({ seen: 1 });
    expect(session.state).toEqual({ seen: 1 });
  });

  test('止める合図が来ていたら、返した返事も流さない', async () => {
    const controller = new AbortController();
    const model = new ScriptedLlm({ responses: [say('来ない')] });
    const agent = new LlmAgent({
      name: 'a',
      model,
      beforeModelCallback: () => {
        controller.abort();
        return say('これも来ない');
      },
    });
    const events: Event[] = [];
    for await (const event of agent.runAsync({ newMessage: user('?'), abortSignal: controller.signal })) events.push(event);
    expect(events).toEqual([]);
    expect(model.requests).toHaveLength(0);
  });
});

describe('afterModelCallback', () => {
  test('何も返さなければ、モデルの返事がそのまま届く', async () => {
    const seen: LlmResponse[] = [];
    const { events } = await run([say('もとの答え')], { afterModelCallback: ({ response }) => void seen.push(response) });
    expect(seen).toEqual([say('もとの答え')]);
    expect(textOf(events[0])).toBe('もとの答え');
  });

  test('返事を返すと、差し替わる。セッションに残るのも差し替えた方', async () => {
    const { model, events, session } = await run([say('電話は 090 です')], { afterModelCallback: () => say('電話は *** です') });
    expect(model.requests).toHaveLength(1);
    expect(textOf(events[0])).toBe('電話は *** です');
    expect(session.events.map(textOf)).toEqual(['?', '電話は *** です']);
  });

  test('差し替えた返事に usageMetadata が無ければ、もとの返事のものを引き継ぐ。あれば、そのまま', async () => {
    const original: LlmResponse = { ...say('もと'), usageMetadata: { totalTokenCount: 12 } };
    const inherited = await run([original], { afterModelCallback: () => say('差し替え') });
    expect(inherited.events[0]!.usageMetadata).toEqual({ totalTokenCount: 12 });
    const kept = await run([original], { afterModelCallback: () => ({ ...say('差し替え'), usageMetadata: { totalTokenCount: 3 } }) });
    expect(kept.events[0]!.usageMetadata).toEqual({ totalTokenCount: 3 });
  });

  test('関数呼び出しを文章に差し替えると、道具は動かない', async () => {
    const { tool, calls } = echoTool();
    const { events } = await run([call({}, 'echo')], { tools: [tool], afterModelCallback: () => say('道具は使わない') });
    expect(calls).toHaveLength(0);
    expect(events.map(textOf)).toEqual(['道具は使わない']);
  });
});

describe('beforeToolCallback', () => {
  test('結果を返すと、道具を動かさず、それが関数の結果になる。道具の後は呼ばれる', async () => {
    const { tool, calls } = echoTool();
    const seen: unknown[] = [];
    const { events } = await run([call({ x: 1 }, 'echo'), say('終わり')], {
      tools: [tool],
      beforeToolCallback: () => ({ cached: true }),
      afterToolCallback: ({ response }) => void seen.push(response),
    });
    expect(calls).toHaveLength(0);
    expect(responseOf(events[1])).toEqual({ cached: true });
    expect(seen).toEqual([{ cached: true }]);
  });

  test('空のオブジェクトでも、返したことになる。null は、返していないのと同じ', async () => {
    const empty = echoTool();
    const first = await run([call({}, 'echo'), say('終わり')], { tools: [empty.tool], beforeToolCallback: () => ({}) });
    expect(empty.calls).toHaveLength(0);
    expect(responseOf(first.events[1])).toEqual({});
    const nothing = echoTool();
    await run([call({}, 'echo'), say('終わり')], { tools: [nothing.tool], beforeToolCallback: () => null as unknown as undefined });
    expect(nothing.calls).toHaveLength(1);
  });

  test('何も返さずに args を書き換えると、書き換えた引数が道具に届く。モデルの出来事の引数は変わらない', async () => {
    const { tool, calls } = echoTool();
    const { events } = await run([call({ limit: 999 }, 'echo'), say('終わり')], {
      tools: [tool],
      beforeToolCallback: ({ args }) => {
        args['limit'] = 10;
      },
    });
    expect(calls).toEqual([{ limit: 10 }]);
    expect(events[0]!.content?.parts?.[0]?.functionCall?.args).toEqual({ limit: 999 });
  });

  test('tool・args と、その呼び出しの context を受け取る', async () => {
    const { tool } = echoTool();
    const seen: unknown[] = [];
    await run([call({ x: 1 }, 'echo'), say('終わり')], {
      tools: [tool],
      beforeToolCallback: (params) => void seen.push([params.tool === tool, { ...params.args }, params.context.functionCallId]),
    });
    expect(seen).toEqual([[true, { x: 1 }, 'c1']]);
  });
});

describe('afterToolCallback', () => {
  test('結果を返すと差し替わり、次の依頼にも差し替えた方が入る', async () => {
    const { tool, calls } = echoTool('echo', () => ({ name: '佐藤', phone: '090' }));
    const { model, events } = await run([call({}, 'echo'), say('終わり')], {
      tools: [tool],
      afterToolCallback: ({ response }) => ({ ...response, phone: '（隠した）' }),
    });
    expect(calls).toHaveLength(1);
    expect(responseOf(events[1])).toEqual({ name: '佐藤', phone: '（隠した）' });
    expect(JSON.stringify(model.requests[1])).not.toContain('090');
  });

  test('道具が投げたときも、{ error } を受け取って呼ばれる', async () => {
    const { tool } = echoTool('echo', () => {
      throw new Error('つながらない');
    });
    const seen: unknown[] = [];
    await run([call({}, 'echo'), say('終わり')], { tools: [tool], afterToolCallback: ({ response }) => void seen.push(response) });
    expect(seen).toEqual([{ error: "Error in tool 'echo': つながらない" }]);
  });

  test('前と後で、同じ context を受け取る。actions は、結果の出来事に載る', async () => {
    const { tool } = echoTool();
    const contexts: Context[] = [];
    const { events } = await run([call({}, 'echo'), say('終わり')], {
      tools: [tool],
      beforeToolCallback: ({ context }) => void contexts.push(context),
      afterToolCallback: ({ context }) => {
        contexts.push(context);
        context.state.set('used', true);
      },
    });
    expect(contexts[0]).toBe(contexts[1]);
    expect(events[1]!.actions.stateDelta).toEqual({ used: true });
  });

  test('道具が見つからないときは、前も後も呼ばれない', async () => {
    let called = 0;
    const { events } = await run([call({}, 'nothing'), say('終わり')], {
      beforeToolCallback: () => void called++,
      afterToolCallback: () => void called++,
    });
    expect(called).toBe(0);
    expect(responseOf(events[1])).toEqual({ error: 'Function nothing is not found in the toolsDict.' });
  });
});

describe('配列で渡す', () => {
  const list = <T>(log: string[], names: string[], stopAt: string, value: T) =>
    names.map((name) => () => {
      log.push(name);
      return name === stopAt ? value : undefined;
    });

  test('前から順に呼び、はじめに返したもので止まる（4 つとも）', async () => {
    const names = ['1', '2', '3'];
    const log = { bm: [] as string[], am: [] as string[], bt: [] as string[], at: [] as string[] };
    await run([], { beforeModelCallback: list(log.bm, names, '2', say('止め')) });
    await run([say('もと')], { afterModelCallback: list(log.am, names, '2', say('止め')) });
    await run([call({}, 'echo'), say('終わり')], { tools: [echoTool().tool], beforeToolCallback: list(log.bt, names, '2', { ok: 1 }) });
    await run([call({}, 'echo'), say('終わり')], { tools: [echoTool().tool], afterToolCallback: list(log.at, names, '2', { ok: 1 }) });
    expect(log).toEqual({ bm: ['1', '2'], am: ['1', '2'], bt: ['1', '2'], at: ['1', '2'] });
  });

  test('canonical〜Callbacks: 無ければ空の配列、1 つなら 1 つの配列、配列ならそのまま', () => {
    const model = new ScriptedLlm({ responses: [] });
    const one = () => undefined;
    const many = [one, one];
    expect(new LlmAgent({ name: 'a', model }).canonicalBeforeModelCallbacks).toEqual([]);
    expect(new LlmAgent({ name: 'a', model, afterModelCallback: one }).canonicalAfterModelCallbacks).toEqual([one]);
    expect(new LlmAgent({ name: 'a', model, beforeToolCallback: one }).canonicalBeforeToolCallbacks).toEqual([one]);
    expect(new LlmAgent({ name: 'a', model, afterToolCallback: many }).canonicalAfterToolCallbacks).toBe(many);
  });
});

describe('コールバックが投げたとき', () => {
  test('モデルの前で投げると、errorCode の出来事になって終わる', async () => {
    const { model, events } = await run([say('来ない')], {
      beforeModelCallback: () => {
        throw new Error('確かめに失敗');
      },
    });
    expect(model.requests).toHaveLength(0);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ errorCode: 'UNKNOWN_ERROR', errorMessage: '確かめに失敗' });
  });

  test('道具の前で投げても、関数の結果にはならず、errorCode の出来事になる。道具の失敗とは違う', async () => {
    const { tool, calls } = echoTool();
    const { model, events } = await run([call({}, 'echo'), say('来ない')], {
      tools: [tool],
      beforeToolCallback: () => {
        throw new Error('確かめに失敗');
      },
    });
    expect(calls).toHaveLength(0);
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({ errorCode: 'UNKNOWN_ERROR', errorMessage: '確かめに失敗' });
    expect(model.requests).toHaveLength(1);
  });

  test('1 つの呼び出しで投げても、同時に始めたほかの道具が終わるのを待ってから投げる', async () => {
    let finished = false;
    const slow = new FunctionTool({
      name: 'slow',
      description: 'slow',
      parameters: z.object({}),
      execute: async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        finished = true;
      },
    });
    const { tool: bad } = echoTool('bad');
    const toolsDict: Record<string, BaseTool> = { bad, slow };
    const functionCallEvent = createEvent({ author: 'a', ...call({}, 'bad', 'slow') });
    const promise = handleFunctionCallsAsync({
      functionCallEvent,
      toolsDict,
      beforeToolCallbacks: [
        ({ tool }) => {
          if (tool.name === 'bad') throw new Error('確かめに失敗');
          return undefined;
        },
      ],
    });
    await expect(promise).rejects.toThrow('確かめに失敗');
    expect(finished).toBe(true);
  });
});
