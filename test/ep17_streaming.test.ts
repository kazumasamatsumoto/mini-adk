import { describe, expect, test, vi } from 'vitest';
import { z } from 'zod';
import {
  ClaudeCliError,
  ClaudeCliLlm,
  FunctionTool,
  InMemoryRunner,
  InMemorySessionService,
  LlmAgent,
  ScriptedLlm,
  StreamingMode,
  StreamingResponseAggregator,
  buildClaudeStreamArgs,
  createEvent,
  createRunConfig,
  isFinalResponse,
  parseClaudeStreamLine,
  streamCommand,
  toStreamResponse,
} from '../src/index.ts';
import type { Content, Event, LlmResponse, RunCommand, StreamCommand } from '../src/index.ts';

// 第 17 回「ストリーミング（partial な Event・StreamingMode）」。
// 本物は adk-js/core/src/agents/run_config.ts の StreamingMode（23〜37 行）・createRunConfig（292〜333 行）・validateStreamingMode（335〜341 行）、
// agents/llm_agent.ts の callLlmAsync（3204〜3210 行で stream を渡す）・runOneStepAsync（2752〜2757 行。partial でない出来事の後に id を作り直す）・
// postprocess（2859〜2863 行。partial の関数呼び出しは動かさない）・runAsyncImpl（1750〜1753 行）、
// models/google_llm.ts の generateContentAsync（306〜329 行。stream の枝）と、utils/streaming_utils.ts の GeminiStreamingResponseAggregator
// （427〜527 行。既定は NonProgressiveStrategy 225〜307 行）、events/event.ts の isFinalResponse（204 行の !event.partial）、
// sessions/base_session_service.ts の appendEvent（171〜173 行）、runner/runner.ts の processAndAppendEvent（1212〜1220 行）。
// 確かめる中身は、本物のテスト（core/test/agents/run_config_test.ts・utils/streaming_utils_test.ts・agents/llm_agent_test.ts の
// 「LlmAgent partial function call events」）の同じ名前の場合に合わせた。
// モデルは、台本どおりに答える偽物（ScriptedLlm）。claude は呼ばない（streamCommand は node を起動して確かめる）。

const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const say = (text: string, partial?: boolean): LlmResponse => ({
  content: { role: 'model', parts: [{ text }] },
  ...(partial === undefined ? {} : { partial }),
});
const callTurn = (callId: string, partial: boolean, id?: string): LlmResponse => ({
  content: { role: 'model', parts: [{ functionCall: { id, name: 'track', args: { callId } } }] },
  partial,
});
const KEY = { appName: 'app', userId: 'u1', sessionId: 's1' };

async function collect<T>(generator: AsyncGenerator<T, void, undefined>): Promise<T[]> {
  const items: T[] = [];
  for await (const item of generator) {
    items.push(item);
  }
  return items;
}

/** 根のエージェントを InMemoryRunner で 1 回回し、流れた出来事と、しまわれたセッションを返す */
async function run(agent: LlmAgent, streamingMode?: StreamingMode, question = '秋の季語は？') {
  const runner = new InMemoryRunner({ agent, appName: 'app' });
  await runner.sessionService.createSession(KEY);
  const events = await collect(
    runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user(question), runConfig: streamingMode ? { streamingMode } : undefined }),
  );
  const session = (await runner.sessionService.getSession(KEY))!;
  return { events, session };
}

describe('agents/run_config.ts の StreamingMode と createRunConfig', () => {
  test('StreamingMode の値は none・sse・bidi（本物と同じ文字）', () => {
    expect(StreamingMode.NONE).toBe('none');
    expect(StreamingMode.SSE).toBe('sse');
    expect(StreamingMode.BIDI).toBe('bidi');
  });

  test('streamingMode を渡さなければ NONE', () => {
    expect(createRunConfig().streamingMode).toBe(StreamingMode.NONE);
    expect(createRunConfig({ maxLlmCalls: 3 }).streamingMode).toBe(StreamingMode.NONE);
  });

  test('SSE を渡せば SSE のまま', () => {
    expect(createRunConfig({ streamingMode: StreamingMode.SSE }).streamingMode).toBe(StreamingMode.SSE);
  });

  test('BIDI は投げる（本物と同じ文）', () => {
    expect(() => createRunConfig({ streamingMode: StreamingMode.BIDI })).toThrow(
      'StreamingMode.BIDI is not supported; use StreamingMode.SSE.',
    );
  });
});

describe('models/scripted_llm.ts の ScriptedLlm（台本の 1 つを、細切れの列にできる）', () => {
  test('配列の台本は、前から 1 つずつ yield する。受け取った stream も残す', async () => {
    const model = new ScriptedLlm({ responses: [[say('秋', true), say('の', true), say('秋の', false)], say('次')] });
    const first = await collect(model.generateContentAsync({ contents: [] }, true));
    const second = await collect(model.generateContentAsync({ contents: [] }));
    expect(first.map((r) => r.content?.parts?.[0]?.text)).toEqual(['秋', 'の', '秋の']);
    expect(second.map((r) => r.content?.parts?.[0]?.text)).toEqual(['次']);
    expect(model.streams).toEqual([true, false]);
  });
});

describe('agents/llm_agent.ts の callLlmAsync が stream を渡す', () => {
  test('既定（NONE）では stream は false', async () => {
    const model = new ScriptedLlm({ responses: [say('答え')] });
    await run(new LlmAgent({ name: 'a', model }));
    expect(model.streams).toEqual([false]);
  });

  test('SSE なら stream は true', async () => {
    const model = new ScriptedLlm({ responses: [say('答え')] });
    await run(new LlmAgent({ name: 'a', model }), StreamingMode.SSE);
    expect(model.streams).toEqual([true]);
  });
});

describe('events/event.ts の isFinalResponse（partial は最後の答えではない）', () => {
  test('partial の文章の出来事は false、partial でなければ true', () => {
    expect(isFinalResponse(createEvent({ ...say('途中', true) }))).toBe(false);
    expect(isFinalResponse(createEvent({ ...say('全部', false) }))).toBe(true);
    expect(isFinalResponse(createEvent({ ...say('全部') }))).toBe(true);
  });
});

describe('partial の出来事の流れ（Runner・LlmAgent・SessionService）', () => {
  test('SSE: partial の出来事が順に流れ、最後に partial でない出来事が来る。セッションには最後の 1 つだけ', async () => {
    const model = new ScriptedLlm({ responses: [[say('月', true), say('見', true), say('月見', false)]] });
    const { events, session } = await run(new LlmAgent({ name: 'poet', model }), StreamingMode.SSE);
    expect(events.map((e) => [e.partial, e.content?.parts?.[0]?.text])).toEqual([
      [true, '月'],
      [true, '見'],
      [false, '月見'],
    ]);
    expect(session.events.map((e) => [e.author, e.content?.parts?.[0]?.text])).toEqual([
      ['user', '秋の季語は？'],
      ['poet', '月見'],
    ]);
  });

  test('partial とそれを束ねた出来事は同じ id。partial でない出来事の後は、新しい id（本物の 2752〜2757 行）', async () => {
    const track = new FunctionTool({ name: 'track', description: 'd', parameters: z.object({ callId: z.string() }), execute: () => ({ ok: true }) });
    const model = new ScriptedLlm({
      responses: [
        [
          say('調べ', true),
          say('調べます', false),
          { content: { role: 'model', parts: [{ functionCall: { name: 'track', args: { callId: 'x' } } }] }, partial: false },
        ],
        say('できた'),
      ],
    });
    const { events } = await run(new LlmAgent({ name: 'a', model, tools: [track] }), StreamingMode.SSE);
    const [p1, text, call, response, final] = events;
    expect(events).toHaveLength(5);
    expect(p1!.id).toBe(text!.id);
    expect(call!.id).not.toBe(text!.id);
    expect(response!.content?.parts?.[0]?.functionResponse).toBeDefined();
    expect(final!.content?.parts?.[0]?.text).toBe('できた');
  });

  test('BaseSessionService.appendEvent は partial を足さずに、そのまま返す', async () => {
    const service = new InMemorySessionService();
    const session = await service.createSession(KEY);
    const partial = createEvent({ author: 'a', ...say('途中', true) });
    const returned = await service.appendEvent({ session, event: partial });
    expect(returned).toBe(partial);
    expect(session.events).toHaveLength(0);
    expect((await service.getSession(KEY))!.events).toHaveLength(0);
  });

  test('partial の出来事は、次の依頼の contents に入らない（Runner を使わずに回したときも）', async () => {
    const track = new FunctionTool({ name: 'track', description: 'd', parameters: z.object({ callId: z.string() }), execute: () => ({ ok: true }) });
    const model = new ScriptedLlm({
      responses: [
        [say('呼び', true), say('ます', true), { content: { role: 'model', parts: [{ text: '呼びます' }, { functionCall: { name: 'track', args: { callId: 'x' } } }] }, partial: false }],
        say('終わり'),
      ],
    });
    const agent = new LlmAgent({ name: 'a', model, tools: [track] });
    await collect(agent.runAsync({ newMessage: user('q'), runConfig: { streamingMode: StreamingMode.SSE } }));
    const roles = model.requests[1]!.contents.map((c) => `${c.role}:${c.parts?.map((p) => p.text ?? (p.functionCall ? 'call' : 'response')).join('+')}`);
    expect(roles).toEqual(['user:q', 'model:呼びます+call', 'user:response']);
  });

  test('outputKey は、partial の出来事には書かず、最後の出来事にだけ書く（受け取った時点の stateDelta で見る）', async () => {
    const model = new ScriptedLlm({ responses: [[say('Final', true), say('Final response', false)]] });
    const runner = new InMemoryRunner({ agent: new LlmAgent({ name: 'a', model, outputKey: 'result' }), appName: 'app' });
    await runner.sessionService.createSession(KEY);
    const seen: [boolean | undefined, string][] = [];
    for await (const event of runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user('q'), runConfig: { streamingMode: StreamingMode.SSE } })) {
      seen.push([event.partial, JSON.stringify(event.actions.stateDelta)]);
    }
    expect(seen).toEqual([
      [true, '{}'],
      [false, '{"result":"Final response"}'],
    ]);
    expect((await runner.sessionService.getSession(KEY))!.state['result']).toBe('Final response');
  });
});

describe('partial の関数呼び出しは動かさない（本物のテスト「LlmAgent partial function call events」）', () => {
  async function runTurns(firstTurn: LlmResponse[], streamingMode: StreamingMode) {
    const executed: string[] = [];
    const track = new FunctionTool({
      name: 'track',
      description: 'Records each execution.',
      parameters: z.object({ callId: z.string() }),
      execute: ({ callId }) => {
        executed.push(callId);
        return { ok: true };
      },
    });
    const model = new ScriptedLlm({ responses: [firstTurn, say('done')] });
    const { events, session } = await run(new LlmAgent({ name: 'a', model, tools: [track] }), streamingMode, 'go');
    const history = session.events.map((e) => {
      const part = e.content?.parts?.[0];
      return part?.functionCall ? 'call' : part?.functionResponse ? 'response' : 'text';
    });
    return { executed, events, history, callCount: model.requests.length };
  }

  test.each([StreamingMode.SSE, StreamingMode.NONE])('%s: 道具を動かすのは、最後の出来事の関数呼び出しだけ', async (streamingMode) => {
    const { executed, events, history, callCount } = await runTurns(
      [callTurn('partial_1', true), callTurn('partial_2', true), callTurn('final', false)],
      streamingMode,
    );
    expect(executed).toEqual(['final']);
    expect(events.filter((event) => event.partial)).toHaveLength(2);
    expect(callCount).toBe(2);
    expect(history).toEqual(['text', 'call', 'response', 'text']);
  });

  test('最後の出来事が同じ呼び出しを繰り返しても、動かすのは 1 回', async () => {
    const { executed, history } = await runTurns([callTurn('only', true, 'call_1'), callTurn('only', false, 'call_1')], StreamingMode.SSE);
    expect(executed).toEqual(['only']);
    expect(history).toEqual(['text', 'call', 'response', 'text']);
  });
});

describe('runAsyncImpl: 最後の出来事が partial のまま終わったら、警告してループを止める（本物の 1750〜1753 行）', () => {
  test('モデルは 1 回しか呼ばれず、警告の文は本物と同じ', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const model = new ScriptedLlm({ responses: [[say('途中', true)], say('呼ばれない')] });
      const { events, session } = await run(new LlmAgent({ name: 'a', model }), StreamingMode.SSE);
      expect(events.map((e) => e.partial)).toEqual([true]);
      expect(model.requests).toHaveLength(1);
      expect(session.events.map((e) => e.author)).toEqual(['user']);
      expect(warn).toHaveBeenCalledWith('The last event is partial, which is not expected.');
    } finally {
      warn.mockRestore();
    }
  });
});

describe('utils/streaming_utils.ts の StreamingResponseAggregator（本物の NonProgressiveStrategy と同じ動き）', () => {
  test('文章の細切れは、partial: true にしてすぐ返す', async () => {
    const aggregator = new StreamingResponseAggregator();
    const results = await collect(aggregator.processResponse(say('Hello ')));
    expect(results).toHaveLength(1);
    expect(results[0]!.partial).toBe(true);
    expect(results[0]!.content?.parts).toEqual([{ text: 'Hello ' }]);
  });

  test('close は、ためた文章を 1 つにつないで partial: false で返す', async () => {
    const aggregator = new StreamingResponseAggregator();
    await collect(aggregator.processResponse(say('Hello ')));
    await collect(aggregator.processResponse(say('World!')));
    const finalResponse = aggregator.close();
    expect(finalResponse?.content).toEqual({ role: 'model', parts: [{ text: 'Hello World!' }] });
    expect(finalResponse?.partial).toBe(false);
  });

  test('考えの文章と、ふつうの文章は、別の Part にまとめる', async () => {
    const aggregator = new StreamingResponseAggregator();
    await collect(aggregator.processResponse({ content: { role: 'model', parts: [{ text: 'Thinking...', thought: true }] } }));
    await collect(aggregator.processResponse(say('Final Answer')));
    expect(aggregator.close()?.content?.parts).toEqual([{ text: 'Thinking...', thought: true }, { text: 'Final Answer' }]);
  });

  test('文章でない Part が来たら、ためた文章を partial: false で先に出し、続けてその Part を partial: false で出す', async () => {
    const aggregator = new StreamingResponseAggregator();
    const results = [
      ...(await collect(aggregator.processResponse(say('Some text ')))),
      ...(await collect(
        aggregator.processResponse({
          content: { role: 'model', parts: [{ functionCall: { name: 'get_weather', args: { location: 'San Francisco' } } }] },
        }),
      )),
    ];
    expect(results).toHaveLength(3);
    expect(results[0]!.partial).toBe(true);
    expect(results[1]!.partial).toBe(false);
    expect(results[1]!.content?.parts).toEqual([{ text: 'Some text ' }]);
    expect(results[2]!.partial).toBe(false);
    const call = results[2]!.content?.parts?.[0]?.functionCall;
    expect(call?.name).toBe('get_weather');
    expect(call?.id).toMatch(/^adk-/);
    // 文章は出し終えたので、close に残るものは無い
    expect(aggregator.close()).toBeUndefined();
  });

  test('中身の無い細切れは返さず、使用量だけ覚えて close で返す', async () => {
    const aggregator = new StreamingResponseAggregator();
    await collect(aggregator.processResponse(say('A')));
    const usageMetadata = { promptTokenCount: 10, candidatesTokenCount: 2, totalTokenCount: 12 };
    expect(await collect(aggregator.processResponse({ usageMetadata }))).toEqual([]);
    expect(aggregator.close()).toEqual({ content: { role: 'model', parts: [{ text: 'A' }] }, usageMetadata, partial: false });
  });

  test('何も来なければ、close は undefined', () => {
    expect(new StreamingResponseAggregator().close()).toBeUndefined();
  });

  test('使用量だけなら、content の無い返事を返す', async () => {
    const aggregator = new StreamingResponseAggregator();
    const usageMetadata = { promptTokenCount: 1, totalTokenCount: 1 };
    await collect(aggregator.processResponse({ usageMetadata }));
    expect(aggregator.close()).toEqual({ content: undefined, usageMetadata, partial: false });
  });
});

describe('models/claude_cli_llm.ts: claude の stream-json を読む', () => {
  test('buildClaudeStreamArgs は stream-json・--verbose・--include-partial-messages を付け、--json-schema を付けない', () => {
    const args = buildClaudeStreamArgs({ prompt: 'q', model: 'haiku', systemPrompt: 's' });
    expect(args).toEqual([
      '-p', 'q',
      '--model', 'haiku',
      '--output-format', 'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--tools', '',
      '--strict-mcp-config',
      '--setting-sources', '',
      '--system-prompt', 's',
    ]);
  });

  test('parseClaudeStreamLine は 1 行の JSON を読む。読めなければ ClaudeCliError', () => {
    expect(parseClaudeStreamLine('{"type":"system","subtype":"init"}')).toEqual({ type: 'system', subtype: 'init' });
    expect(() => parseClaudeStreamLine('not json')).toThrow(ClaudeCliError);
    expect(() => parseClaudeStreamLine('[1]')).toThrow(ClaudeCliError);
  });

  test('toStreamResponse: text_delta は文章の返事、result は使用量だけの返事、ほかは空の返事', () => {
    expect(
      toStreamResponse({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '秋' } } }),
    ).toEqual({ content: { role: 'model', parts: [{ text: '秋' }] } });
    expect(toStreamResponse({ type: 'result', usage: { input_tokens: 3, output_tokens: 2 } })).toEqual({
      usageMetadata: { promptTokenCount: 3, cachedContentTokenCount: 0, candidatesTokenCount: 2, totalTokenCount: 5 },
    });
    expect(toStreamResponse({ type: 'system', subtype: 'init' })).toEqual({});
    expect(
      toStreamResponse({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{' } } }),
    ).toEqual({});
  });
});

/** claude の stream-json の行を、決めた順に返す偽物 */
function fakeStream(lines: object[], seen: { command?: string; args?: readonly string[]; signal?: AbortSignal }[] = []): StreamCommand {
  return async function* (command, args, options) {
    seen.push({ command, args, signal: options?.signal });
    for (const line of lines) {
      yield JSON.stringify(line);
    }
  };
}
const delta = (text: string) => ({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } });

describe('ClaudeCliLlm.generateContentAsync の stream の枝', () => {
  test('stream が true で宣言が無ければ、text_delta ごとに partial の返事、最後に全部の文章と使用量の返事', async () => {
    const seen: { args?: readonly string[] }[] = [];
    const runCommand: RunCommand = async () => {
      throw new Error('runCommand は呼ばれない');
    };
    const llm = new ClaudeCliLlm({
      runCommand,
      streamCommand: fakeStream(
        [
          { type: 'system', subtype: 'init' },
          { type: 'stream_event', event: { type: 'message_start' } },
          delta('月'),
          delta('見'),
          { type: 'assistant', message: { content: [{ type: 'text', text: '月見' }] } },
          { type: 'result', subtype: 'success', is_error: false, result: '月見', usage: { input_tokens: 5, output_tokens: 2 } },
        ],
        seen,
      ),
    });
    const responses = await collect(llm.generateContentAsync({ contents: [user('秋の季語は？')] }, true));
    expect(responses).toEqual([
      { content: { role: 'model', parts: [{ text: '月' }] }, partial: true },
      { content: { role: 'model', parts: [{ text: '見' }] }, partial: true },
      {
        content: { role: 'model', parts: [{ text: '月見' }] },
        usageMetadata: { promptTokenCount: 5, cachedContentTokenCount: 0, candidatesTokenCount: 2, totalTokenCount: 7 },
        partial: false,
      },
    ]);
    expect(seen[0]!.args).toEqual(buildClaudeStreamArgs({ prompt: '秋の季語は？', model: 'haiku', systemPrompt: 'あなたは、質問に答えるアシスタントです。' }));
  });

  test('result が is_error なら、エラーの返事を 1 つ返して終わる', async () => {
    const llm = new ClaudeCliLlm({
      streamCommand: fakeStream([
        delta('途'),
        { type: 'result', subtype: 'success', is_error: true, api_error_status: 404, result: 'model not found' },
        delta('来ない'),
      ]),
    });
    const responses = await collect(llm.generateContentAsync({ contents: [user('q')] }, true));
    expect(responses).toEqual([
      { content: { role: 'model', parts: [{ text: '途' }] }, partial: true },
      { errorCode: '404', errorMessage: 'model not found' },
    ]);
  });

  test('関数の宣言がある依頼は、stream が true でも細切れにせず、1 つの返事（runCommand の枝）', async () => {
    const streamCalls: unknown[] = [];
    const runCommand: RunCommand = async () =>
      JSON.stringify({ is_error: false, structured_output: { text: '', functionCalls: [{ name: 'track', args: { callId: 'x' } }] } });
    const llm = new ClaudeCliLlm({ runCommand, streamCommand: fakeStream([], streamCalls as never[]) });
    const request = {
      contents: [user('q')],
      config: { tools: [{ functionDeclarations: [{ name: 'track', description: 'd', parameters: { type: 'OBJECT', properties: { callId: { type: 'STRING' } } } }] }] },
    };
    const responses = await collect(llm.generateContentAsync(request as never, true));
    expect(responses).toHaveLength(1);
    expect(responses[0]!.partial).toBeUndefined();
    expect(responses[0]!.content?.parts?.[0]?.functionCall?.name).toBe('track');
    expect(streamCalls).toHaveLength(0);
  });

  test('stream が false なら、これまでどおり runCommand の 1 つの返事', async () => {
    const runCommand: RunCommand = async () => JSON.stringify({ is_error: false, structured_output: { text: '月見' } });
    const llm = new ClaudeCliLlm({ runCommand, streamCommand: fakeStream([delta('x')]) });
    const responses = await collect(llm.generateContentAsync({ contents: [user('q')] }));
    expect(responses).toEqual([{ content: { role: 'model', parts: [{ text: '月見' }] } }]);
  });

  test('時間切れと呼ぶ側の abortSignal をまとめた signal を streamCommand に渡す', async () => {
    const seen: { signal?: AbortSignal }[] = [];
    const controller = new AbortController();
    const llm = new ClaudeCliLlm({ streamCommand: fakeStream([delta('a')], seen) });
    await collect(llm.generateContentAsync({ contents: [user('q')] }, true, controller.signal));
    expect(seen[0]!.signal).toBeInstanceOf(AbortSignal);
    expect(seen[0]!.signal!.aborted).toBe(false);
  });
});

const nodeArgs = (code: string) => ['-e', code];

describe('streamCommand（子プロセスの標準出力を 1 行ずつ返す）', () => {
  test('書いた行を、書いた順に 1 行ずつ返す（空の行は飛ばす）', async () => {
    const lines = await collect(streamCommand(process.execPath, nodeArgs('console.log("a");console.log("");console.log("b")')));
    expect(lines).toEqual(['a', 'b']);
  });

  test('1 行目は、子プロセスが終わる前に届く', async () => {
    const code = 'console.log("first");setTimeout(()=>console.log("second"),300)';
    const started = performance.now();
    const generator = streamCommand(process.execPath, nodeArgs(code));
    const first = await generator.next();
    const firstAt = performance.now() - started;
    const rest = await collect(generator);
    const doneAt = performance.now() - started;
    expect(first.value).toBe('first');
    expect(rest).toEqual(['second']);
    expect(doneAt - firstAt).toBeGreaterThanOrEqual(250);
  });

  test('終了コードが 0 でなければ、読んだ行を返したあとで ClaudeCliError', async () => {
    const lines: string[] = [];
    let error: unknown;
    try {
      for await (const line of streamCommand(process.execPath, nodeArgs('console.log("x");console.error("boom");process.exit(3)'))) {
        lines.push(line);
      }
    } catch (e) {
      error = e;
    }
    expect(lines).toEqual(['x']);
    expect(error).toBeInstanceOf(ClaudeCliError);
    expect((error as ClaudeCliError).exitCode).toBe(3);
    expect((error as ClaudeCliError).message).toBe(`${process.execPath} が終了コード 3 で終わった: boom`);
  });

  test('起動できなければ ClaudeCliError', async () => {
    await expect(collect(streamCommand('mini-adk-no-such-command', ['-p', 'x']))).rejects.toBeInstanceOf(ClaudeCliError);
  });

  test('時間切れなら、子プロセスを止めて TimeoutError を投げる', async () => {
    const error = await collect(
      streamCommand(process.execPath, nodeArgs('setTimeout(()=>{},10000)'), { signal: AbortSignal.timeout(200) }),
    ).catch((e: unknown) => e);
    expect((error as Error).name).toBe('TimeoutError');
  });

  test('はじめから止まっていれば、起動せずに理由を投げる', async () => {
    const controller = new AbortController();
    controller.abort();
    const error = await collect(streamCommand(process.execPath, nodeArgs('console.log("x")'), { signal: controller.signal })).catch(
      (e: unknown) => e,
    );
    expect((error as Error).name).toBe('AbortError');
  });

  test('途中で受け取るのをやめたら、子プロセスを止める', async () => {
    const code = 'console.log("one");setInterval(()=>console.log("tick"),20)';
    const started = performance.now();
    for await (const line of streamCommand(process.execPath, nodeArgs(code))) {
      expect(line).toBe('one');
      break;
    }
    expect(performance.now() - started).toBeLessThan(5000);
  });
});
