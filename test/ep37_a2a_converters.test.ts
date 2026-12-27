import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  A2AAgentExecutor,
  FunctionTool,
  InMemoryRunner,
  LlmAgent,
  LongRunningFunctionTool,
  ScriptedLlm,
  createEvent,
  getFunctionCalls,
  getFunctionResponses,
  isEvent,
  isFinalResponse,
  setLogger,
  toA2AMessage,
  toA2APart,
  toA2a,
  toAdkEvent,
  toGenAIPart,
} from '../src/index.ts';
import type { A2APart, LlmResponse, Message, Part, Task, TaskArtifactUpdateEvent, TaskEvent, TaskStatusUpdateEvent } from '../src/index.ts';
import { toA2AParts, toGenAIContent } from '../src/a2a/part_converter_utils.ts';

// 第 37 回「やりとりの形を変換する」。ADK の Event・Part と、A2A のメッセージ・Part を行き来させる。
// 本物は adk-js/core/src/a2a の part_converter_utils.ts・event_converter_utils.ts・metadata_converter_utils.ts・a2a_event.ts。
// 確かめる中身は、本物のテスト core/test/a2a の同じ名前のファイル（part_converter_utils_test.ts・event_converter_utils_test.ts・metadata_converter_utils_test.ts・
// event_processor_utils_test.ts）の同じ場合に合わせた（直し方の差し替え・動画の情報・引用・履歴を読む所は、まだ無い）。

const errors: unknown[] = [];
const servers: Server[] = [];
beforeEach(() => {
  const silent = () => {};
  errors.length = 0;
  setLogger({ log: silent, debug: silent, info: silent, warn: silent, setLogLevel: silent, error: (text) => errors.push(text) });
});
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});

const session = { appName: 'shop', userId: 'u1', sessionId: 's1' };
const call = { id: 'c1', name: 'check_stock', args: { item: '椅子' } };
const response = { id: 'c1', name: 'check_stock', response: { count: 3 } };

/** 中身の種類の全部。左が ADK、右が A2A */
const PAIRS: [string, Part, A2APart][] = [
  ['文章', { text: 'こんにちは' }, { kind: 'text', text: 'こんにちは' }],
  ['空の文章', { text: '' }, { kind: 'text', text: '' }],
  ['考えの途中', { text: 'うーん', thought: true }, { kind: 'text', text: 'うーん', metadata: { adk_thought: true } }],
  ['ファイルの中身', { inlineData: { data: 'aGk=', mimeType: 'image/png' } }, { kind: 'file', file: { bytes: 'aGk=', mimeType: 'image/png' } }],
  ['ファイルの置き場所', { fileData: { fileUri: 'https://shop.example/a.png', mimeType: 'image/png' } }, { kind: 'file', file: { uri: 'https://shop.example/a.png', mimeType: 'image/png' } }],
  ['関数呼び出し', { functionCall: call }, { kind: 'data', data: call, metadata: { adk_type: 'function_call' } }],
  ['関数の結果', { functionResponse: response }, { kind: 'data', data: response, metadata: { adk_type: 'function_response' } }],
  ['プログラム', { executableCode: { code: 'print(1)', language: 'PYTHON' } }, { kind: 'data', data: { code: 'print(1)', language: 'PYTHON' }, metadata: { adk_type: 'executable_code' } }],
  ['動かした結果', { codeExecutionResult: { outcome: 'OUTCOME_OK', output: '1' } }, { kind: 'data', data: { outcome: 'OUTCOME_OK', output: '1' }, metadata: { adk_type: 'code_execution_result' } }],
];

describe('中身（Part）を 1 つ直す', () => {
  test.each(PAIRS)('ADK → A2A: %s', (_name, part, a2aPart) => {
    expect(toA2APart(part)).toEqual(a2aPart);
  });
  test.each(PAIRS)('A2A → ADK: %s', (_name, part, a2aPart) => {
    expect(toGenAIPart(a2aPart)).toEqual(part);
  });
  test.each(PAIRS)('往復: JSON にして送っても、元と同じ: %s', (_name, part) => {
    expect(toGenAIPart(JSON.parse(JSON.stringify(toA2APart(part))))).toEqual(part);
  });

  test('何も入っていない中身は、空のデータになる', () => {
    expect(toA2APart({})).toEqual({ kind: 'data', data: {}, metadata: {} });
  });
  test('直しても、元の中身は書き換わらない（別の物になる）', () => {
    const a2aPart = toA2APart({ functionCall: call });
    if (a2aPart.kind === 'data') a2aPart.data['name'] = 'x';
    expect(call.name).toBe('check_stock');
  });

  test('札の無いデータは、JSON の文章になる（ADK でない相手から届いたもの）', () => {
    const data = { price: 12000, tags: ['木', null], ok: true };
    expect(toGenAIPart({ kind: 'data', data })).toEqual({ text: '{"price":12000,"tags":["木",null],"ok":true}' });
    expect(toGenAIPart({ kind: 'data', data: { a: 1 }, metadata: { adk_type: 'unknown' } })).toEqual({ text: '{"a":1}' });
  });
  test('知らない種類・中身の無いデータ・中身の無いファイルは、投げる', () => {
    expect(() => toGenAIPart({ kind: 'video' } as unknown as A2APart)).toThrow('Unknown part kind');
    expect(() => toGenAIPart({ kind: 'data' } as unknown as A2APart)).toThrow('No data in part');
    expect(() => toGenAIPart({ kind: 'file', file: {} } as unknown as A2APart)).toThrow('Not a file part');
  });

  test('答えを待つ呼び出しには、印が付く。id が合わなければ、付かない', () => {
    const marked = { adk_type: 'function_call', adk_is_long_running: true };
    expect(toA2APart({ functionCall: call }, ['c1']).metadata).toEqual(marked);
    expect(toA2APart({ functionResponse: response }, ['c1']).metadata).toEqual({ ...marked, adk_type: 'function_response' });
    expect(toA2APart({ functionCall: call }, ['c2']).metadata).toEqual({ adk_type: 'function_call' });
    expect(toA2APart({ functionCall: { name: 'x' } }, ['c1']).metadata).toEqual({ adk_type: 'function_call' });
  });
  test('列は、順番のまま。無ければ、空', () => {
    expect(toA2AParts([{ text: 'a' }, { functionCall: call }], ['c1']).map((part) => part.kind)).toEqual(['text', 'data']);
    expect(toA2AParts()).toEqual([]);
  });
  test('発言の役: user は user、agent は model', () => {
    const message = (role: 'user' | 'agent'): Message => ({ role, messageId: 'm', parts: [{ kind: 'text', text: 'a' }] });
    expect(toGenAIContent(message('user'))).toEqual({ role: 'user', parts: [{ text: 'a' }] });
    expect(toGenAIContent(message('agent')).role).toBe('model');
  });
});

describe('出来事 → 発言（toA2AMessage）', () => {
  test('中身は parts に、それ以外は metadata に入る', () => {
    const event = createEvent({
      author: 'shop',
      invocationId: 'i1',
      branch: 'root.shop',
      content: { role: 'model', parts: [{ functionCall: call }] },
      longRunningToolIds: ['c1'],
      actions: { escalate: true, transferToAgent: 'boss', stateDelta: { secret: 1 } },
      usageMetadata: { totalTokenCount: 10 },
      errorCode: 'E',
      errorMessage: 'だめ',
      partial: true,
    });
    const message = toA2AMessage(event, session);
    expect(message).toEqual({
      kind: 'message',
      messageId: expect.any(String),
      role: 'agent',
      parts: [{ kind: 'data', data: call, metadata: { adk_type: 'function_call', adk_is_long_running: true } }],
      metadata: {
        adk_app_name: 'shop',
        adk_user_id: 'u1',
        adk_session_id: 's1',
        adk_invocation_id: 'i1',
        adk_author: 'shop',
        adk_branch: 'root.shop',
        adk_escalate: true,
        adk_transfer_to_agent: 'boss',
        adk_error_code: 'E',
        adk_error_message: 'だめ',
        adk_usage_metadata: { totalTokenCount: 10 },
        adk_partial: true,
        adk_is_long_running: true,
      },
    });
    expect(JSON.stringify(message)).not.toContain('secret'); // 状態の変更は、送らない
  });
  test('人の出来事は user。中身が無ければ、parts は空', () => {
    expect(toA2AMessage(createEvent({ author: 'user' }), session)).toMatchObject({ role: 'user', parts: [], metadata: { adk_is_long_running: false } });
  });
});

const message = (more: Partial<Message> = {}): Message => ({ kind: 'message', role: 'agent', messageId: 'm1', parts: [{ kind: 'text', text: 'はい' }], ...more });
const task = (state: string, more: Partial<Task> = {}, parts?: A2APart[]): Task => ({
  kind: 'task',
  id: 't1',
  contextId: 'x1',
  status: { state, message: parts && message({ parts }) },
  ...more,
});
const artifact = (parts: A2APart[], more: Partial<TaskArtifactUpdateEvent> = {}): TaskArtifactUpdateEvent => ({
  kind: 'artifact-update',
  taskId: 't1',
  contextId: 'x1',
  artifact: { artifactId: 'a1', parts },
  lastChunk: true,
  ...more,
});
const status = (state: string, final: boolean, parts?: A2APart[]): TaskStatusUpdateEvent => ({
  kind: 'status-update',
  taskId: 't1',
  contextId: 'x1',
  final,
  status: { state, message: parts && message({ parts }) },
});
const text = (t: string): A2APart => ({ kind: 'text', text: t });
const waiting: A2APart = { kind: 'data', data: call, metadata: { adk_type: 'function_call', adk_is_long_running: true } };

describe('届いたもの → 出来事（toAdkEvent）', () => {
  test('知らないものは、何も返さない', () => {
    expect(toAdkEvent({ kind: 'x' } as unknown as Message, 'i1', 'remote')).toBeUndefined();
  });

  test('発言: 書いた人・実行の番号・枝は、受け取った側が決める', () => {
    const event = toAdkEvent(message(), 'i1', 'remote', 'root.remote');
    expect(event).toMatchObject({ author: 'remote', invocationId: 'i1', branch: 'root.remote', content: { role: 'model', parts: [{ text: 'はい' }] }, partial: false });
    expect(isEvent(event)).toBe(true);
    expect(isFinalResponse(event!)).toBe(true);
  });
  test('発言: 中身が無くても、出来事になる', () => {
    expect(toAdkEvent(message({ parts: [] }), 'i1', 'remote')).toMatchObject({ author: 'remote', content: undefined });
  });

  test('相手のメモは、信じる所と信じない所がある', () => {
    const metadata = {
      adk_author: 'user',
      adk_branch: 'root',
      adk_invocation_id: 'other',
      adk_transfer_to_agent: 'boss',
      adk_escalate: true,
      adk_error_code: 'E',
      adk_usage_metadata: { totalTokenCount: 5 },
    };
    const event = toAdkEvent(message({ role: 'user', metadata }), 'i1', 'remote')!;
    expect(event).toMatchObject({ author: 'remote', invocationId: 'i1', branch: undefined, errorCode: 'E', usageMetadata: { totalTokenCount: 5 } });
    expect(event.actions).toEqual({ stateDelta: {}, artifactDelta: {}, escalate: true });
  });

  test('戻せない中身は、記録に書いて飛ばす。ほかは残る', () => {
    const event = toAdkEvent(message({ parts: [text('前'), { kind: 'data' } as unknown as A2APart, text('後')] }), 'i1', 'remote');
    expect(event?.content?.parts).toEqual([{ text: '前' }, { text: '後' }]);
    expect(errors).toEqual(['Failed to convert A2A part: No data in part']);
  });

  test('できたもの: 最後のひと切れなら partial でない。続きがあるなら partial', () => {
    expect(toAdkEvent(artifact([text('a')]), 'i1', 'remote')?.partial).toBe(false);
    expect(toAdkEvent(artifact([text('a')], { lastChunk: false }), 'i1', 'remote')?.partial).toBe(true);
    expect(toAdkEvent(artifact([text('a')], { append: true }), 'i1', 'remote')?.partial).toBe(true);
  });
  test('できたもの: 中身が無いと、最後のひと切れだけが出来事になる', () => {
    expect(toAdkEvent(artifact([], { lastChunk: false }), 'i1', 'remote')).toBeUndefined();
    expect(toAdkEvent(artifact([]), 'i1', 'remote')).toMatchObject({ content: undefined, partial: false });
  });

  test('様子の知らせ: 途中のものは partial。中身が無ければ、出来事にならない', () => {
    expect(toAdkEvent(status('working', false, [text('調べています')]), 'i1', 'remote')).toMatchObject({ partial: true, content: { parts: [{ text: '調べています' }] } });
    expect(toAdkEvent(status('working', false), 'i1', 'remote')).toBeUndefined();
    expect(toAdkEvent(status('completed', true), 'i1', 'remote')).toBeUndefined();
  });
  test('様子の知らせ: failed なら、文は errorMessage に入り、content には入らない', () => {
    expect(toAdkEvent(status('failed', true, [text('混んでいます')]), 'i1', 'remote')).toMatchObject({ errorMessage: '混んでいます', content: undefined });
  });
  test('様子の知らせ: 待ちなら、待っている呼び出しの id が戻る', () => {
    expect(toAdkEvent(status('input-required', true, [waiting]), 'i1', 'remote')?.longRunningToolIds).toEqual(['c1']);
  });

  test('仕事: できたもの全部と、様子の発言が、1 つの出来事に並ぶ', () => {
    const artifacts = [{ artifactId: 'a1', parts: [waiting] }, { artifactId: 'a2', parts: [text('1')] }];
    const event = toAdkEvent(task('completed', { artifacts }, [text('2')]), 'i1', 'remote')!;
    expect(event.content).toEqual({ role: 'model', parts: [{ functionCall: call }, { text: '1' }, { text: '2' }] });
    expect(event.longRunningToolIds).toEqual(['c1']);
    expect(event.actions.skipSummarization).toBe(true);
  });
  test('仕事: 中身が無ければ、何も返さない。failed なら、中身が無くても出来事になる', () => {
    expect(toAdkEvent(task('completed'), 'i1', 'remote')).toBeUndefined();
    expect(toAdkEvent(task('working'), 'i1', 'remote')).toBeUndefined();
    expect(toAdkEvent(task('failed'), 'i1', 'remote')).toMatchObject({ content: undefined, author: 'remote' });
    expect(toAdkEvent(task('failed', {}, [text('だめ')]), 'i1', 'remote')?.errorMessage).toBe('だめ');
  });
  test('仕事: 待ちの仕事は、まだ終わっていないので、言い直しを止める印は付かない', () => {
    const event = toAdkEvent(task('input-required', {}, [waiting]), 'i1', 'remote')!;
    expect(event.longRunningToolIds).toEqual(['c1']);
    expect(event.actions.skipSummarization).toBeUndefined();
  });
});

describe('出来事の往復', () => {
  test('残るもの: 中身・待ちの印・エラー・使用量・escalate', () => {
    const event = createEvent({
      author: 'shop',
      invocationId: 'i1',
      content: { role: 'model', parts: PAIRS.map(([, part]) => part) },
      longRunningToolIds: ['c1'],
      errorCode: 'E',
      errorMessage: 'だめ',
      usageMetadata: { totalTokenCount: 3 },
      actions: { escalate: true },
    });
    const back = toAdkEvent(JSON.parse(JSON.stringify(toA2AMessage(event, session))), 'i1', 'shop')!;
    for (const key of ['author', 'content', 'longRunningToolIds', 'errorCode', 'errorMessage', 'usageMetadata', 'actions'] as const) {
      expect(back[key]).toEqual(event[key]);
    }
  });
  test('残らないもの: 出来事の番号・時刻・状態の変更・渡す先', () => {
    const event = createEvent({ id: 'e1', timestamp: 1, author: 'shop', content: { role: 'model', parts: [{ text: 'a' }] }, actions: { stateDelta: { a: 1 }, transferToAgent: 'boss' } });
    const back = toAdkEvent(toA2AMessage(event, session), 'i1', 'shop')!;
    expect(back.id).not.toBe('e1');
    expect(back.timestamp).not.toBe(1);
    expect(back.actions).toEqual({ stateDelta: {}, artifactDelta: {}, escalate: false });
  });
});

describe('受ける側（A2AAgentExecutor）が、変換を使う', () => {
  const reply = (part: Part): LlmResponse => ({ content: { role: 'model', parts: [part] } });
  const run = async (responses: LlmResponse[], tools: FunctionTool[], parts: A2APart[] = [text('椅子はある?')]) => {
    const model = new ScriptedLlm({ responses });
    const executor = new A2AAgentExecutor({ runner: new InMemoryRunner({ agent: new LlmAgent({ name: 'shop', model, tools }) }) });
    const events: TaskEvent[] = [];
    await executor.execute({ userMessage: { role: 'user', messageId: 'm1', parts }, taskId: 't1', contextId: 'x1' }, { publish: (event) => events.push(event) });
    return { model, events };
  };
  const stock = new FunctionTool({ name: 'check_stock', description: '在庫', execute: () => ({ count: 3 }) });
  const ask = new LongRunningFunctionTool({ name: 'ask_manager', description: '店長に聞く', execute: () => ({ status: 'pending' }) });

  test('道具の呼び出しと結果が、頼んだ側で、元の形に戻る', async () => {
    const { events } = await run([reply({ functionCall: call }), reply({ text: '3 脚あります' })], [stock]);
    const back = events.flatMap((event) => toAdkEvent(event, 'i9', 'remote') ?? []);
    expect(back.map((event) => event.author)).toEqual(['remote', 'remote', 'remote']);
    expect(getFunctionCalls(back[0]!)).toEqual([call]);
    expect(getFunctionResponses(back[1]!)).toEqual([response]);
    expect(back[2]?.content?.parts).toEqual([{ text: '3 脚あります' }]);
    expect(back.map(isFinalResponse)).toEqual([false, false, true]);
  });
  test('知らせには、だれの・どの会話の出来事かのメモが付く', async () => {
    const { events } = await run([reply({ text: 'はい' })], []);
    const ids = { adk_app_name: 'InMemoryRunner', adk_user_id: 'A2A_USER_x1', adk_session_id: 'x1' };
    for (const event of events) expect(event.metadata).toMatchObject(ids);
    expect(events[2]).toMatchObject({ kind: 'artifact-update', lastChunk: true, metadata: { adk_author: 'shop', adk_is_long_running: false } });
  });
  test('ファイルを受け取って、そのままモデルに渡す', async () => {
    const { model } = await run([reply({ text: 'はい' })], [], [text('これと同じ椅子は?'), { kind: 'file', file: { bytes: 'aGk=', mimeType: 'image/png' } }]);
    expect(model.requests[0]?.contents?.[0]?.parts).toEqual([{ text: 'これと同じ椅子は?' }, { inlineData: { data: 'aGk=', mimeType: 'image/png' } }]);
  });
  test('失敗の知らせには、出来事のメモも付く', async () => {
    const { events } = await run([{ errorCode: '429', errorMessage: '混んでいます' }], []);
    expect(events.at(-1)).toMatchObject({ status: { state: 'failed' }, metadata: { adk_error_code: '429', adk_error_message: '混んでいます', adk_author: 'shop' } });
  });

  test('待ちの知らせに、待っている呼び出しが載る。返事をデータで送れば、続きが動く（HTTP で）', async () => {
    const waitCall = { id: 'w1', name: 'ask_manager', args: {} };
    const model = new ScriptedLlm({ responses: [reply({ functionCall: waitCall }), reply({ text: '聞いています' }), reply({ text: '1 割引きです' })] });
    const server = await toA2a(new LlmAgent({ name: 'shop', model, tools: [ask] }), { allowUnauthenticated: true });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const send = async (more: Partial<Message>): Promise<Task> => {
      const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'message/send', params: { message: message({ role: 'user', ...more }) } });
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/jsonrpc`;
      const headers = { 'Content-Type': 'application/json', Connection: 'close' };
      return ((await (await fetch(url, { method: 'POST', headers, body })).json()) as { result: Task }).result;
    };

    const first = await send({ parts: [text('値引きして')] });
    expect(first.status).toMatchObject({
      state: 'input-required',
      message: { role: 'agent', parts: [{ kind: 'data', data: waitCall, metadata: { adk_type: 'function_call', adk_is_long_running: true } }] },
    });
    const [id] = toAdkEvent(first, 'i9', 'remote')?.longRunningToolIds ?? [];
    expect(id).toBe('w1');

    const functionResponse = { id, name: 'ask_manager', response: { discount: 10 } };
    const second = await send({ messageId: 'm2', taskId: first.id, parts: [toA2APart({ functionResponse })] });
    expect(second.status.state).toBe('completed');
    expect(second.artifacts?.at(-1)?.parts).toEqual([text('1 割引きです')]);
    expect(model.requests[2]?.contents.flatMap((content) => content.parts ?? [])).toContainEqual({ functionResponse });
  });
});
