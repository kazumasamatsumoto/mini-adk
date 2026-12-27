import { describe, expect, test } from 'vitest';
import {
  FunctionNode,
  InMemoryRunner,
  JoinNode,
  LlmAgent,
  ParallelWorker,
  RequestInput,
  ScriptedLlm,
  Workflow,
  createEvent,
  createNodeState,
  createRequestInputResponse,
  getRequestInputInterruptIds,
  node,
  reconstructNodeRuns,
} from '../src/index.ts';
import type { Content, EdgeItem, Event, NodeContext, RehydratedNode, RetryConfig } from '../src/index.ts';
import { normalizeRetryExceptions, prepareRetryConfig } from '../src/workflow/retry_config.ts';
import { isFastForwardable, makeFastForwardResult } from '../src/workflow/utils/rehydration_utils.ts';
import { errorNames, getRetryDelaySeconds, shouldRetryNode } from '../src/workflow/utils/retry_utils.ts';

// 第 34 回「止まった所から戻す」。
// 本物は adk-js/core/src/workflow/utils/rehydration_utils.ts・retry_config.ts・utils/retry_utils.ts・workflow.ts（235〜249・458〜527 行）・node_runner.ts（238〜286・443〜450・571〜587・636〜652 行）。
// 確かめる中身は、本物のテスト core/test/workflow/resume_test.ts・resume_loopback_test.ts・rehydration_scope_test.ts・foundations_test.ts・node_execution_test.ts・
// workflow_advanced_test.ts・workflow_graph_utils_test.ts の同じ場合に合わせた（失敗の出来事・ctx.runNode の子の失敗・dynamicEntry は無い）。

const text = (t: string): Content => ({ role: 'user', parts: [{ text: t }] });
const answer = (id: string, value: unknown): Content => ({ role: 'user', parts: [createRequestInputResponse(id, { result: value })] });

/** 1 つの会話で、何回かやり取りする */
async function chat(edges: EdgeItem[]) {
  const runner = new InMemoryRunner({ agent: new Workflow({ name: 'wf', edges }) });
  const key = { appName: runner.appName, userId: 'u1' };
  const { id: sessionId } = await runner.sessionService.createSession(key);
  const send = async (newMessage: Content): Promise<Event[]> => {
    const events: Event[] = [];
    for await (const event of runner.runAsync({ userId: 'u1', sessionId, newMessage })) {
      events.push(event);
      if (events.length > 40) {
        throw new Error('終わらない');
      }
    }
    return events;
  };
  const stored = async () => (await runner.sessionService.getSession({ ...key, sessionId }))!.events;
  return { send, stored };
}
const asked = (events: Event[]) => events.flatMap(getRequestInputInterruptIds);
const outputs = (events: Event[]) => events.flatMap((event) => (event.output === undefined ? [] : [event.output]));
const ask = (name: string, interruptId?: string) => node(() => new RequestInput({ interruptId }), { name });
const FAST: RetryConfig = { initialDelay: 0.001, jitter: 0 };

describe('出来事から、控えを組み立て直す（reconstructNodeRuns）', () => {
  const at = (runPath: string, rest: Partial<Event> = {}) => ({ ...createEvent({ author: 'n', nodeInfo: { runPath } }), ...rest });
  const waiting = (runPath: string, id: string, input?: unknown) => {
    const event = at(runPath, { longRunningToolIds: [id] });
    event.actions.agentState = { input };
    return event;
  };
  const replied = (id: string, value: unknown) => createEvent({ author: 'user', content: answer(id, value) });

  test('出力・札・枝・頼みを、ノードごとに控える', () => {
    const nodes = reconstructNodeRuns([at('wf@1.a@1', { output: 'A', branch: 'a@1' }), at('wf@1.r@1', { route: 'yes' }), waiting('wf@1.gate@1', 'g1', { n: 1 })], 'wf@1');
    expect([...nodes.keys()]).toEqual(['a@1', 'r@1', 'gate@1']);
    expect(nodes.get('a@1')).toMatchObject({ output: 'A', branch: 'a@1' });
    expect(nodes.get('r@1')).toMatchObject({ route: 'yes' });
    expect(nodes.get('gate@1')).toMatchObject({ input: { n: 1 }, interruptIds: new Set(['g1']), resolvedResponses: new Map() });
    expect([...nodes.values()].map(isFastForwardable)).toEqual([true, true, false]);
  });

  test('返事は、頼んだノードの控えに入る', () => {
    const nodes = reconstructNodeRuns([waiting('wf@1.gate@1', 'g1'), replied('g1', 'ok')], 'wf@1');
    expect(nodes.get('gate@1')!.resolvedResponses).toEqual(new Map([['g1', 'ok']]));
    expect(isFastForwardable(nodes.get('gate@1')!)).toBe(false);
  });

  test('すぐ下のノードだけ。中の Workflow の、同じ名前のノードとは混ざらない', () => {
    const events = [at('wf@1.p@1', { output: '外' }), at('wf@1.inner@1.p@1', { output: '中' }), at('wfx@1.p@1', { output: '別' })];
    expect([...reconstructNodeRuns(events, 'wf@1')].map(([key, { output }]) => [key, output])).toEqual([['p@1', '外']]);
    expect([...reconstructNodeRuns(events, 'wf@1.inner@1')].map(([key, { output }]) => [key, output])).toEqual([['p@1', '中']]);
  });

  test('何回目かで、分かれる。1 回の中で出力が 2 つあれば、後の方', () => {
    const nodes = reconstructNodeRuns([at('wf@1.d@1', { output: 1 }), at('wf@1.d@1', { output: 2 }), at('wf@1.d@2', { output: 3 })], 'wf@1');
    expect([...nodes].map(([key, { output }]) => [key, output])).toEqual([['d@1', 2], ['d@2', 3]]);
  });

  test('返事の後で動かし直したら、控えは、動かし直した方に替わる', () => {
    const nodes = reconstructNodeRuns([waiting('wf@1.gate@1', 'g1'), replied('g1', 'ok'), at('wf@1.gate@1', { output: '決めた' })], 'wf@1');
    expect(nodes.get('gate@1')).toMatchObject({ output: '決めた', interruptIds: new Set() });
    expect(isFastForwardable(nodes.get('gate@1')!)).toBe(true);
  });

  test('聞き直した後でも、はじめの頼みに答えられる', () => {
    const events = [waiting('wf@1.a@1', 'a1'), waiting('wf@1.b@1', 'b1'), replied('a1', 'A'), waiting('wf@1.b@1', 'b2'), replied('b1', 'B')];
    expect(reconstructNodeRuns(events, 'wf@1').get('b@1')).toMatchObject({ interruptIds: new Set(['b1']), resolvedResponses: new Map([['b1', 'B']]) });
  });

  test('控えの結果は、終わったノードと同じ形。枝が無ければ、親の枝', () => {
    const empty = { interruptIds: new Set<string>(), resolvedResponses: new Map<string, unknown>() };
    const parent = { branch: 'main' } as NodeContext;
    expect(makeFastForwardResult(parent, { ...empty, output: 1, branch: 'b' })).toEqual({ output: 1, route: undefined, branch: 'b', interruptIds: [] });
    expect(makeFastForwardResult(parent, { ...empty, route: 'x' } as RehydratedNode)).toEqual({ output: undefined, route: 'x', branch: 'main', interruptIds: [] });
  });
});

describe('続きの番では、終わったノードを動かさない', () => {
  test('前の出力が、そのまま使われる。出来事も、もう 1 回は流れない', async () => {
    const ran: string[] = [];
    const a = node((_ctx, q) => (ran.push('a'), `A(${q})`), { name: 'a' });
    const gate = node((ctx: NodeContext, input) => (ran.push(`gate ${input}`), ctx.resumeInputs['g1'] === undefined ? new RequestInput({ interruptId: 'g1' }) : `${input}|${ctx.resumeInputs['g1']}`), { name: 'gate', rerunOnResume: true });
    const c = node((_ctx, input) => `C(${input})`, { name: 'c' });
    const { send } = await chat([['START', a, gate, c]]);
    await send(text('x'));
    const turn2 = await send(answer('g1', 'ok'));
    expect(ran).toEqual(['a', 'gate A(x)', 'gate A(x)']);
    expect(outputs(turn2)).toEqual(['A(x)|ok', 'C(A(x)|ok)']);
  });

  test('札だけを出したノードも、動かさない。同じ道をたどる', async () => {
    let decided = 0;
    const decide = node(() => (decided++, createEvent({ route: 'big' })), { name: 'decide' });
    const small = node(() => '小', { name: 'small' });
    const gate = ask('gate', 'g1');
    const { send } = await chat([['START', decide, { big: gate, small }], [gate, node((_ctx, v) => v, { name: 'end' })]]);
    await send(text('x'));
    expect(outputs(await send(answer('g1', 'ok')))).toEqual(['ok']);
    expect(decided).toBe(1);
  });

  test('3 回に分けても、どのノードも 1 回ずつ', async () => {
    const ran: string[] = [];
    const step = (name: string) => node((_ctx, input) => (ran.push(name), `${name}<${input}`), { name });
    const { send } = await chat([['START', step('a'), ask('ask1', 'i1'), step('b'), ask('ask2', 'i2'), step('c')]]);
    await send(text('x'));
    await send(answer('i1', 'はい'));
    expect(outputs(await send(answer('i2', 'どうぞ')))).toEqual(['c<どうぞ']);
    expect(ran).toEqual(['a', 'b', 'c']);
  });

  test('自分で返事を読むノードも、終わった後は動かない', async () => {
    let ran = 0;
    const review = node((ctx: NodeContext) => (ran++, ctx.resumeInputs['r1'] === undefined ? new RequestInput({ interruptId: 'r1' }) : '決めた'), { name: 'review', rerunOnResume: true });
    const { send } = await chat([['START', review, ask('next', 'i2'), node((_ctx, v) => v, { name: 'end' })]]);
    await send(text('x'));
    await send(answer('r1', 'ok'));
    expect(ran).toBe(2);
    expect(outputs(await send(answer('i2', '終わり')))).toEqual(['終わり']);
    expect(ran).toBe(2);
  });

  test('待っていたノードは、はじめの入力で動く。返事は、入力にならない', async () => {
    const inputs: unknown[] = [];
    const review = node((ctx: NodeContext, input) => (inputs.push(input), ctx.resumeInputs['r1'] === undefined ? new RequestInput({ interruptId: 'r1' }) : 'ok'), { name: 'review', rerunOnResume: true });
    const { send, stored } = await chat([['START', review]]);
    await send(text('下書き'));
    expect((await stored()).at(-1)!.actions.agentState).toEqual({ input: '下書き' });
    await send(answer('r1', 'ok'));
    expect(inputs).toEqual(['下書き', '下書き']);
  });

  test('何も出さないノードは、控えが無いので、続きのたびに動く', async () => {
    const ran: string[] = [];
    const quiet = node(() => void ran.push('quiet'), { name: 'quiet' });
    const says = node(() => (ran.push('says'), '済み'), { name: 'says' });
    const { send } = await chat([['START', quiet, says, ask('ask', 'i1')]]);
    await send(text('x'));
    await send(answer('i1', 'ok'));
    expect(ran).toEqual(['quiet', 'says', 'quiet']);
  });

  test('途中で出力してから聞いたノードは、返事の方が出力になる', async () => {
    async function* chatty() {
      yield '途中';
      yield new RequestInput({ interruptId: 'i1' });
    }
    const { send } = await chat([['START', node(chatty), node((_ctx, v) => `受け取り ${v}`, { name: 'end' })]]);
    await send(text('x'));
    expect(outputs(await send(answer('i1', '返事')))).toEqual(['受け取り 返事']);
  });

  test('並んだノードと合流: 終わった方は動かず、出力は合流に届く', async () => {
    let ran = 0;
    const other = node(() => (ran++, 'B'), { name: 'other' });
    const { send } = await chat([['START', [ask('ask', 'i1'), other], new JoinNode({ name: 'join' }), node((_ctx, all) => all, { name: 'all' })]]);
    await send(text('x'));
    expect(outputs(await send(answer('i1', 'A'))).at(-1)).toEqual({ ask: 'A', other: 'B' });
    expect(ran).toBe(1);
  });

  test('エージェントのノードも、動かさない。モデルは、もう 1 回呼ばれない', async () => {
    const model = new ScriptedLlm({ responses: [{ content: { role: 'model', parts: [{ text: '下書き' }] } }] });
    const { send } = await chat([['START', new LlmAgent({ name: 'writer', model }), ask('ask', 'i1'), node((_ctx, v) => v, { name: 'end' })]]);
    await send(text('x'));
    await send(answer('i1', 'ok'));
    expect(model.requests).toHaveLength(1);
  });

  test('新しい質問は、新しい実行。前の結果は使わない', async () => {
    const inputs: unknown[] = [];
    const { send } = await chat([['START', node((_ctx, q) => (inputs.push(q), 1), { name: 'a' }), ask('ask', 'i1'), node(() => 'end', { name: 'end' })]]);
    await send(text('x'));
    await send(answer('i1', 'ok'));
    await send(text('y'));
    expect(inputs).toEqual(['x', 'y']);
  });
});

describe('輪: 同じノードが何回も動くとき', () => {
  test('書き直しを頼まれたら動く。前の番の分は、動かない', async () => {
    let drafts = 0;
    const draft = node(() => `下書き${++drafts}`, { name: 'draft' });
    const decide = node((_ctx, reply) => createEvent({ route: reply === 'ok' ? 'ok' : 'again' }), { name: 'decide' });
    const { send } = await chat([['START', draft, ask('ask'), decide, { again: draft, ok: node(() => '送った', { name: 'send' }) }]]);
    const [id1] = asked(await send(text('x')));
    const [id2] = asked(await send(answer(id1!, '短く')));
    expect(drafts).toBe(2);
    const [id3] = asked(await send(answer(id2!, 'もっと')));
    expect(drafts).toBe(3);
    expect(outputs(await send(answer(id3!, 'ok')))).toEqual(['送った']);
    expect(drafts).toBe(3);
  });

  test('同じ id で聞き直すノードにも、新しい返事だけが届く', async () => {
    const seen: unknown[] = [];
    const review = node(
      (ctx: NodeContext) => {
        const reply = ctx.resumeInputs['review'];
        seen.push(reply);
        return reply === undefined ? new RequestInput({ interruptId: 'review' }) : createEvent({ route: reply === 'ok' ? 'ok' : 'again' });
      },
      { name: 'review', rerunOnResume: true },
    );
    const draft = node(() => '下書き', { name: 'draft' });
    const { send } = await chat([['START', draft, review, { again: draft, ok: node(() => '送った', { name: 'send' }) }]]);
    await send(text('x'));
    expect(asked(await send(answer('review', '短く')))).toEqual(['review']);
    expect(outputs(await send(answer('review', 'ok')))).toEqual(['送った']);
    expect(seen).toEqual([undefined, '短く', undefined, 'ok']);
  });
});

describe('中の Workflow', () => {
  test('中で待っても、中の終わったノードは動かない。外の控えには、入力が残る', async () => {
    const ran: string[] = [];
    const step = (name: string) => node((_ctx, v) => (ran.push(name), `${name}<${v}`), { name });
    const inner = new Workflow({ name: 'inner', edges: [['START', step('b'), ask('ask', 'i1'), step('c')]] });
    const { send, stored } = await chat([['START', step('a'), inner, ask('ask', 'i2'), step('d')]]);
    await send(text('x'));
    expect((await stored()).find((event) => event.nodeInfo?.path === 'wf.inner')).toMatchObject({ author: 'inner', longRunningToolIds: ['i1'], actions: { agentState: { input: 'a<x' } } });
    await send(answer('i1', '1'));
    expect(outputs(await send(answer('i2', '2')))).toEqual(['d<2']);
    expect(ran).toEqual(['a', 'b', 'c', 'd']);
  });

  test('同じ番の中で、中の Workflow がもう 1 回動くときは、新しく動く', async () => {
    let ran = 0;
    const count = node(() => ++ran, { name: 'count' });
    const inner = new Workflow({ name: 'inner', edges: [['START', count]] });
    const check = node((_ctx, n) => createEvent({ output: n, route: n === 2 ? 'done' : 'again' }), { name: 'check' });
    const { send } = await chat([['START', inner, check, { again: inner, done: node((_ctx, n) => `${n} 回`, { name: 'end' }) }]]);
    expect(outputs(await send(text('x'))).at(-1)).toBe('2 回');
  });

  test('ctx.runNode で、同じ Workflow を 2 回動かしても、前の結果は使わない', async () => {
    const inner = new Workflow({ name: 'inner', edges: [['START', node((_ctx, v) => `(${v})`, { name: 'n' })]] });
    const outer = node(async (ctx: NodeContext) => [(await ctx.runNode(inner, 'a')).output, (await ctx.runNode(inner, 'b')).output], { name: 'outer' });
    const { send } = await chat([['START', outer]]);
    expect(outputs(await send(text('x'))).at(-1)).toEqual(['(a)', '(b)']);
  });
});

describe('やり直しの設定（RetryConfig）', () => {
  test('エラーのクラスは、名前に直す。省けば、どのエラーでも', () => {
    expect(normalizeRetryExceptions(undefined)).toBeUndefined();
    expect(normalizeRetryExceptions(null)).toBeUndefined();
    expect(normalizeRetryExceptions([TypeError, 'RangeError'])).toEqual(['TypeError', 'RangeError']);
    expect(prepareRetryConfig({ maxAttempts: 2, exceptions: [TypeError] })).toEqual({ maxAttempts: 2, exceptions: ['TypeError'] });
  });

  test('書き間違いは、ノードを作るときに投げる', () => {
    expect(() => new FunctionNode('n', () => 1, { retryConfig: { exceptions: [42 as unknown as string] } })).toThrow(/error class names/);
  });

  test('node() で設定を替えた写しも、直した方の設定が替わる', () => {
    const original = new FunctionNode('n', () => 1, { retryConfig: { exceptions: ['A'] } });
    expect(node(original, { retryConfig: { exceptions: ['B'] } }).preparedRetryConfig!.exceptions).toEqual(['B']);
    expect(node(original, { name: 'm' }).preparedRetryConfig!.exceptions).toEqual(['A']);
    expect(original.preparedRetryConfig!.exceptions).toEqual(['A']);
  });
});

describe('やり直すか（shouldRetryNode）', () => {
  const should = (config: RetryConfig, attemptCount: number, error: unknown = new Error('x')) =>
    shouldRetryNode({ error, retryConfig: prepareRetryConfig(config), nodeState: createNodeState({ attemptCount }) });

  test('省けば 5 回まで。はじめの 1 回も数える', () => {
    expect([1, 4, 5].map((n) => should({}, n))).toEqual([true, true, false]);
    expect([1, 2].map((n) => should({ maxAttempts: 2 }, n))).toEqual([true, false]);
    expect([0, 1].map((maxAttempts) => should({ maxAttempts }, 1))).toEqual([false, false]);
  });

  test('exceptions があれば、書いたエラーだけ。クラスの名前でも、name でも合う', () => {
    class Busy extends Error {}
    class Named extends Error {
      override name = 'Other';
    }
    expect(should({ exceptions: [TypeError] }, 1, new TypeError('x'))).toBe(true);
    expect(should({ exceptions: [TypeError] }, 1, new RangeError('x'))).toBe(false);
    expect(should({ exceptions: [Busy] }, 1, new Busy())).toBe(true);
    expect(should({ exceptions: [Busy] }, 1, new Error('x'))).toBe(false);
    expect(should({ exceptions: ['Other'] }, 1, new Named())).toBe(true);
    expect(should({ exceptions: [Named] }, 1, new Named())).toBe(true);
    expect(should({ exceptions: [] }, 1)).toBe(false);
  });

  test('Error でないものも、名前で分ける', () => {
    expect(['文字', 1, undefined, {}, new TypeError()].map(errorNames)).toEqual([['string'], ['number'], ['undefined'], ['Object'], ['TypeError']]);
  });
});

describe('何秒待つか（getRetryDelaySeconds）', () => {
  const delay = (config: RetryConfig, attemptCount: number, random = 0.5) =>
    getRetryDelaySeconds({ retryConfig: prepareRetryConfig(config), nodeState: createNodeState({ attemptCount }), randomFn: () => random });

  test('失敗するたびに 2 倍。上限で止まる', () => {
    expect([1, 2, 3, 4].map((n) => delay({ jitter: 0 }, n))).toEqual([1, 2, 4, 8]);
    expect(delay({ jitter: 0 }, 20)).toBe(60);
    expect(delay({ initialDelay: 10, backoffFactor: 10, maxDelay: 30, jitter: 0 }, 5)).toBe(30);
  });

  test('ばらつきは前後に同じだけ。0 より短くも、上限より長くもならない', () => {
    expect([0, 0.5, 1].map((r) => delay({ initialDelay: 4, backoffFactor: 1 }, 1, r))).toEqual([0, 4, 8]);
    expect([0, 0.5, 1].map((r) => delay({}, 10, r))).toEqual([0, 30, 60]);
    for (let n = 1; n <= 12; n++) {
      for (const r of [0, 0.25, 0.5, 0.75, 1]) {
        expect(delay({}, n, r)).toBeGreaterThanOrEqual(0);
        expect(delay({}, n, r)).toBeLessThanOrEqual(60);
      }
    }
  });
});

describe('失敗したノードを、やり直す', () => {
  /** はじめの fails 回だけ、投げる */
  const flaky = (fails: number, retryConfig?: RetryConfig, error: () => Error = () => new Error('混んでいる')) => {
    const attempts: number[] = [];
    const flakyNode = node(
      (ctx: NodeContext, input) => {
        attempts.push(ctx.attemptCount);
        if (attempts.length <= fails) {
          throw error();
        }
        return `${input} ok`;
      },
      { name: 'flaky', retryConfig },
    );
    return { flakyNode, attempts };
  };

  test('失敗したノードだけが、同じ入力でもう 1 回動く。前のノードは動かない', async () => {
    let before = 0;
    const { flakyNode, attempts } = flaky(2, { ...FAST, maxAttempts: 3 });
    const { send } = await chat([['START', node((_ctx, q) => (before++, `${q}!`), { name: 'before' }), flakyNode, node((_ctx, v) => `次 ${v}`, { name: 'after' })]]);
    expect(outputs(await send(text('x')))).toEqual(['x!', 'x! ok', '次 x! ok']);
    expect(attempts).toEqual([1, 2, 3]);
    expect(before).toBe(1);
  });

  test('回数を使い切ったら、最後の失敗を投げる。設定が無ければ、1 回で投げる', async () => {
    const twice = flaky(9, { ...FAST, maxAttempts: 2 });
    await expect((await chat([['START', twice.flakyNode]])).send(text('x'))).rejects.toThrow('混んでいる');
    expect(twice.attempts).toEqual([1, 2]);
    const once = flaky(9);
    await expect((await chat([['START', once.flakyNode]])).send(text('x'))).rejects.toThrow('混んでいる');
    expect(once.attempts).toEqual([1]);
  });

  test('書いていないエラーは、やり直さない', async () => {
    const { flakyNode, attempts } = flaky(1, { ...FAST, exceptions: [TypeError] }, () => new RangeError('在庫が無い'));
    await expect((await chat([['START', flakyNode]])).send(text('x'))).rejects.toThrow('在庫が無い');
    expect(attempts).toEqual([1]);
  });

  test('時間切れも、エラーの出来事で知らせた失敗も、やり直す', async () => {
    let slow = 0;
    const late = node(() => (++slow === 1 ? new Promise((resolve) => setTimeout(resolve, 200)) : '間に合った'), { name: 'late', timeout: 0.02, retryConfig: { ...FAST, exceptions: ['NodeTimeoutError'] } });
    let told = 0;
    const reports = node(() => (++told === 1 ? createEvent({ errorCode: '503' }) : '立ち直った'), { name: 'reports', retryConfig: FAST });
    const { send } = await chat([['START', late, reports]]);
    expect(outputs(await send(text('x')))).toEqual(['間に合った', '立ち直った']);
  });

  test('失敗した回に書いた状態は消える。もう流した出来事は、残る', async () => {
    let n = 0;
    const writer = node(
      async function* (ctx: NodeContext) {
        n++;
        yield createEvent({ content: { role: 'model', parts: [{ text: `始めた ${n}` }] } });
        ctx.state.set(`try${n}`, n);
        if (n === 1) {
          throw new Error('途中で');
        }
        yield 'ok';
      },
      { name: 'writer', retryConfig: FAST },
    );
    const { send } = await chat([['START', writer]]);
    const events = await send(text('x'));
    expect(events.map((event) => event.content?.parts?.[0]?.text)).toEqual(['始めた 1', '始めた 2', 'ok']);
    expect(Object.assign({}, ...events.map((event) => event.actions.stateDelta))).toEqual({ try2: 2 });
  });

  test('列の数だけ動かすノードは、失敗した 1 つだけをやり直す', async () => {
    const seen: unknown[] = [];
    const work = node((_ctx, item) => {
      seen.push(item);
      if (item === 'b' && seen.filter((s) => s === 'b').length === 1) {
        throw new Error('b だけ');
      }
      return `${item}済`;
    }, { name: 'work', retryConfig: FAST });
    const { send } = await chat([['START', node(() => ['a', 'b', 'c'], { name: 'list' }), new ParallelWorker(work)]]);
    expect(outputs(await send(text('x'))).at(-1)).toEqual(['a済', 'b済', 'c済']);
    expect(seen).toEqual(['a', 'b', 'c', 'b']);
  });

  test('隣のノードが失敗して止められたら、待っている間でも、やり直さない', async () => {
    const { flakyNode, attempts } = flaky(9, { initialDelay: 30, jitter: 0 });
    const boom = node(() => new Promise((_, reject) => setTimeout(() => reject(new Error('隣')), 20)), { name: 'boom' });
    await expect((await chat([['START', [flakyNode, boom]]])).send(text('x'))).rejects.toThrow('隣');
    expect(attempts).toEqual([1]);
  });

  test('返事の後で失敗しても、聞く前のノードも、聞いたノードも動かない', async () => {
    const ran: string[] = [];
    const quote = node(() => (ran.push('quote'), 1), { name: 'quote' });
    const { flakyNode, attempts } = flaky(1, FAST);
    const { send } = await chat([['START', quote, ask('ask', 'i1'), flakyNode]]);
    await send(text('x'));
    expect(outputs(await send(answer('i1', 'はい')))).toEqual(['はい ok']);
    expect(ran).toEqual(['quote']);
    expect(attempts).toEqual([1, 2]);
  });

  test('失敗で終わった実行は、続きから動かない。新しい質問は、はじめから。挑戦の回数も 1 から', async () => {
    let before = 0;
    const { flakyNode, attempts } = flaky(2, { ...FAST, maxAttempts: 2 });
    const { send } = await chat([['START', node(() => ++before, { name: 'before' }), flakyNode]]);
    await expect(send(text('x'))).rejects.toThrow('混んでいる');
    expect(outputs(await send(text('x')))).toEqual([2, '2 ok']);
    expect(attempts).toEqual([1, 2, 1]);
  });
});
