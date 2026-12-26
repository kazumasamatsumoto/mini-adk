import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  BaseAgent,
  BasePlugin,
  FunctionTool,
  InMemoryRunner,
  InvocationContext,
  LlmAgent,
  LongRunningFunctionTool,
  LoopAgent,
  ParallelAgent,
  ScriptedLlm,
  SequentialAgent,
  createEvent,
  createEventActions,
  createResumabilityConfig,
  createSession,
  determineAgentForResumption,
  findEventByFunctionCallId,
  findMatchingFunctionCall,
  getContents,
  getFunctionCalls,
  resetLogger,
  setLogger,
} from '../src/index.ts';
// 入口から出していないもの（本物も出していない）
import { getConflictingFunctionResponseAuthors } from '../src/agents/functions.ts';
import { hasPausedTrailingEvent, isLastBranchEventPaused } from '../src/agents/invocation_context.ts';
import { mergeFunctionResponseEvents } from '../src/agents/processors/content_processor_utils.ts';
import type { BaseTool, Content, CreateEventParams, Event, FunctionCall, LlmResponse, RunnerRunAsyncParams } from '../src/index.ts';

// 第 28 回「続きから動かす」。
// 本物は adk-js/core/src/runner/runner.ts の runAsyncInternal（450〜578 行）・setupContextForResumedInvocation（850〜927 行）・determineAgentForResumption（1619〜1723 行）・
// resolveInvocationId（1916〜2025 行）、agents/invocation_context.ts の populateInvocationAgentStates（608〜638 行）・getTrailingCallPauseState（1120〜1257 行）、
// agents/functions.ts の findMatchingFunctionCall（1256〜1390 行）、agents/processors/content_processor_utils.ts の rearrangeEvents…（663〜901 行）。
// 確かめる中身は、本物のテスト core/test/runner/resume_invocation_test.ts・runner_test.ts・agents/resumable_llm_agent_test.ts・
// sequential_agent_test.ts・loop_agent_test.ts・parallel_agent_test.ts の同じ場合に合わせた。

const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const say = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
const calls = (...functionCalls: FunctionCall[]): LlmResponse => ({
  content: { role: 'model', parts: functionCalls.map((functionCall) => ({ functionCall })) },
});
const callLong = (...ids: string[]) => calls(...ids.map((id) => ({ id, name: 'longRunningTask', args: {} })));
const transfer = (agentName: string) => calls({ name: 'transfer_to_agent', args: { agent_name: agentName } });
/** 待っていた関数の返事 */
const reply = (...ids: string[]): Content => ({
  role: 'user',
  parts: ids.map((id) => ({ functionResponse: { id, name: 'longRunningTask', response: { status: 'done' } } })),
});

const silentTask = () => new LongRunningFunctionTool({ name: 'longRunningTask', description: '頼む', execute: () => undefined });
const pendingTask = () => new LongRunningFunctionTool({ name: 'longRunningTask', description: '頼む', execute: () => ({ status: 'pending' }) });

const llmAgent = (name: string, responses: LlmResponse[], tools: BaseTool[] = [silentTask()], subAgents: BaseAgent[] = []) => {
  const model = new ScriptedLlm({ responses });
  return { model, agent: new LlmAgent({ name, model, tools, subAgents }) };
};

const brief = (event: Event): string => {
  if (event.actions.endOfAgent) return `${event.author}: endOfAgent`;
  if (event.actions.agentState != null && !event.content?.parts?.length) return `${event.author}: ${JSON.stringify(event.actions.agentState)}`;
  const parts = event.content?.parts?.map((part) => {
    if (part.functionCall) return `call ${part.functionCall.id}`;
    if (part.functionResponse) return `response ${part.functionResponse.id} ${JSON.stringify(part.functionResponse.response)}`;
    return part.text;
  });
  return `${event.author}: ${parts?.join(' / ')}`;
};

const KEY = { appName: 'app', userId: 'u1', sessionId: 's1' };
/** Runner と空のセッションを作り、1 回動かすごとに、流れた出来事を返す */
async function setup(agent: BaseAgent, isResumable = true, options: { plugins?: BasePlugin[]; past?: Event[] } = {}) {
  const runner = new InMemoryRunner({
    agent,
    appName: 'app',
    plugins: options.plugins,
    resumabilityConfig: createResumabilityConfig({ isResumable }),
  });
  const session = await runner.sessionService.createSession(KEY);
  for (const event of options.past ?? []) {
    await runner.sessionService.appendEvent({ session, event });
  }
  const run = async (params: Omit<RunnerRunAsyncParams, 'userId' | 'sessionId'>) => {
    const events: Event[] = [];
    for await (const event of runner.runAsync({ ...KEY, ...params })) {
      events.push(event);
    }
    return events;
  };
  const saved = async () => (await runner.sessionService.getSession(KEY))!.events;
  return { runner, run, saved };
}

const warnings: string[] = [];
beforeEach(() => {
  warnings.length = 0;
  const nothing = () => {};
  setLogger({ log: nothing, debug: nothing, info: nothing, error: nothing, setLogLevel: nothing, warn: (...args) => void warnings.push(args.join(' ')) });
});
afterEach(() => {
  resetLogger();
  vi.restoreAllMocks();
});

const past = (author: string, response: LlmResponse, extra: CreateEventParams = {}) =>
  createEvent({ invocationId: 'inv-1', author, content: response.content, ...extra });
const question = (invocationId = 'inv-1') => createEvent({ invocationId, author: 'user', content: user('お願い') });
const longCall = (author: string, ids: string[], extra: CreateEventParams = {}) => past(author, callLong(...ids), { longRunningToolIds: ids, ...extra });
const answer = (ids: string[], extra: CreateEventParams = {}) => createEvent({ invocationId: 'inv-1', author: 'user', content: reply(...ids), ...extra });

describe('返事から、もとの呼び出しを探す', () => {
  const events = [question(), longCall('a', ['fc-1']), longCall('b', ['fc-2'])];

  test('findEventByFunctionCallId は、その id の呼び出しの出来事を返す。無ければ undefined', () => {
    expect(findEventByFunctionCallId(events, 'fc-1')).toBe(events[1]);
    expect(findEventByFunctionCallId(events, 'nothing')).toBeUndefined();
    expect(findEventByFunctionCallId(events, 'fc-2', 2)).toBeUndefined();
  });

  test('findMatchingFunctionCall は、省けば、最後の出来事の返事を見る', () => {
    expect(findMatchingFunctionCall([...events, answer(['fc-1'])])).toBe(events[1]);
    expect(findMatchingFunctionCall(events)).toBeUndefined();
    expect(findMatchingFunctionCall([])).toBeUndefined();
    const first = answer(['fc-1']);
    expect(findMatchingFunctionCall([...events, first, answer(['fc-2'])], first)).toBe(events[1]);
  });

  test('違う 2 人の呼び出しへの返事が混ざっていたら、その 2 人の名前', () => {
    expect(getConflictingFunctionResponseAuthors([...events, answer(['fc-1', 'fc-2'])])).toEqual(['a', 'b']);
    expect(getConflictingFunctionResponseAuthors([...events, answer(['fc-1'])])).toBeUndefined();
  });
});

describe('determineAgentForResumption（返事を、呼び出したエージェントへ）', () => {
  // 親に戻れない子は、ふつうの質問の受け手には選ばれない
  const child = new LlmAgent({ name: 'child', model: new ScriptedLlm({ responses: [] }), disallowTransferToParent: true });
  const other = llmAgent('other', []).agent;
  const root = llmAgent('root', [], [], [child, other]).agent;
  const session = (...events: Event[]) => createSession({ id: 's1', appName: 'app', events });
  const on = createResumabilityConfig({ isResumable: true });

  test('user の返事なら、設定が無くても、呼び出した人。文章なら、根', () => {
    expect(determineAgentForResumption(session(question(), longCall('child', ['fc-1']), answer(['fc-1'])), root)).toBe(child);
    expect(determineAgentForResumption(session(question(), longCall('child', ['fc-1']), question('inv-2')), root)).toBe(root);
  });

  test('エージェントが書いた結果なら、isResumable のときだけ、呼び出した人', () => {
    const events = [question(), longCall('child', ['fc-1']), answer(['fc-1'], { author: 'child' })];
    expect(determineAgentForResumption(session(...events), root)).toBe(root);
    expect(determineAgentForResumption(session(...events), root, on)).toBe(child);
  });

  test('後ろに、中身の無い user の出来事があっても、その前の返事を見る', () => {
    const delta = createEvent({ invocationId: 'inv-1', author: 'user', actions: createEventActions({ stateDelta: { a: 1 } }) });
    expect(determineAgentForResumption(session(longCall('child', ['fc-1']), answer(['fc-1']), delta), root, on)).toBe(child);
  });

  test('2 人への返事が混ざっていたら、isResumable なら投げ、そうでなければ Case 2 へ', () => {
    const mixed = session(longCall('child', ['fc-1']), longCall('other', ['fc-2']), answer(['fc-1', 'fc-2']));
    expect(() => determineAgentForResumption(mixed, root, on)).toThrow('from more than one agent (at least "child" and "other")');
    expect(determineAgentForResumption(mixed, root)).toBe(other);
  });

  test('呼び出した人が、もう木にいなければ、Case 2 へ', () => {
    expect(determineAgentForResumption(session(longCall('gone', ['fc-1']), answer(['fc-1'])), root, on)).toBe(root);
  });
});

describe('控えの組み立て直しと、答えの無い呼び出しの確かめ', () => {
  const context = (events: Event[], options: { isResumable?: boolean; branch?: string } = {}) =>
    new InvocationContext({
      invocationId: 'inv-1',
      session: createSession({ id: 's1', appName: 'app', events }),
      branch: options.branch,
      resumabilityConfig: createResumabilityConfig({ isResumable: options.isResumable ?? true }),
    });
  const state = (author: string, agentState: Record<string, unknown>) => createEvent({ invocationId: 'inv-1', author, actions: { agentState } });
  const end = (author: string) => createEvent({ invocationId: 'inv-1', author, actions: { endOfAgent: true } });

  test('populateInvocationAgentStates は、あとの控えで上書きし、「終わった」なら控えを消す', () => {
    const ctx = context([question(), state('seq', { currentSubAgent: 'a' }), past('a', say('済んだ')), end('a'), state('seq', { currentSubAgent: 'b' }), longCall('b', ['fc-1'])]);
    ctx.populateInvocationAgentStates();
    expect(ctx.agentStates).toEqual({ seq: { currentSubAgent: 'b' }, b: {} });
    expect(ctx.endOfAgents).toEqual({ seq: false, a: true, b: false });
  });

  test('ほかの実行の出来事は読まない。isResumable でなければ、何も組み立てない', () => {
    const other = createEvent({ invocationId: 'inv-0', author: 'old', actions: { endOfAgent: true } });
    const ctx = context([other, state('seq', { currentSubAgent: 'a' })]);
    ctx.populateInvocationAgentStates();
    expect(ctx.endOfAgents).toEqual({ seq: false });
    const off = context([state('seq', { currentSubAgent: 'a' })], { isResumable: false });
    off.populateInvocationAgentStates();
    expect(off.agentStates).toEqual({});
  });

  test('組み立て直した控えを書き換えても、セッションの出来事は変わらない', () => {
    const saved = state('seq', { currentSubAgent: 'a' });
    const ctx = context([saved]);
    ctx.populateInvocationAgentStates();
    ctx.agentStates['seq']!['currentSubAgent'] = 'z';
    expect(saved.actions.agentState).toEqual({ currentSubAgent: 'a' });
  });

  test('hasPausedTrailingEvent は、user が答えるまで true。道具が書いた途中の状態は、答えに数えない', () => {
    const pending = past('a', { content: { role: 'user', parts: [{ functionResponse: { id: 'fc-1', name: 'longRunningTask', response: { status: 'pending' } } }] } });
    expect(hasPausedTrailingEvent(context([question(), longCall('a', ['fc-1']), pending]))).toBe(true);
    expect(hasPausedTrailingEvent(context([question(), longCall('a', ['fc-1']), pending, answer(['fc-1'])]))).toBe(false);
    expect(hasPausedTrailingEvent(context([question(), longCall('a', ['fc-1'])], { isResumable: false }))).toBe(false);
  });

  test('2 つのうち 1 つだけ答えても true。両方答えたら false', () => {
    const asked = [question(), longCall('a', ['fc-1', 'fc-2'])];
    expect(hasPausedTrailingEvent(context([...asked, answer(['fc-1'])]))).toBe(true);
    expect(hasPausedTrailingEvent(context([...asked, answer(['fc-1']), answer(['fc-2'])]))).toBe(false);
  });

  test('文章の返事より前の呼び出しは見ない', () => {
    expect(hasPausedTrailingEvent(context([longCall('a', ['fc-1']), past('a', say('もうよい'))]))).toBe(false);
  });

  test('枝ごとに見る。兄弟の枝の返事は、答えに数えない。isLastBranchEventPaused は、下の枝も見る', () => {
    const events = [question(), longCall('a', ['fc-1'], { branch: 'p.a' }), longCall('b', ['fc-2'], { branch: 'p.b' }), answer(['fc-1'])];
    expect(hasPausedTrailingEvent(context(events, { branch: 'p.a' }))).toBe(false);
    expect(hasPausedTrailingEvent(context(events, { branch: 'p.b' }))).toBe(true);
    expect(hasPausedTrailingEvent(context(events))).toBe(false);
    expect(isLastBranchEventPaused(context(events))).toBe(true);
    expect(isLastBranchEventPaused(context([...events, answer(['fc-2'])]))).toBe(false);
  });
});

describe('getContents（届いた返事を、もとの呼び出しの後ろに並べる）', () => {
  const pending = past('a', { content: { role: 'user', parts: [{ functionResponse: { id: 'fc-1', name: 'longRunningTask', response: { status: 'pending' } } }] } });

  test('途中の状態と、あとの返事が同じ id なら、モデルに見せるのは、あとの返事だけ', () => {
    const contents = getContents([question(), longCall('a', ['fc-1']), pending, answer(['fc-1'])], 'a');
    expect(contents).toEqual([user('お願い'), callLong('fc-1').content, reply('fc-1')]);
  });

  test('間に別の会話が挟まっていたら、最後の返事のときは外す。履歴の途中なら、返事を呼び出しの後ろへ動かす', () => {
    const chat = [createEvent({ invocationId: 'inv-2', author: 'user', content: user('まだ？') }), past('a', say('まだです'))];
    const events = [question(), longCall('a', ['fc-1']), ...chat, answer(['fc-1'])];
    expect(getContents(events, 'a')).toEqual([user('お願い'), callLong('fc-1').content, reply('fc-1')]);
    expect(getContents([...events, past('a', say('済んだ'))], 'a')).toEqual([
      user('お願い'), callLong('fc-1').content, reply('fc-1'), user('まだ？'), say('まだです').content, say('済んだ').content,
    ]);
  });

  test('2 つの呼び出しへの返事が別々に届いても、1 つの発言にまとめる', () => {
    const contents = getContents([question(), longCall('a', ['fc-1', 'fc-2']), answer(['fc-1']), answer(['fc-2'])], 'a');
    expect(contents).toEqual([user('お願い'), callLong('fc-1', 'fc-2').content, reply('fc-1', 'fc-2')]);
  });

  test('もとの呼び出しが無い返事は投げる。もとの出来事は書き換えない', () => {
    expect(() => getContents([question(), past('a', say('はい')), answer(['fc-9'])], 'a')).toThrow('No function call event found for function responses ids: fc-9');
    expect(() => mergeFunctionResponseEvents([])).toThrow('Cannot merge an empty list of events.');
    mergeFunctionResponseEvents([pending, answer(['fc-1'])]);
    expect(pending.content?.parts?.[0]?.functionResponse?.response).toEqual({ status: 'pending' });
  });
});

describe('Runner: 1 人のエージェントを、続きから動かす', () => {
  test('返事だけを渡せば、同じ実行の id で続きが動く', async () => {
    const { model, agent } = llmAgent('root', [callLong('fc-1'), say('済んだ')]);
    const { run, saved } = await setup(agent);
    const paused = await run({ newMessage: user('お願い') });
    expect(paused.map(brief)).toEqual(['root: call fc-1']);
    const resumed = await run({ newMessage: reply('fc-1') });
    expect(resumed.map(brief)).toEqual(['root: 済んだ', 'root: endOfAgent']);
    expect(model.requests).toHaveLength(2);
    expect(new Set((await saved()).map((event) => event.invocationId))).toEqual(new Set([paused[0]!.invocationId]));
    expect((await saved()).map(brief)).toEqual(['user: お願い', 'root: call fc-1', 'user: response fc-1 {"status":"done"}', 'root: 済んだ', 'root: endOfAgent']);
  });

  test('モデルには、途中の状態の代わりに、届いた返事が見える', async () => {
    const { model, agent } = llmAgent('root', [callLong('fc-1'), say('済んだ')], [pendingTask()]);
    const { run } = await setup(agent);
    await run({ newMessage: user('お願い') });
    await run({ newMessage: reply('fc-1') });
    expect(model.requests[1]!.contents).toEqual([user('お願い'), callLong('fc-1').content, reply('fc-1')]);
  });

  test('2 つ頼んで 1 つだけ返しても、モデルは呼ばれない。そろったら 1 回だけ呼ばれる', async () => {
    const { model, agent } = llmAgent('root', [callLong('fc-1', 'fc-2'), say('済んだ')]);
    const { run } = await setup(agent);
    await run({ newMessage: user('お願い') });
    expect(await run({ newMessage: reply('fc-1') })).toEqual([]);
    expect(model.requests).toHaveLength(1);
    expect((await run({ newMessage: reply('fc-2') })).map(brief)).toEqual(['root: 済んだ', 'root: endOfAgent']);
    expect(model.requests).toHaveLength(2);
  });

  test('続きで、また長く走る道具を頼めば、また止まる。次の返事で、また進む', async () => {
    const { agent } = llmAgent('root', [callLong('fc-1'), callLong('fc-2'), say('済んだ')]);
    const { run } = await setup(agent);
    await run({ newMessage: user('お願い') });
    expect((await run({ newMessage: reply('fc-1') })).map(brief)).toEqual(['root: call fc-2']);
    expect((await run({ newMessage: reply('fc-2') })).map(brief)).toEqual(['root: 済んだ', 'root: endOfAgent']);
  });

  test('ふつうの文章なら、続きではなく、新しい実行になる', async () => {
    const { agent } = llmAgent('root', [callLong('fc-1'), say('はい')]);
    const { run } = await setup(agent);
    const [paused] = await run({ newMessage: user('お願い') });
    const events = await run({ newMessage: user('承認します') });
    expect(events[0]!.invocationId).not.toBe(paused!.invocationId);
  });

  test('もう終わった実行に、同じ返事をもう一度渡すと、返事は足されるが、何も動かない', async () => {
    const onUserMessage = vi.fn();
    const beforeRun = vi.fn();
    class Spy extends BasePlugin {
      override async onUserMessageCallback() { onUserMessage(); return undefined; }
      override async beforeRunCallback() { beforeRun(); return undefined; }
    }
    const { model, agent } = llmAgent('root', [callLong('fc-1'), say('済んだ')]);
    const { run, saved } = await setup(agent, true, { plugins: [new Spy('spy')] });
    await run({ newMessage: user('お願い') });
    await run({ newMessage: reply('fc-1') });
    expect(await run({ newMessage: reply('fc-1') })).toEqual([]);
    expect(model.requests).toHaveLength(2);
    expect(onUserMessage).toHaveBeenCalledTimes(3);
    expect(beforeRun).toHaveBeenCalledTimes(2);
    expect((await saved()).at(-1)!.author).toBe('user');
  });

  test('invocationId だけでも続きになるが、答えが無ければ、止まったまま', async () => {
    const { model, agent } = llmAgent('root', [callLong('fc-1'), say('済んだ')]);
    const { run, saved } = await setup(agent);
    const [paused] = await run({ newMessage: user('お願い') });
    expect(await run({ invocationId: paused!.invocationId })).toEqual([]);
    expect(await run({ invocationId: paused!.invocationId, stateDelta: { memo: 1 } })).toEqual([]);
    expect(model.requests).toHaveLength(1);
    expect((await saved()).at(-1)!.actions.stateDelta).toEqual({ memo: 1 });
    expect((await run({ newMessage: reply('fc-1') })).map(brief)).toEqual(['root: 済んだ', 'root: endOfAgent']);
  });

  test('同じ実行に、2 つ目の質問は足さない。stateDelta だけは足す', async () => {
    const { agent } = llmAgent('root', [callLong('fc-1')]);
    const { run, saved } = await setup(agent);
    const [paused] = await run({ newMessage: user('お願い') });
    await run({ invocationId: paused!.invocationId, newMessage: user('お願い'), stateDelta: { memo: 1 } });
    expect(warnings).toEqual([`Invocation ${paused!.invocationId} already has a user message; skipping duplicate user message append.`]);
    expect((await saved()).filter((event) => event.author === 'user').map((event) => event.content)).toEqual([user('お願い'), undefined]);
  });
});

describe('Runner: 渡し方の間違い', () => {
  const two = [question(), longCall('root', ['fc-1']), longCall('root', ['fc-2'], { invocationId: 'inv-2' })];

  test('id が無い・知らない id・2 つの実行にまたがる返事は、投げて、セッションにも足さない', async () => {
    const { run, saved } = await setup(llmAgent('root', []).agent, true, { past: two });
    const noId: Content = { role: 'user', parts: [{ functionResponse: { name: 'longRunningTask', response: {} } }] };
    await expect(run({ newMessage: noId })).rejects.toThrow('Function response id is required to resume an invocation.');
    await expect(run({ newMessage: reply('fc-9') })).rejects.toThrow('Function call not found for function response IDs: fc-9.');
    await expect(run({ newMessage: reply('fc-1', 'fc-2') })).rejects.toThrow('Function responses resolve to multiple invocations:');
    expect(await saved()).toHaveLength(3);
  });

  test('渡した invocationId と違えば、警告して、返事から探した方を使う', async () => {
    const { run } = await setup(llmAgent('root', [say('済んだ')]).agent, true, { past: two });
    const [event] = await run({ invocationId: 'inv-x', newMessage: reply('fc-1') });
    expect(event!.invocationId).toBe('inv-1');
    expect(warnings).toEqual(['Provided invocationId inv-x is ignored because newMessage has a function response with invocationId inv-1.']);
  });

  test('空のセッション・質問の無い実行は、続けられない', async () => {
    const empty = await setup(llmAgent('root', []).agent);
    await expect(empty.run({ invocationId: 'inv-1' })).rejects.toThrow('Session s1 has no events to resume.');
    const orphan = await setup(llmAgent('root', []).agent, true, { past: [longCall('root', ['fc-1'])] });
    await expect(orphan.run({ invocationId: 'inv-1' })).rejects.toThrow('No user message available for resuming invocation: inv-1');
  });

  test('設定なしの Runner に、invocationId だけ渡すと投げる', async () => {
    const { run } = await setup(llmAgent('root', []).agent, false, { past: two });
    await expect(run({ invocationId: 'inv-1' })).rejects.toThrow('Running an agent requires a newMessage or a resumable app.');
  });
});

/** 申請する a → 続ける b */
const pair = (first: LlmResponse[] = [callLong('fc-1'), say('a は済んだ')], tools?: BaseTool[]) => {
  const a = llmAgent('a', first, tools);
  const b = llmAgent('b', [say('b も済んだ')]);
  return { a, b, agent: new SequentialAgent({ name: 'seq', subAgents: [a.agent, b.agent] }) };
};

describe('SequentialAgent の続き', () => {
  test('設定あり: 止まった子から続き、次の子へ進み、終わりまで行く', async () => {
    const { a, b, agent } = pair();
    const { run } = await setup(agent);
    expect((await run({ newMessage: user('お願い') })).map(brief)).toEqual(['seq: {"currentSubAgent":"a"}', 'a: call fc-1']);
    expect((await run({ newMessage: reply('fc-1') })).map(brief)).toEqual([
      'a: a は済んだ', 'a: endOfAgent', 'seq: {"currentSubAgent":"b"}', 'b: b も済んだ', 'b: endOfAgent', 'seq: endOfAgent',
    ]);
    expect([a.model.requests.length, b.model.requests.length]).toEqual([2, 1]);
  });

  test('設定なし: 返事は、呼び出した a に届くが、b の番は来ない', async () => {
    const { a, b, agent } = pair();
    const { run } = await setup(agent, false);
    await run({ newMessage: user('お願い') });
    expect(b.model.requests).toHaveLength(1); // 止まらないので、b は、返事の前に動いてしまっている
    const events = await run({ newMessage: reply('fc-1') });
    expect(events.map(brief)).toEqual(['a: a は済んだ']);
    expect([a.model.requests.length, b.model.requests.length]).toEqual([2, 1]);
  });

  test('2 番目の子で止まったら、1 番目の子は、やり直さない', async () => {
    const a = llmAgent('a', [say('a は済んだ')]);
    const b = llmAgent('b', [callLong('fc-1'), say('b も済んだ')]);
    const { run } = await setup(new SequentialAgent({ name: 'seq', subAgents: [a.agent, b.agent] }));
    await run({ newMessage: user('お願い') });
    expect((await run({ newMessage: reply('fc-1') })).map(brief)).toEqual(['b: b も済んだ', 'b: endOfAgent', 'seq: endOfAgent']);
    expect(a.model.requests).toHaveLength(1);
  });

  test('すぐ終わる道具と一緒に頼んでいても、答えが来るまで先へ進まない', async () => {
    const fast = vi.fn(() => ({ ok: true }));
    const fastTool = new FunctionTool({ name: 'fast', description: 'すぐ終わる', execute: fast });
    const { a, b, agent } = pair([calls({ id: 'f-1', name: 'fast', args: {} }, { id: 'fc-1', name: 'longRunningTask', args: {} }), say('a は済んだ')], [fastTool, silentTask()]);
    const { run } = await setup(agent);
    const [first] = await run({ newMessage: user('お願い') });
    expect(await run({ invocationId: first!.invocationId })).toEqual([]);
    expect([a.model.requests.length, b.model.requests.length]).toEqual([1, 0]);
    await run({ newMessage: reply('fc-1') });
    expect([a.model.requests.length, b.model.requests.length, fast.mock.calls.length]).toEqual([2, 1, 1]);
  });

  test('控えた子が、もういなければ、警告して最初から', async () => {
    const gone = createEvent({ invocationId: 'inv-1', author: 'seq', actions: { agentState: { currentSubAgent: 'gone' } } });
    const a = llmAgent('a', [say('a')]);
    const { run } = await setup(new SequentialAgent({ name: 'seq', subAgents: [a.agent] }), true, { past: [question(), gone] });
    expect((await run({ invocationId: 'inv-1' })).map(brief)).toEqual(['a: a', 'a: endOfAgent', 'seq: endOfAgent']);
    expect(warnings[0]).toContain('Sub-agent gone was removed so the agent name is not found.');
  });

  test('2 番目の子は、返事そのものではなく、1 番目の子の話として読む', async () => {
    const { b, agent } = pair();
    const { run } = await setup(agent);
    await run({ newMessage: user('お願い') });
    await run({ newMessage: reply('fc-1') });
    const texts = b.model.requests[0]!.contents.flatMap((content) => content.parts ?? []);
    expect(texts.some((part) => part.functionResponse)).toBe(false);
    expect(texts.some((part) => part.text === '[a] said: a は済んだ')).toBe(true);
  });
});

describe('LoopAgent・ParallelAgent の続き', () => {
  test('LoopAgent は、控えた周の、控えた子から', async () => {
    const a = llmAgent('a', [say('a1'), say('a2')]);
    const b = llmAgent('b', [say('b1'), callLong('fc-1'), say('b2')]);
    const { run } = await setup(new LoopAgent({ name: 'loop', maxIterations: 2, subAgents: [a.agent, b.agent] }));
    expect((await run({ newMessage: user('お願い') })).map(brief).slice(-2)).toEqual(['loop: {"currentSubAgent":"b","timesLooped":1}', 'b: call fc-1']);
    expect((await run({ newMessage: reply('fc-1') })).map(brief)).toEqual(['b: b2', 'b: endOfAgent', 'loop: endOfAgent']);
    expect([a.model.requests.length, b.model.requests.length]).toEqual([2, 3]);
  });

  test('LoopAgent は、答えが無ければ、次の周へ進まない', async () => {
    const a = llmAgent('a', [callLong('fc-1'), say('a')]);
    const { run } = await setup(new LoopAgent({ name: 'loop', maxIterations: 3, subAgents: [a.agent] }));
    const [first] = await run({ newMessage: user('お願い') });
    expect(await run({ invocationId: first!.invocationId })).toEqual([]);
    expect(a.model.requests).toHaveLength(1);
  });

  test('ParallelAgent は、終わった子を飛ばし、止まっていた子だけを、前の枝で回す', async () => {
    const a = llmAgent('a', [callLong('fc-1'), say('a は済んだ')]);
    const b = llmAgent('b', [say('b は済んだ')]);
    const { run, saved } = await setup(new ParallelAgent({ name: 'fan', subAgents: [a.agent, b.agent] }));
    await run({ newMessage: user('お願い') });
    const events = await run({ newMessage: reply('fc-1') });
    expect(events.map(brief)).toEqual(['a: a は済んだ', 'a: endOfAgent', 'fan: endOfAgent']);
    expect(b.model.requests).toHaveLength(1);
    expect((await saved()).filter((event) => event.author === 'user').map((event) => event.branch)).toEqual([undefined, 'fan.a']);
  });

  test('ParallelAgent の 2 人が止まっていて、1 人だけ答えたら、もう 1 人は待ち続ける。外の SequentialAgent も進まない', async () => {
    const a = llmAgent('a', [callLong('fc-1'), say('a は済んだ')]);
    const b = llmAgent('b', [callLong('fc-2'), say('b は済んだ')]);
    const c = llmAgent('c', [say('c')]);
    const fan = new ParallelAgent({ name: 'fan', subAgents: [a.agent, b.agent] });
    const { run } = await setup(new SequentialAgent({ name: 'seq', subAgents: [fan, c.agent] }));
    await run({ newMessage: user('お願い') });
    expect((await run({ newMessage: reply('fc-1') })).map(brief)).toEqual(['a: a は済んだ', 'a: endOfAgent']);
    expect(c.model.requests).toHaveLength(0);
    expect((await run({ newMessage: reply('fc-2') })).map(brief)).toEqual([
      'b: b は済んだ', 'b: endOfAgent', 'fan: endOfAgent', 'seq: {"currentSubAgent":"c"}', 'c: c', 'c: endOfAgent', 'seq: endOfAgent',
    ]);
  });

  test('ParallelAgent の 2 人に、1 つの発言でまとめて答えたら、枝は付けず、2 人とも進む', async () => {
    const a = llmAgent('a', [callLong('fc-1'), say('a は済んだ')]);
    const b = llmAgent('b', [callLong('fc-2'), say('b は済んだ')]);
    const { run, saved } = await setup(new ParallelAgent({ name: 'fan', subAgents: [a.agent, b.agent] }));
    await run({ newMessage: user('お願い') });
    const events = await run({ newMessage: reply('fc-1', 'fc-2') });
    expect(events.map(brief)).toEqual(expect.arrayContaining(['a: a は済んだ', 'b: b は済んだ']));
    expect(brief(events.at(-1)!)).toBe('fan: endOfAgent');
    const answers = (await saved()).filter((event) => event.author === 'user').slice(1);
    expect(answers.map((event) => event.branch)).toEqual([undefined]);
  });
});

describe('移した先（transfer_to_agent）で止まったとき', () => {
  const tree = () => {
    const sub = llmAgent('sub', [callLong('fc-1'), say('sub は済んだ')]);
    const root = llmAgent('root', [transfer('sub')], [], [sub.agent]);
    return { sub, root };
  };

  test('根のモデルを呼び直さず、移した先の続きを回す', async () => {
    const { sub, root } = tree();
    const { run } = await setup(root.agent);
    await run({ newMessage: user('お願い') });
    expect((await run({ newMessage: reply('fc-1') })).map(brief)).toEqual(['sub: sub は済んだ', 'sub: endOfAgent', 'root: endOfAgent']);
    expect([root.model.requests.length, sub.model.requests.length]).toEqual([1, 2]);
  });

  test('答えが無ければ、根も「終わった」とは書かない', async () => {
    const { root } = tree();
    const { run } = await setup(root.agent);
    const [first] = await run({ newMessage: user('お願い') });
    expect(await run({ invocationId: first!.invocationId })).toEqual([]);
  });

  test('根の呼び出しへの返事なら、根が続ける', async () => {
    const sub = llmAgent('sub', []);
    const root = llmAgent('root', [callLong('fc-1'), say('root は済んだ')], [silentTask()], [sub.agent]);
    const { run } = await setup(root.agent);
    await run({ newMessage: user('お願い') });
    expect((await run({ newMessage: reply('fc-1') })).map(brief)).toEqual(['root: root は済んだ', 'root: endOfAgent']);
  });
});

describe('設定なしの Runner に、返事を渡す', () => {
  test('1 人なら、設定が無くても答えられる。実行の id も、もとの呼び出しと同じ', async () => {
    const { agent } = llmAgent('root', [callLong('fc-1'), say('済んだ')]);
    const { run } = await setup(agent, false);
    const [paused] = await run({ newMessage: user('お願い') });
    const resumed = await run({ newMessage: reply('fc-1') });
    expect(resumed.map(brief)).toEqual(['root: 済んだ']);
    expect(resumed[0]!.invocationId).toBe(paused!.invocationId);
  });

  test('ParallelAgent の子に届くときは、前の枝に戻る', async () => {
    const a = llmAgent('a', [callLong('fc-1'), say('a は済んだ')]);
    const { run } = await setup(new ParallelAgent({ name: 'fan', subAgents: [a.agent] }), false);
    await run({ newMessage: user('お願い') });
    expect((await run({ newMessage: reply('fc-1') })).map((event) => event.branch)).toEqual(['fan.a']);
  });

  test('getFunctionCalls で取った、手元で付けた id（adk-）でも、つながる', async () => {
    const { agent } = llmAgent('root', [calls({ name: 'longRunningTask', args: {} }), say('済んだ')]);
    const { run } = await setup(agent);
    const [paused] = await run({ newMessage: user('お願い') });
    const id = getFunctionCalls(paused!)[0]!.id!;
    expect(id).toMatch(/^adk-/);
    expect((await run({ newMessage: reply(id) })).map(brief)).toEqual(['root: 済んだ', 'root: endOfAgent']);
  });
});
