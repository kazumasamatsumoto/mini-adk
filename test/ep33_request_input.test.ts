import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import {
  BasePlugin,
  DEFAULT_ROUTE,
  FunctionNode,
  InMemoryRunner,
  JoinNode,
  LlmAgent,
  REQUEST_INPUT_FUNCTION_CALL_NAME,
  RequestInput,
  ScriptedLlm,
  Workflow,
  createEvent,
  createRequestInputResponse,
  createSession,
  getContents,
  getRequestInputInterruptIds,
  hasRequestInputFunctionCall,
  isRequestInput,
  node,
} from '../src/index.ts';
import type { Content, EdgeItem, Event, LlmResponse, NodeContext, Part } from '../src/index.ts';
import { createRequestInputEvent, interruptResponseMismatch, responseSchemasByInterruptId } from '../src/workflow/utils/hitl_utils.ts';
import { resolvedInterruptResponses, unwrapResponse } from '../src/workflow/utils/rehydration_utils.ts';

// 第 33 回「ワークフローに人の確認を挟む」。
// 本物は adk-js/core/src/workflow/request_input.ts・utils/hitl_utils.ts・utils/rehydration_utils.ts（返事を読む所）・workflow.ts（475〜503 行）・
// run_node_as_invocation.ts・runner/runner.ts（465〜492・1162〜1171 行）。
// 確かめる中身は、本物のテスト core/test/workflow/hitl_test.ts・hitl_flow_test.ts・resume_test.ts・rehydration_scope_test.ts・run_node_as_invocation_test.ts の
// 同じ場合に合わせた（認証・dynamicEntry・ただの文章での返事は、まだ無い。終わったノードを飛ばす所は、第 34 回のテストで確かめる）。

const text = (t: string): Content => ({ role: 'user', parts: [{ text: t }] });
const reply = (...parts: Part[]): Content => ({ role: 'user', parts });

/** 1 つの会話で、何回かやり取りする */
async function chat(edges: EdgeItem[], plugins: BasePlugin[] = []) {
  const runner = new InMemoryRunner({ agent: new Workflow({ name: 'wf', edges }), plugins });
  const session = await runner.sessionService.createSession({ appName: runner.appName, userId: 'u1' });
  const send = async (newMessage: Content): Promise<Event[]> => {
    const events: Event[] = [];
    for await (const event of runner.runAsync({ userId: 'u1', sessionId: session.id, newMessage })) {
      events.push(event);
    }
    return events;
  };
  const stored = async () => (await runner.sessionService.getSession({ appName: runner.appName, userId: 'u1', sessionId: session.id }))!.events;
  return { runner, session, send, stored };
}
const asked = (events: Event[]) => events.flatMap(getRequestInputInterruptIds);
const outputs = (events: Event[]) => events.flatMap((event) => (event.output === undefined ? [] : [event.output]));

describe('RequestInput', () => {
  test('id を省けば作る。渡せば、そのまま', () => {
    expect(new RequestInput().interruptId).toMatch(/^[0-9a-f-]{36}$/);
    expect(new RequestInput().interruptId).not.toBe(new RequestInput().interruptId);
    const schema = z.string();
    expect(new RequestInput({ interruptId: 'i1', message: 'm', payload: { a: 1 }, responseSchema: schema })).toMatchObject({
      interruptId: 'i1',
      message: 'm',
      payload: { a: 1 },
      responseSchema: schema,
    });
  });

  test('見分ける。似た形のものは、違う', () => {
    expect(isRequestInput(new RequestInput())).toBe(true);
    for (const value of [null, undefined, 'x', {}, { interruptId: 'i1' }]) {
      expect(isRequestInput(value)).toBe(false);
    }
  });
});

describe('頼みと返事を、出来事の形にする', () => {
  test('頼みは adk_request_input の関数呼び出し。id に「長く走る」の印が付く', () => {
    const event = createRequestInputEvent(new RequestInput({ interruptId: 'i1', message: 'よい？', payload: { a: 1 } }));
    expect(event.content).toEqual({
      role: 'model',
      parts: [
        {
          functionCall: {
            name: REQUEST_INPUT_FUNCTION_CALL_NAME,
            id: 'i1',
            args: { interruptId: 'i1', payload: { a: 1 }, message: 'よい？', response_schema: null },
          },
        },
      ],
    });
    expect(event.longRunningToolIds).toEqual(['i1']);
    expect(hasRequestInputFunctionCall(event)).toBe(true);
    expect(getRequestInputInterruptIds(event)).toEqual(['i1']);
    expect(hasRequestInputFunctionCall(createEvent({ content: text('x') }))).toBe(false);
  });

  test('返事の形は、JSON Schema にして response_schema に入る。あとから id で引ける', () => {
    const event = createRequestInputEvent(new RequestInput({ interruptId: 'i1', responseSchema: z.object({ ok: z.boolean() }) }));
    expect(responseSchemasByInterruptId([event]).get('i1')).toMatchObject({ type: 'object', properties: { ok: { type: 'boolean' } } });
    expect(responseSchemasByInterruptId([createRequestInputEvent(new RequestInput({ interruptId: 'i2' }))]).size).toBe(0);
  });

  test('返事は、同じ id の関数の返事', () => {
    expect(createRequestInputResponse('i1', { result: 'yes' })).toEqual({
      functionResponse: { id: 'i1', name: REQUEST_INPUT_FUNCTION_CALL_NAME, response: { result: 'yes' } },
    });
  });
});

describe('返事を確かめる・包みを外す', () => {
  const schema = z.toJSONSchema(z.object({ ok: z.boolean() }));

  test('オブジェクトの返事だけ、形を確かめる。文字・形の指定なし・読めない形なら、通す', () => {
    expect(interruptResponseMismatch('i1', { ok: true }, schema)).toBeUndefined();
    expect(interruptResponseMismatch('i1', { response: 'yes' }, schema)).toMatch(/interrupt 'i1' does not match.*still waiting/s);
    expect(interruptResponseMismatch('i1', 'yes', schema)).toBeUndefined();
    expect(interruptResponseMismatch('i1', { a: 1 }, undefined)).toBeUndefined();
    expect(interruptResponseMismatch('i1', { a: 1 }, { type: 'nonsense' })).toBeUndefined();
  });

  test('{ result } の包みを外す。JSON の文字なら読む', () => {
    expect(unwrapResponse({ result: 'approve' })).toBe('approve');
    expect(unwrapResponse({ result: '{"ok":true}' })).toEqual({ ok: true });
    expect(unwrapResponse({ result: '42' })).toBe(42);
    expect(unwrapResponse({ result: true })).toBe(true);
    expect(unwrapResponse({ ok: true })).toEqual({ ok: true });
    expect(unwrapResponse({ result: 1, more: 2 })).toEqual({ result: 1, more: 2 });
  });

  test('文字を頼んでいたなら、文字のまま', () => {
    expect(unwrapResponse({ result: '42' }, { type: 'string' })).toBe('42');
    expect(unwrapResponse({ result: '42' }, { type: ['string', 'null'] })).toBe('42');
    expect(unwrapResponse({ result: '42' }, { anyOf: [{ type: 'number' }, { type: 'string' }] })).toBe('42');
    expect(unwrapResponse({ result: '42' }, { type: 'number' })).toBe(42);
  });
});

describe('出来事から、返事を読む（resolvedInterruptResponses）', () => {
  const ask = (id: string, responseSchema?: z.ZodType) => ({ ...createRequestInputEvent(new RequestInput({ interruptId: id, responseSchema })), author: 'ask' });
  const answer = (id: string, response: Record<string, unknown>) => createEvent({ author: 'user', content: reply(createRequestInputResponse(id, response)) });

  test('返事のある頼みだけが入る', () => {
    expect([...resolvedInterruptResponses([ask('i1'), ask('i2'), answer('i1', { result: 'yes' })])]).toEqual([['i1', 'yes']]);
  });

  test('知らない id・もう済んだ頼みへの返事は、投げる', () => {
    expect(() => resolvedInterruptResponses([ask('i1'), answer('zz', { result: 1 })])).toThrow(/'zz', which this run did not raise/);
    expect(() => resolvedInterruptResponses([ask('i1'), answer('i1', { result: 1 }), answer('i1', { result: 2 })])).toThrow(/already been answered/);
  });

  test('形の違う返事は、届いた番だけ投げる。頼みは待ったままで、直した返事が入る', () => {
    const events = [ask('i1', z.object({ ok: z.boolean() })), answer('i1', { response: 'yes' })];
    expect(() => resolvedInterruptResponses(events)).toThrow(/does not match/);
    expect(resolvedInterruptResponses([...events, createEvent({ author: 'user', content: text('ねえ') })]).size).toBe(0);
    expect(resolvedInterruptResponses([...events, answer('i1', { ok: true })]).get('i1')).toEqual({ ok: true });
  });

  test('同じ id で聞き直したら、2 つ目の返事が入る。ふつうの道具の返事は、投げない', () => {
    expect(resolvedInterruptResponses([ask('i1'), answer('i1', { result: 1 }), ask('i1'), answer('i1', { result: 2 })]).get('i1')).toBe(2);
    const toolAnswer = createEvent({ author: 'user', content: reply({ functionResponse: { id: 't1', name: 'tool', response: {} } }) });
    expect(resolvedInterruptResponses([toolAnswer]).size).toBe(0);
  });
});

describe('止まる', () => {
  test('頼みを出したノードで止まり、次のノードは動かない。頼みは Session に残る', async () => {
    const ran: string[] = [];
    const { send, stored } = await chat([
      [
        'START',
        node((_ctx, q: string) => (ran.push('quote'), `${q}の見積もり`), { name: 'quote' }),
        node((_ctx, quote) => (ran.push('ask'), new RequestInput({ interruptId: 'i1', payload: quote })), { name: 'ask' }),
        node(() => void ran.push('after'), { name: 'after' }),
      ],
    ]);
    const events = await send(text('椅子'));
    expect(ran).toEqual(['quote', 'ask']);
    expect(asked(events)).toEqual(['i1']);
    expect(outputs(events)).toEqual(['椅子の見積もり']);
    const request = (await stored()).at(-1)!;
    expect(request).toMatchObject({ author: 'ask', longRunningToolIds: ['i1'], nodeInfo: { path: 'wf.ask' } });
    expect(request.invocationId).toBe(events[0]!.invocationId);
  });

  test('yield で出しても、同じ。出力があっても、待ちが勝つ', async () => {
    const ran: string[] = [];
    async function* ask() {
      yield '途中の出力';
      yield new RequestInput({ interruptId: 'i1' });
    }
    const { send } = await chat([['START', node(ask), node(() => void ran.push('after'), { name: 'after' })]]);
    expect(asked(await send(text('x')))).toEqual(['i1']);
    expect(ran).toEqual([]);
  });

  test('並んだ隣のノードは、最後まで動く。合流は、待つ', async () => {
    const ran: string[] = [];
    const join = new JoinNode({ name: 'join' });
    const ask = node(() => new RequestInput({ interruptId: 'i1' }), { name: 'ask' });
    const other = node(() => (ran.push('other'), 'B'), { name: 'other' });
    const { send } = await chat([['START', [ask, other], join, node((_ctx, all) => all, { name: 'all' })]]);
    await send(text('x'));
    expect(ran).toEqual(['other']);
    expect(outputs(await send(reply(createRequestInputResponse('i1', { result: 'A' })))).at(-1)).toEqual({ ask: 'A', other: 'B' });
  });
});

describe('返事で進む', () => {
  test('返事が、頼んだノードの出力になる。中身は、もう 1 回動かない', async () => {
    const ran: string[] = [];
    const ask = node((_ctx, q) => (ran.push(`ask ${q}`), new RequestInput({ message: 'よい？' })), { name: 'ask' });
    const after = node((_ctx, answer) => `返事は ${answer}`, { name: 'after' });
    const { send, stored } = await chat([['START', ask, after]]);
    const [id] = asked(await send(text('椅子')));
    const events = await send(reply(createRequestInputResponse(id!, { result: 'はい' })));
    expect(outputs(events)).toEqual(['返事は はい']);
    expect(ran).toEqual(['ask 椅子']);
    // 返事の番も、同じ実行の id
    expect(new Set((await stored()).map((event) => event.invocationId)).size).toBe(1);
  });

  test('返事を、次のノードが札にして、道を選ぶ', async () => {
    const edges = (): EdgeItem[] => {
      const ask = node(() => new RequestInput({ interruptId: 'i1' }), { name: 'ask' });
      const decide = node((_ctx, ok) => createEvent({ route: ok === true }), { name: 'decide' });
      const order = node(() => '注文した', { name: 'order' });
      const cancel = node(() => 'やめた', { name: 'cancel' });
      return [['START', ask, decide, { true: order, [DEFAULT_ROUTE]: cancel }]];
    };
    for (const [answer, expected] of [[true, '注文した'], [false, 'やめた']] as const) {
      const { send } = await chat(edges());
      await send(text('x'));
      expect(outputs(await send(reply(createRequestInputResponse('i1', { result: answer })))).at(-1)).toBe(expected);
    }
  });

  test('前のノードは、続きでは、もう動かない（第 34 回から。第 33 回の時点では、START からもう 1 回動いていた）', async () => {
    const inputs: unknown[] = [];
    const quote = node((_ctx, q) => (inputs.push(q), 1), { name: 'quote' });
    const { send } = await chat([['START', quote, node(() => new RequestInput({ interruptId: 'i1' }), { name: 'ask' })]]);
    await send(text('椅子'));
    await send(reply(createRequestInputResponse('i1', { result: 'ok' })));
    expect(inputs).toEqual(['椅子']);
  });

  test('rerunOnResume なら、中身がもう 1 回動き、ctx.resumeInputs から返事を読む', async () => {
    const seen: unknown[] = [];
    const review = node(
      (ctx: NodeContext, input) => {
        const answer = ctx.resumeInputs['r1'];
        seen.push(answer);
        return answer === undefined ? new RequestInput({ interruptId: 'r1' }) : `${input}|${answer}`;
      },
      { name: 'review', rerunOnResume: true },
    );
    const { send } = await chat([['START', review]]);
    await send(text('下書き'));
    expect(outputs(await send(reply(createRequestInputResponse('r1', { result: 'ok' })))).at(-1)).toBe('下書き|ok');
    expect(seen).toEqual([undefined, 'ok']);
  });

  test('rerunOnResume の既定: 関数は false、Workflow と LlmAgent は true', () => {
    expect(new FunctionNode('f', () => 1).rerunOnResume).toBe(false);
    expect(new Workflow({ name: 'w', edges: [['START', new FunctionNode('f', () => 1)]] }).rerunOnResume).toBe(true);
    expect(new LlmAgent({ name: 'a', model: new ScriptedLlm({ responses: [] }) }).rerunOnResume).toBe(true);
  });

  test('2 か所で聞けば、2 回止まり、それぞれの返事が、それぞれの出力になる', async () => {
    const ask1 = node(() => new RequestInput(), { name: 'ask1' });
    const ask2 = node((_ctx, first) => new RequestInput({ payload: first }), { name: 'ask2' });
    const { send } = await chat([['START', ask1, ask2, node((_ctx, second) => `2 つ目は ${second}`, { name: 'end' })]]);
    const [id1] = asked(await send(text('x')));
    const turn2 = await send(reply(createRequestInputResponse(id1!, { result: 'A' })));
    const [id2] = asked(turn2);
    expect(turn2[0]!.content!.parts![0]!.functionCall!.args!['payload']).toBe('A');
    expect(outputs(await send(reply(createRequestInputResponse(id2!, { result: 'B' }))))).toEqual(['2 つ目は B']);
  });

  test('輪で同じノードが 2 回聞いたら、返事は、聞いた順に使う', async () => {
    const drafts: unknown[] = [];
    const draft = node((_ctx, input) => (drafts.push(input), `下書き${drafts.length}`), { name: 'draft' });
    const ask = node(() => new RequestInput(), { name: 'ask' });
    const decide = node((_ctx, answer) => createEvent({ output: answer, route: answer === 'ok' ? 'ok' : 'again' }), { name: 'decide' });
    const { send } = await chat([['START', draft, ask, decide, { again: draft, ok: node((_ctx, a) => `送る ${a}`, { name: 'done' }) }]]);
    const [id1] = asked(await send(text('x')));
    const turn2 = await send(reply(createRequestInputResponse(id1!, { result: '短く' })));
    const [id2] = asked(turn2);
    expect(id2).not.toBe(id1);
    expect(drafts.at(-1)).toBe('短く');
    expect(outputs(await send(reply(createRequestInputResponse(id2!, { result: 'ok' })))).at(-1)).toBe('送る ok');
  });

  test('2 人に並べて聞き、1 人だけ答えたら、もう 1 人にもう一度聞く。全部そろえば、合流する', async () => {
    const join = new JoinNode({ name: 'join' });
    const askA = node(() => new RequestInput(), { name: 'askA' });
    const askB = node(() => new RequestInput(), { name: 'askB' });
    const { send } = await chat([['START', [askA, askB], join, node((_ctx, all) => all, { name: 'all' })]]);
    const [idA] = asked(await send(text('x')));
    const turn2 = await send(reply(createRequestInputResponse(idA!, { result: 'A' })));
    expect(turn2.map((event) => event.author)).toEqual(['askB']);
    expect(outputs(await send(reply(createRequestInputResponse(asked(turn2)[0]!, { result: 'B' })))).at(-1)).toEqual({ askA: 'A', askB: 'B' });
  });

  test('中の Workflow で聞いても、外も止まり、返事で両方が進む', async () => {
    const inner = new Workflow({
      name: 'inner',
      edges: [['START', node(() => new RequestInput({ interruptId: 'i1' }), { name: 'ask' }), node((_ctx, a) => `中 ${a}`, { name: 'tail' })]],
    });
    const { send } = await chat([['START', inner, node((_ctx, a) => `外 ${a}`, { name: 'after' })]]);
    expect(outputs(await send(text('x')))).toEqual([]);
    expect(outputs(await send(reply(createRequestInputResponse('i1', { result: 'ok' })))).at(-1)).toBe('外 中 ok');
  });
});

describe('返事の決まり', () => {
  const edges = (): EdgeItem[] => [
    [
      'START',
      node(() => new RequestInput({ interruptId: 'i1', responseSchema: z.object({ approved: z.boolean() }) }), { name: 'ask' }),
      node((_ctx, answer) => answer, { name: 'end' }),
    ],
  ];

  test('形の違う返事は、投げる。頼みは生きていて、直した返事で進む', async () => {
    const { send } = await chat(edges());
    await send(text('x'));
    await expect(send(reply(createRequestInputResponse('i1', { response: 'はい' })))).rejects.toThrow(/does not match the responseSchema/);
    expect(outputs(await send(reply(createRequestInputResponse('i1', { approved: true })))).at(-1)).toEqual({ approved: true });
  });

  test('知らない id への返事・済んだ頼みへの 2 つ目の返事は、投げる', async () => {
    const { send } = await chat(edges());
    await send(text('x'));
    await expect(send(reply(createRequestInputResponse('zz', { result: 1 })))).rejects.toThrow(/Function call not found.*zz/);
    await send(reply(createRequestInputResponse('i1', { approved: true })));
    await expect(send(reply(createRequestInputResponse('i1', { approved: false })))).rejects.toThrow(/already been answered/);
  });

  test('終わった後の新しい質問は、新しい実行。前の返事は使わず、また聞く', async () => {
    const { send, stored } = await chat(edges());
    await send(text('x'));
    await send(reply(createRequestInputResponse('i1', { approved: true })));
    expect(asked(await send(text('y')))).toEqual(['i1']);
    expect(new Set((await stored()).map((event) => event.invocationId)).size).toBe(2);
  });
});

describe('Runner に、ワークフローをじかに渡す', () => {
  test('質問の文字が、はじめのノードの入力になる。出力は 1 回だけ流れる', async () => {
    const { send } = await chat([['START', node((_ctx, q) => `${q}!`, { name: 'n' })]]);
    expect(outputs(await send(text('hi')))).toEqual(['hi!']);
  });

  test('プラグインも効く。newMessage が無ければ投げる', async () => {
    const seen: string[] = [];
    class Spy extends BasePlugin {
      override async onEventCallback({ event }: { event: Event }) {
        seen.push(event.author!);
        return undefined;
      }
    }
    const { send, runner, session } = await chat([['START', node(() => 1, { name: 'n' })]], [new Spy('spy')]);
    await send(text('x'));
    expect(seen).toEqual(['n']);
    await expect(runner.runAsync({ userId: 'u1', sessionId: session.id, invocationId: 'e-1' }).next()).rejects.toThrow(/requires a newMessage/);
  });

  test('ノードの失敗は、投げられて届く', async () => {
    const { send } = await chat([['START', node(() => { throw new Error('壊れた'); }, { name: 'n' })]]);
    await expect(send(text('x'))).rejects.toThrow('壊れた');
  });
});

describe('モデルには、頼みと返事を見せない', () => {
  test('会話を組み直すとき、adk_request_input の呼び出しと返事を外す', () => {
    const session = createSession({ id: 's', appName: 'a' });
    session.events.push(
      createEvent({ author: 'user', content: text('椅子') }),
      { ...createRequestInputEvent(new RequestInput({ interruptId: 'i1' })), author: 'ask' },
      createEvent({ author: 'user', content: reply(createRequestInputResponse('i1', { result: 'ok' })) }),
    );
    expect(getContents(session.events, 'writer')).toEqual([text('椅子')]);
  });

  test('返事の次がエージェントなら、返事は user の発言として届く', async () => {
    const say: LlmResponse = { content: { role: 'model', parts: [{ text: '承知しました' }] } };
    const model = new ScriptedLlm({ responses: [say] });
    const { send } = await chat([['START', node(() => new RequestInput({ interruptId: 'i1' }), { name: 'ask' }), new LlmAgent({ name: 'writer', model })]]);
    await send(text('x'));
    const events = await send(reply(createRequestInputResponse('i1', { result: '短く' })));
    expect(outputs(events)).toEqual(['承知しました']);
    expect(model.requests[0]!.contents).toEqual([text('短く')]);
  });
});
