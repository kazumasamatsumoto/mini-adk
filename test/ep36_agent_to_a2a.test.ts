import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  A2AAgentExecutor,
  AGENT_CARD_PATH,
  FunctionTool,
  InMemoryRunner,
  InMemorySessionService,
  InMemoryTaskStore,
  DefaultRequestHandler,
  JsonRpcTransportHandler,
  LlmAgent,
  LongRunningFunctionTool,
  Runner,
  ScriptedLlm,
  Workflow,
  createExecutorContext,
  createSession,
  node,
  setLogger,
  toA2a,
} from '../src/index.ts';
import type { A2AEvent, AgentCard, JSONRPCResponse, LlmResponse, RequestContext, RunnableRoot, Task, ToA2aOptions } from '../src/index.ts';

// 第 36 回「受ける側を作る」。HTTP で届いた頼みを、自分のエージェントの Runner に渡す。
// 本物は adk-js/core/src/a2a の agent_to_a2a.ts・agent_executor.ts・executor_context.ts。
// 確かめる中身は、本物のテスト core/test/a2a の agent_executor_test.ts・agent_to_a2a_test.ts・agent_to_a2a_body_parsing_test.ts・executor_context_test.ts の同じ場合と、
// @a2a-js/sdk 0.3.14 の受付（DefaultRequestHandler・JsonRpcTransportHandler）の決まりに合わせた。
// サーバーは 127.0.0.1 だけ、ポートは OS が選ぶ。1 つのテストが終わるたびに止める。

const say = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
const call = (name: string, args = {}): LlmResponse => ({ content: { role: 'model', parts: [{ functionCall: { id: 'c1', name, args } }] } });
const shop = (responses: LlmResponse[], config = {}) => {
  const model = new ScriptedLlm({ responses });
  return { model, agent: new LlmAgent({ name: 'shop', description: '家具屋', model, ...config }) };
};
const message = (text: string, more = {}) => ({ kind: 'message', role: 'user', messageId: 'm1', parts: [{ kind: 'text', text }], ...more });
/** できたもののうち、文章だけを、届いた順に */
const textsOf = (task: Task) => (task.artifacts ?? []).flatMap(({ parts }) => parts.flatMap((part) => (part.kind === 'text' ? [part.text] : [])));

const servers: Server[] = [];
beforeEach(() => setLogger(null));
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});

async function open(agent: RunnableRoot, options: ToA2aOptions = {}): Promise<string> {
  const server = await toA2a(agent, { allowUnauthenticated: true, ...options });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const post = (url: string, body: unknown, type = 'application/json') =>
  fetch(`${url}/jsonrpc`, { method: 'POST', headers: { 'Content-Type': type, Connection: 'close' }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const send = async (url: string, msg: unknown, id: unknown = 1) => {
  const response = await post(url, { jsonrpc: '2.0', id, method: 'message/send', params: { message: msg } });
  return (await response.json()) as { id: unknown; result: Task; error?: { code: number; message: string } };
};

describe('サーバーにする toA2a', () => {
  test('認証なしで開くと書かなければ、作らない', async () => {
    const { agent } = shop([]);
    await expect(toA2a(agent)).rejects.toThrow(/refusing to create the A2A server without authentication/);
    await expect(toA2a(agent, { allowUnauthenticated: 'true' as unknown as boolean })).rejects.toThrow(/without authentication/);
  });

  test('認証なしで開くと、注意を書く', async () => {
    const warnings: unknown[] = [];
    const silent = () => {};
    setLogger({ log: silent, debug: silent, info: silent, error: silent, setLogLevel: silent, warn: (text) => warnings.push(text) });
    await toA2a(shop([]).agent, { allowUnauthenticated: true });
    expect(warnings).toEqual([expect.stringContaining('SECURITY WARNING')]);
  });

  test('エージェントでもワークフローでもなければ、投げる', async () => {
    const options = { allowUnauthenticated: true };
    await expect(toA2a({} as RunnableRoot, options)).rejects.toThrow(new TypeError('toA2a requires a BaseAgent or Workflow, got Object.'));
    await expect(toA2a(node(() => 'ok', { name: 'f' }) as unknown as RunnableRoot, options)).rejects.toThrow(TypeError);
  });

  test('名刺を置く。宛先は、待ち受けを始めたポート。少しずつは返せない、と書く', async () => {
    const url = await open(shop([]).agent);
    const response = await fetch(`${url}/${AGENT_CARD_PATH}`, { headers: { Connection: 'close' } });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');
    const card = (await response.json()) as AgentCard;
    expect(card).toMatchObject({ name: 'shop', url: `${url}/jsonrpc`, preferredTransport: 'JSONRPC', capabilities: { streaming: false } });
    expect(card.additionalInterfaces).toHaveLength(1);
  });

  test('host と port を渡すと、名刺の宛先は、そちらになる', async () => {
    const url = await open(shop([]).agent, { host: 'shop.example.com', port: 80 });
    const card = (await (await fetch(`${url}/${AGENT_CARD_PATH}`, { headers: { Connection: 'close' } })).json()) as AgentCard;
    expect(card.url).toBe('http://shop.example.com:80/jsonrpc');
  });

  test('ほかの道と、ほかの頼み方（GET で頼む）は、404', async () => {
    const url = await open(shop([]).agent);
    for (const path of ['/', '/jsonrpc', '/constructor']) {
      expect((await fetch(url + path, { headers: { Connection: 'close' } })).status).toBe(404);
    }
  });

  test('ワークフローも、受ける側になれる', async () => {
    const url = await open(new Workflow({ name: 'desk', edges: [['START', node(() => ({ content: { role: 'model', parts: [{ text: '受け付けた' }] } }), { name: 'accept' })]] }));
    const { result } = await send(url, message('椅子を 1 脚'));
    expect(result.status.state).toBe('completed');
  });
});

describe('1 往復', () => {
  test('頼みの文章がモデルに届き、答えが仕事の artifacts に入って返る', async () => {
    const { model, agent } = shop([say('3 脚あります')]);
    const { id, result } = await send(await open(agent), message('椅子はある?'), 'req-7');
    expect(id).toBe('req-7');
    expect(model.requests[0]?.contents).toEqual([{ role: 'user', parts: [{ text: '椅子はある?' }] }]);
    expect(result).toMatchObject({ kind: 'task', status: { state: 'completed' }, artifacts: [{ parts: [{ kind: 'text', text: '3 脚あります' }] }] });
    expect(result.history).toEqual([expect.objectContaining({ messageId: 'm1', taskId: result.id, contextId: result.contextId })]);
  });

  test('道具を使うと、呼び出し・結果・答えが、1 つずつ順に返る（第 37 回から。第 36 回の時点では、答えの文章だけだった）', async () => {
    const stock = new FunctionTool({ name: 'check_stock', description: '在庫', execute: () => ({ count: 3 }) });
    const { agent } = shop([call('check_stock'), say('3 脚あります')], { tools: [stock] });
    const { result } = await send(await open(agent), message('椅子はある?'));
    expect(result.artifacts?.map((artifact) => artifact.parts)).toEqual([
      [{ kind: 'data', data: { id: 'c1', name: 'check_stock', args: {} }, metadata: { adk_type: 'function_call' } }],
      [{ kind: 'data', data: { id: 'c1', name: 'check_stock', response: { count: 3 } }, metadata: { adk_type: 'function_response' } }],
      [{ kind: 'text', text: '3 脚あります' }],
    ]);
  });

  test('考えの途中（thought）は、印を付けて返す。答えとは見分けられる（第 37 回から。第 36 回の時点では、送らなかった）', async () => {
    const { agent } = shop([{ content: { role: 'model', parts: [{ text: '考え中', thought: true }, { text: '答え' }] } }]);
    const { result } = await send(await open(agent), message('椅子はある?'));
    expect(result.artifacts?.[0]?.parts).toEqual([
      { kind: 'text', text: '考え中', metadata: { adk_thought: true } },
      { kind: 'text', text: '答え' },
    ]);
  });

  test('同時に来た 2 つの頼みは、別の会話・別の仕事になる', async () => {
    const url = await open(shop([say('1'), say('2')]).agent);
    const [a, b] = await Promise.all([send(url, message('a')), send(url, message('b'))]);
    expect(a.result.id).not.toBe(b.result.id);
    expect(a.result.contextId).not.toBe(b.result.contextId);
  });
});

describe('会話の番号（contextId）と、仕事の番号（taskId）', () => {
  test('contextId を付けると、同じ会話の続きになる。仕事は、新しい', async () => {
    const { model, agent } = shop([say('3 脚あります'), say('注文しました')]);
    const url = await open(agent);
    const first = (await send(url, message('椅子はある?'))).result;
    const second = (await send(url, message('では 2 脚', { messageId: 'm2', contextId: first.contextId }))).result;
    expect(second.contextId).toBe(first.contextId);
    expect(second.id).not.toBe(first.id);
    expect(model.requests[1]?.contents?.map((content) => content.parts?.[0]?.text)).toEqual(['椅子はある?', '3 脚あります', 'では 2 脚']);
  });

  test('contextId を付けないと、前の話を知らない', async () => {
    const { model, agent } = shop([say('3 脚あります'), say('何を?')]);
    const url = await open(agent);
    await send(url, message('椅子はある?'));
    await send(url, message('では 2 脚', { messageId: 'm2' }));
    expect(model.requests[1]?.contents).toHaveLength(1);
  });

  test('会話は、contextId を id にして、A2A_USER_<contextId> の名前でしまわれる', async () => {
    const sessionService = new InMemorySessionService();
    const { agent } = shop([say('はい')]);
    await send(await open(agent, { sessionService }), message('椅子はある?', { contextId: 'ctx-1' }));
    const session = await sessionService.getSession({ appName: 'shop', userId: 'A2A_USER_ctx-1', sessionId: 'ctx-1' });
    expect(session?.events.map((event) => event.author)).toEqual(['user', 'shop']);
  });

  test('終わった仕事には、足せない。知らない仕事も、断る', async () => {
    const url = await open(shop([say('はい')]).agent);
    const { result } = await send(url, message('椅子はある?'));
    expect((await send(url, message('もう 1 つ', { taskId: result.id }))).error).toEqual({
      code: -32600,
      message: `Task ${result.id} is in a terminal state (completed) and cannot be modified.`,
    });
    expect((await send(url, message('続き', { taskId: 'nope' }))).error).toEqual({ code: -32001, message: 'Task not found: nope' });
  });

  test('長く走る道具を呼んだら、input-required で返る。その仕事の番号を付ければ、同じ仕事に足せる', async () => {
    const ask = new LongRunningFunctionTool({ name: 'ask_manager', description: '店長に聞く', execute: () => ({ status: 'pending' }) });
    const url = await open(shop([call('ask_manager'), say('店長に聞いています'), say('まだです')], { tools: [ask] }).agent);
    const first = (await send(url, message('値引きして'))).result;
    expect(first.status.state).toBe('input-required');
    const second = (await send(url, message('どうなった?', { messageId: 'm2', taskId: first.id }))).result;
    expect(second).toMatchObject({ id: first.id, contextId: first.contextId, status: { state: 'completed' } });
    expect(second.history?.map((item) => item.messageId)).toEqual(['m1', 'm2']);
    expect(textsOf(second)).toEqual(['店長に聞いています', 'まだです']);
  });
});

describe('失敗の返り方', () => {
  test('回している途中で投げられたら、仕事が failed になる。HTTP は 200 のまま', async () => {
    const broken = node(() => { throw new Error('倉庫の表が開けない'); }, { name: 'stock' });
    const url = await open(new Workflow({ name: 'desk', edges: [['START', broken]] }));
    const response = await post(url, { jsonrpc: '2.0', id: 1, method: 'message/send', params: { message: message('椅子はある?') } });
    expect(response.status).toBe(200);
    const { result } = (await response.json()) as { result: Task };
    expect(result.status.state).toBe('failed');
    expect(result.status.message?.parts).toEqual([{ kind: 'text', text: 'Agent run failed: 倉庫の表が開けない' }]);
  });

  // モデルが投げたときは、LlmAgent が受け止めて、エラーの出来事にする（第 7 回）。Runner は投げないので、文に Agent run failed は付かない
  test('モデルが投げたら、failed。理由の文は、出来事のもの', async () => {
    const { result } = await send(await open(shop([]).agent), message('椅子はある?'));
    expect(result.status).toMatchObject({ state: 'failed', message: { parts: [{ kind: 'text', text: 'ScriptedLlm: 台本が尽きた（1 回目の呼び出し）' }] } });
  });

  test('モデルがエラーを返したら、failed。理由も載る', async () => {
    const { result } = await send(await open(shop([{ errorCode: '429', errorMessage: '混んでいます' }]).agent), message('椅子はある?'));
    expect(result.status).toMatchObject({ state: 'failed', message: { role: 'agent', parts: [{ kind: 'text', text: '混んでいます' }] } });
  });

  test('失敗しても、サーバーは次の頼みを受ける', async () => {
    const url = await open(shop([{ errorCode: '429' }, say('はい')]).agent);
    expect((await send(url, message('1'))).result.status.state).toBe('failed');
    expect((await send(url, message('2'))).result.status.state).toBe('completed');
  });

  test.each([
    ['JSON でない', '{', 400, -32700],
    ['null', 'null', 200, -32600],
    ['jsonrpc の版が無い', { id: 1, method: 'message/send' }, 200, -32600],
    ['method が無い', { jsonrpc: '2.0', id: 1 }, 200, -32600],
    ['id が形になっていない', { jsonrpc: '2.0', id: {}, method: 'message/send' }, 200, -32600],
    ['知らない用件', { jsonrpc: '2.0', id: 1, method: 'tasks/foo', params: {} }, 200, -32601],
    ['少しずつ返す用件', { jsonrpc: '2.0', id: 1, method: 'message/stream', params: {} }, 200, -32004],
    ['params が無い', { jsonrpc: '2.0', id: 1, method: 'message/send' }, 200, -32602],
    ['messageId が無い', { jsonrpc: '2.0', id: 1, method: 'message/send', params: { message: message('a', { messageId: undefined }) } }, 200, -32602],
    ['parts が空', { jsonrpc: '2.0', id: 1, method: 'message/send', params: { message: message('a', { parts: [] }) } }, 200, -32602],
    ['知らない種類の中身', { jsonrpc: '2.0', id: 1, method: 'message/send', params: { message: message('a', { parts: [{ kind: 'video' }] }) } }, 200, -32602],
    ['データの中身が無い', { jsonrpc: '2.0', id: 1, method: 'message/send', params: { message: message('a', { parts: [{ kind: 'data' }] }) } }, 200, -32602],
    ['ファイルの中身も置き場所も無い', { jsonrpc: '2.0', id: 1, method: 'message/send', params: { message: message('a', { parts: [{ kind: 'file', file: {} }] }) } }, 200, -32602],
  ])('読めない頼みは、モデルを呼ばずに断る: %s', async (_label, body, status, code) => {
    const { model, agent } = shop([say('はい')]);
    const response = await post(await open(agent), body);
    expect(response.status).toBe(status);
    expect(((await response.json()) as { error: { code: number } }).error.code).toBe(code);
    expect(model.requests).toHaveLength(0);
  });

  test('JSON だと名乗らないもの（フォーム・ただの文字）は、415 で断る', async () => {
    const { model, agent } = shop([say('はい')]);
    const url = await open(agent);
    const body = { jsonrpc: '2.0', id: 1, method: 'message/send', params: { message: message('a') } };
    for (const type of ['application/x-www-form-urlencoded', 'text/plain', 'application/jsonx']) {
      expect((await post(url, body, type)).status).toBe(415);
    }
    expect((await post(url, body, 'application/json; charset=utf-8')).status).toBe(200);
    expect(model.requests).toHaveLength(1);
  });
});

describe('動かす係 A2AAgentExecutor（HTTP なし）', () => {
  const requestContext = (more: Partial<RequestContext> = {}): RequestContext => ({
    userMessage: { role: 'user', messageId: 'm1', parts: [{ kind: 'text', text: '椅子はある?' }] },
    taskId: 't1',
    contextId: 'c1',
    ...more,
  });
  const run = async (executor: A2AAgentExecutor, ctx: RequestContext) => {
    const events: A2AEvent[] = [];
    await executor.execute(ctx, { publish: (event) => events.push(event) });
    return events;
  };

  test('知らせの順は、受け付けた → 動いている → できたもの → 終わった', async () => {
    const runner = new InMemoryRunner({ agent: shop([say('はい')]).agent });
    const events = await run(new A2AAgentExecutor({ runner }), requestContext());
    expect(events.map((event) => ('status' in event ? `${event.kind}:${event.status.state}` : event.kind))).toEqual([
      'task:submitted',
      'status-update:working',
      'artifact-update',
      'status-update:completed',
    ]);
    expect(events.map((event) => (event.kind === 'status-update' ? event.final : '-'))).toEqual(['-', false, '-', true]);
  });

  test('続きの仕事なら、受け付けたの知らせは出さない', async () => {
    const task: Task = { kind: 'task', id: 't1', contextId: 'c1', status: { state: 'input-required' } };
    const runner = new InMemoryRunner({ agent: shop([say('はい')]).agent });
    const events = await run(new A2AAgentExecutor({ runner }), requestContext({ task }));
    expect(events[0]?.kind).toBe('status-update');
  });

  test('Runner の作り方を渡してもよい。Runner は 1 つだけ作って、使い回す', async () => {
    const sessionService = new InMemorySessionService();
    const executor = new A2AAgentExecutor({ runner: { appName: 'app', agent: shop([say('1'), say('2')]).agent, sessionService } });
    await run(executor, requestContext());
    await run(executor, requestContext({ taskId: 't2' }));
    const session = await sessionService.getSession({ appName: 'app', userId: 'A2A_USER_c1', sessionId: 'c1' });
    expect(session?.events).toHaveLength(4);
  });

  test('ふつうに Runner を回したときと、会話に残るものは同じ', async () => {
    const direct = new InMemoryRunner({ agent: shop([say('はい')]).agent });
    const { id } = await direct.sessionService.createSession({ appName: direct.appName, userId: 'u' });
    for await (const _ of direct.runAsync({ userId: 'u', sessionId: id, newMessage: { role: 'user', parts: [{ text: '椅子はある?' }] } }));
    const remote = new InMemoryRunner({ agent: shop([say('はい')]).agent });
    await run(new A2AAgentExecutor({ runner: remote }), requestContext());

    const contents = async (runner: Runner, userId: string, sessionId: string) =>
      (await runner.sessionService.getSession({ appName: runner.appName, userId, sessionId }))?.events.map((event) => event.content);
    expect(await contents(remote, 'A2A_USER_c1', 'c1')).toEqual(await contents(direct, 'u', id));
  });

  test('箱には、会話と、届いた頼みの両方が入る', () => {
    const session = createSession({ id: 'c1', appName: 'shop', userId: 'u', state: { a: 1 } });
    const userContent = { role: 'user', parts: [{ text: 'x' }] };
    const ctx = requestContext();
    expect(createExecutorContext({ session, userContent, requestContext: ctx })).toEqual({
      userId: 'u',
      sessionId: 'c1',
      appName: 'shop',
      readonlyState: { a: 1 },
      events: [],
      userContent,
      requestContext: ctx,
    });
  });
});

describe('受付（本物では @a2a-js/sdk）', () => {
  test('知らせを 1 つも出さずに終わったら、内部のエラーにする', async () => {
    const handler = new JsonRpcTransportHandler(new DefaultRequestHandler(new InMemoryTaskStore(), { execute: async () => {} }));
    const response = await handler.handle(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'message/send', params: { message: message('a') } }));
    expect(response).toMatchObject({ id: 1, error: { code: -32603 } } satisfies Partial<JSONRPCResponse> | object);
  });

  test('しまった仕事は写し。あとから書き換えても、変わらない', async () => {
    const store = new InMemoryTaskStore();
    const task: Task = { kind: 'task', id: 't1', contextId: 'c1', status: { state: 'working' } };
    await store.save(task);
    task.status.state = 'failed';
    expect((await store.load('t1'))?.status.state).toBe('working');
    expect(await store.load('t2')).toBeUndefined();
  });
});
