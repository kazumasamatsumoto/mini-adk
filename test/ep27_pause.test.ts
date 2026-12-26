import { describe, expect, test } from 'vitest';
import {
  AgentTool,
  BaseAgent,
  EXIT_LOOP,
  FunctionTool,
  InMemoryRunner,
  InvocationContext,
  LlmAgent,
  LongRunningFunctionTool,
  LoopAgent,
  ParallelAgent,
  PauseTracker,
  ScriptedLlm,
  SequentialAgent,
  StreamingMode,
  createBaseAgentState,
  createEvent,
  createEventActions,
  createLoopAgentState,
  createResumabilityConfig,
  createSequentialAgentState,
  createSession,
  determineAgentForResumption,
  isDefaultEventActions,
  mergeEventActions,
} from '../src/index.ts';
import type { BaseTool, Content, Event, FunctionCall, LlmResponse, RunConfig } from '../src/index.ts';

// 第 27 回「途中で止める」。
// 本物は adk-js/core/src/apps/resumability_config.ts、agents/invocation_context.ts の shouldPauseInvocation・PauseTracker（702〜760・875〜904 行）、
// agents/llm_agent.ts の runAsyncImpl（1692〜1767 行）、agents/sequential_agent.ts・loop_agent.ts・parallel_agent.ts の runAsyncImpl、agents/base_agent.ts の createAgentStateEvent（245〜266 行）。
// 確かめる中身は、本物のテスト core/test/runner/pause_invocation_test.ts・agents/invocation_context_test.ts・loop_agent_test.ts・parallel_agent_test.ts・apps/resumability_config_test.ts の同じ場合に合わせた。

const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const say = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
const calls = (...functionCalls: FunctionCall[]): LlmResponse => ({
  content: { role: 'model', parts: functionCalls.map((functionCall) => ({ functionCall })) },
});
const callLong = () => calls({ name: 'longRunningTask', args: {} });
const callQuick = () => calls({ name: 'quickTask', args: {} });
const transfer = (agentName: string) => calls({ name: 'transfer_to_agent', args: { agent_name: agentName } });

/** 何も返さない、長く走る道具 */
const silentTask = () => new LongRunningFunctionTool({ name: 'longRunningTask', description: '頼む', execute: () => undefined });
/** 途中の状態を返す、長く走る道具 */
const pendingTask = () => new LongRunningFunctionTool({ name: 'longRunningTask', description: '頼む', execute: () => ({ status: 'pending' }) });
const quickTask = () => new FunctionTool({ name: 'quickTask', description: 'すぐ終わる', execute: () => '' });

/** 台本のモデルを持つエージェント。呼ばれた回数は model.requests.length */
const llmAgent = (name: string, responses: (LlmResponse | LlmResponse[])[], tools: BaseTool[] = [], subAgents: BaseAgent[] = []) => {
  const model = new ScriptedLlm({ responses });
  return { model, agent: new LlmAgent({ name, model, tools, subAgents }) };
};

/** 決まった出来事を流すだけのエージェント */
class MockAgent extends BaseAgent {
  runs = 0;
  private readonly makeEvents: () => Event[];
  private readonly wait?: Promise<void>;
  constructor(name: string, makeEvents: () => Event[], wait?: Promise<void>) {
    super({ name });
    this.makeEvents = makeEvents;
    this.wait = wait;
  }
  protected override async *runAsyncImpl(context: InvocationContext): AsyncGenerator<Event, void, void> {
    this.runs++;
    await this.wait;
    for (const event of this.makeEvents()) {
      yield { ...event, invocationId: context.invocationId, author: this.name, branch: context.branch };
    }
  }
}

/** 1 行に縮める。係の進み具合だけの出来事も書く */
const brief = (event: Event): string => {
  if (event.actions.endOfAgent) return `${event.author}: endOfAgent`;
  if (event.actions.agentState != null && !event.content?.parts?.length) return `${event.author}: ${JSON.stringify(event.actions.agentState)}`;
  const parts = event.content?.parts?.map((part) => {
    if (part.functionCall) return `call ${part.functionCall.name}`;
    if (part.functionResponse) return `response ${part.functionResponse.name} ${JSON.stringify(part.functionResponse.response)}`;
    return part.text;
  });
  return `${event.author}: ${parts?.join(' / ')}`;
};

/** Runner で 1 回動かし、流れた出来事と、セッションに残った出来事を返す */
const run = async (agent: BaseAgent, isResumable?: boolean, options: { onEvent?: (event: Event) => void; runConfig?: RunConfig } = {}) => {
  const runner = new InMemoryRunner({
    agent,
    appName: 'app',
    resumabilityConfig: isResumable === undefined ? undefined : createResumabilityConfig({ isResumable }),
  });
  const key = { appName: 'app', userId: 'u1', sessionId: 's1' };
  await runner.sessionService.createSession(key);
  const events: Event[] = [];
  for await (const event of runner.runAsync({ ...key, newMessage: user('お願い'), runConfig: options.runConfig })) {
    events.push(event);
    options.onEvent?.(event);
  }
  const session = await runner.sessionService.getSession(key);
  return { events, saved: session!.events, runner };
};

describe('createResumabilityConfig', () => {
  test('何も渡さなければ isResumable は false', () => {
    expect(createResumabilityConfig()).toEqual({ isResumable: false });
  });

  test('渡した値で上書きする', () => {
    expect(createResumabilityConfig({ isResumable: true })).toEqual({ isResumable: true });
  });
});

const context = (isResumable?: boolean, events: Event[] = []) =>
  new InvocationContext({
    invocationId: 'inv-pause',
    session: createSession({ id: 's1', appName: 'app', events }),
    resumabilityConfig: isResumable === undefined ? undefined : createResumabilityConfig({ isResumable }),
  });
const longRunningEvent = createEvent({
  id: 'evt-lro-1',
  invocationId: 'inv-pause',
  author: 'agent',
  content: calls({ id: 'fc-lro-1', name: 'slowTool', args: {} }).content,
  longRunningToolIds: ['fc-lro-1'],
});

describe('InvocationContext（止まるべきかを見分ける）', () => {
  test('isResumable は、設定が無ければ false', () => {
    expect(context().isResumable).toBe(false);
    expect(context(false).isResumable).toBe(false);
    expect(context(true).isResumable).toBe(true);
  });

  test('shouldPauseInvocation は、印の付いた呼び出しがあれば true。設定は見ない', () => {
    expect(context(true).shouldPauseInvocation(longRunningEvent)).toBe(true);
    expect(context(false).shouldPauseInvocation(longRunningEvent)).toBe(true);
    expect(context().shouldPauseInvocation(longRunningEvent)).toBe(true);
  });

  test.each([
    ['印が無い', { longRunningToolIds: [] }],
    ['印の id が、この出来事の呼び出しのものでない', { longRunningToolIds: ['fc-other'] }],
    ['関数呼び出しが無い', { content: user('plain text') }],
    ['細切れ（partial）', { partial: true }],
  ])('%s なら false', (_, overrides) => {
    expect(context(true).shouldPauseInvocation({ ...longRunningEvent, ...overrides })).toBe(false);
  });

  test('集める id は、印の付いた呼び出しの分だけ', () => {
    const mixed = createEvent({
      content: calls({ id: 'fast-1', name: 'fast' }, { id: 'lro-1', name: 'slowA' }, { id: 'lro-2', name: 'slowB' }).content,
      longRunningToolIds: ['lro-1', 'lro-2'],
    });
    expect(context(true).getUnresolvedLongRunningCallIds(mixed)).toEqual(['lro-1', 'lro-2']);
  });

  test('写した箱も、設定と進み具合の入れ物は同じ', () => {
    const parent = context(true);
    const child = parent.clone({ branch: 'child' });
    child.setAgentState('worker', { endOfAgent: true });
    expect(child.isResumable).toBe(true);
    expect(parent.endOfAgents).toEqual({ worker: true });
  });
});

describe('PauseTracker', () => {
  test('isResumable なら、印の付いた呼び出しを見たあと shouldPause が true。後の出来事を見ても変わらない', () => {
    const tracker = new PauseTracker();
    expect(tracker.shouldPause).toBe(false);
    tracker.observe(context(true), longRunningEvent);
    expect(tracker.shouldPause).toBe(true);
    tracker.observe(context(true), createEvent({ content: say('後の出来事').content }));
    expect(tracker.shouldPause).toBe(true);
  });

  test.each([[false], [undefined]])('isResumable が %s なら、何も覚えない', (isResumable) => {
    const tracker = new PauseTracker();
    tracker.observe(context(isResumable), longRunningEvent);
    expect(tracker.shouldPause).toBe(false);
  });
});

describe('係の進み具合の控え', () => {
  test('setAgentState: 進み具合を書く → 終わったと書く → 消す', () => {
    const ctx = context(true);
    ctx.setAgentState('seq', { agentState: createSequentialAgentState({ currentSubAgent: 'a' }) });
    expect([ctx.agentStates, ctx.endOfAgents]).toEqual([{ seq: { currentSubAgent: 'a' } }, { seq: false }]);
    ctx.setAgentState('seq', { endOfAgent: true });
    expect([ctx.agentStates, ctx.endOfAgents]).toEqual([{}, { seq: true }]);
    ctx.setAgentState('seq');
    expect([ctx.agentStates, ctx.endOfAgents]).toEqual([{}, {}]);
  });

  test('控えの既定の値', () => {
    expect(createBaseAgentState()).toEqual({});
    expect(createSequentialAgentState()).toEqual({ currentSubAgent: '' });
    expect(createLoopAgentState()).toEqual({ currentSubAgent: '', timesLooped: 0 });
  });

  test('EventActions: 控えが入っていれば、作ったままではない。重ねると、後のものが勝つ', () => {
    expect(isDefaultEventActions(createEventActions({ endOfAgent: true }))).toBe(false);
    expect(isDefaultEventActions(createEventActions({ agentState: { a: 1 } }))).toBe(false);
    expect(isDefaultEventActions(createEventActions({ agentState: {} }))).toBe(true);
    const merged = mergeEventActions([{ agentState: { a: 1, b: 1 }, endOfAgent: false }, { agentState: { b: 2 }, endOfAgent: true }]);
    expect(merged.agentState).toEqual({ a: 1, b: 2 });
    expect(merged.endOfAgent).toBe(true);
  });
});

describe('LlmAgent が 1 人', () => {
  test('何も返さない道具: 呼び出しの出来事だけを流して止まる。印の id は、呼び出しの id', async () => {
    const { agent, model } = llmAgent('rootAgent', [callLong(), say('使われない')], [silentTask()]);
    const { events } = await run(agent, true);
    expect(model.requests).toHaveLength(1);
    expect(events.map(brief)).toEqual(['rootAgent: call longRunningTask']);
    const callId = events[0]!.content!.parts![0]!.functionCall!.id;
    expect(typeof callId).toBe('string');
    expect(events[0]!.longRunningToolIds).toEqual([callId]);
  });

  test('途中の状態を返す道具: 結果の出来事までは流し、モデルを呼び直さずに止まる', async () => {
    const { agent, model } = llmAgent('rootAgent', [callLong(), say('使われない')], [pendingTask()]);
    const { events } = await run(agent, true);
    expect(model.requests).toHaveLength(1);
    expect(events.map(brief)).toEqual(['rootAgent: call longRunningTask', 'rootAgent: response longRunningTask {"status":"pending"}']);
  });

  test.each([[undefined], [false]])('設定が %s なら、途中の状態では止まらず、モデルをもう一度呼ぶ', async (isResumable) => {
    const { agent, model } = llmAgent('rootAgent', [callLong(), say('待っています')], [pendingTask()]);
    const { events } = await run(agent, isResumable);
    expect(model.requests).toHaveLength(2);
    expect(events.map(brief).at(-1)).toBe('rootAgent: 待っています');
  });

  test('すぐ終わる道具も同時に頼まれたら、その道具は動かし、結果を残してから止まる', async () => {
    const { agent, model } = llmAgent('rootAgent', [calls({ name: 'quickTask' }, { name: 'longRunningTask' }), say('使われない')], [quickTask(), silentTask()]);
    const { saved } = await run(agent, true);
    expect(model.requests).toHaveLength(1);
    expect(saved.map(brief)).toEqual(['user: お願い', 'rootAgent: call quickTask / call longRunningTask', 'rootAgent: response quickTask {"result":""}']);
  });

  test('止まったら「終わった」は残らない。長く走る道具を使わずに終われば、残る', async () => {
    const stopped = await run(llmAgent('rootAgent', [callLong()], [silentTask()]).agent, true);
    expect(stopped.saved.some((event) => event.actions.endOfAgent)).toBe(false);

    const finished = await run(llmAgent('rootAgent', [callQuick(), say('終わり')], [quickTask()]).agent, true);
    expect(finished.saved.map(brief)).toEqual(['user: お願い', 'rootAgent: call quickTask', 'rootAgent: response quickTask {"result":""}', 'rootAgent: 終わり', 'rootAgent: endOfAgent']);
  });

  test('設定が無ければ、「終わった」の出来事は流れない', async () => {
    const { events } = await run(llmAgent('rootAgent', [say('終わり')]).agent);
    expect(events.map(brief)).toEqual(['rootAgent: 終わり']);
  });

  test('ストリーミング: 細切れの呼び出しでは覚えず、最後の呼び出しで止まる', async () => {
    const { agent, model } = llmAgent('rootAgent', [[{ ...callLong(), partial: true }, callLong()], say('使われない')], [silentTask()]);
    const { saved } = await run(agent, true, { runConfig: { streamingMode: StreamingMode.SSE } });
    expect(model.requests).toHaveLength(1);
    expect(saved.map(brief)).toEqual(['user: お願い', 'rootAgent: call longRunningTask']);
  });

  test('流れた出来事は、質問の後ろに、そのままセッションに残っている', async () => {
    const { events, saved } = await run(llmAgent('rootAgent', [callLong()], [pendingTask()]).agent, true);
    expect(saved.slice(1).map((event) => event.id)).toEqual(events.map((event) => event.id));
    expect(new Set(saved.map((event) => event.invocationId)).size).toBe(1);
  });
});

describe('SequentialAgent', () => {
  const pair = (tool: BaseTool) => {
    const first = llmAgent('subAgent1', [callLong(), say('1 人目の答え')], [tool]);
    const second = llmAgent('subAgent2', [say('2 人目の答え')]);
    return { first, second, agent: new SequentialAgent({ name: 'rootAgent', subAgents: [first.agent, second.agent] }) };
  };

  test('1 人目が止まったら、2 人目は動かない。誰の番だったかが残る', async () => {
    const { agent, first, second } = pair(silentTask());
    const { events } = await run(agent, true);
    expect(first.model.requests).toHaveLength(1);
    expect(second.model.requests).toHaveLength(0);
    expect(events.map(brief)).toEqual(['rootAgent: {"currentSubAgent":"subAgent1"}', 'subAgent1: call longRunningTask']);
  });

  test.each([[undefined], [false]])('設定が %s なら、1 人目が答えを待っていても、2 人目が動く', async (isResumable) => {
    const { agent, first, second } = pair(silentTask());
    const { events } = await run(agent, isResumable);
    expect(first.model.requests).toHaveLength(1);
    expect(second.model.requests).toHaveLength(1);
    expect(events.map(brief)).toEqual(['subAgent1: call longRunningTask', 'subAgent2: 2 人目の答え']);
  });

  test('1 人目が終わり、2 人目が止まる。1 人目だけに「終わった」が付く', async () => {
    const first = llmAgent('subAgent1', [callQuick(), say('1 人目の答え')], [quickTask()]);
    const second = llmAgent('subAgent2', [callLong(), say('使われない')], [silentTask()]);
    const { events } = await run(new SequentialAgent({ name: 'rootAgent', subAgents: [first.agent, second.agent] }), true);
    expect([first.model.requests.length, second.model.requests.length]).toEqual([2, 1]);
    expect(events.map(brief)).toEqual([
      'rootAgent: {"currentSubAgent":"subAgent1"}',
      'subAgent1: call quickTask',
      'subAgent1: response quickTask {"result":""}',
      'subAgent1: 1 人目の答え',
      'subAgent1: endOfAgent',
      'rootAgent: {"currentSubAgent":"subAgent2"}',
      'subAgent2: call longRunningTask',
    ]);
  });

  test('誰も待たなければ、全員が終わり、最後に自分も「終わった」', async () => {
    const agent = new SequentialAgent({ name: 'rootAgent', subAgents: [llmAgent('subAgent1', [say('a')]).agent, llmAgent('subAgent2', [say('b')]).agent] });
    const { events } = await run(agent, true);
    expect(events.map(brief).filter((l) => l.endsWith('endOfAgent'))).toEqual(['subAgent1: endOfAgent', 'subAgent2: endOfAgent', 'rootAgent: endOfAgent']);
  });
});

/** 兄弟を待たせておく栓 */
const gate = () => {
  let open = () => {};
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open: () => open() };
};
const delayed = (name: string, wait: Promise<void>) => new MockAgent(name, () => [createEvent({ content: say('遅れた発言').content })], wait);

describe('ParallelAgent', () => {
  test('1 人が止まっても、兄弟は最後まで動く。自分には「終わった」が付かない', async () => {
    const { promise, open } = gate();
    const first = llmAgent('subAgent1', [callLong(), say('使われない')], [silentTask()]);
    const { events } = await run(new ParallelAgent({ name: 'rootAgent', subAgents: [first.agent, delayed('subAgent2', promise)] }), true, {
      onEvent: (event) => event.author === 'subAgent1' && open(),
    });
    expect(first.model.requests).toHaveLength(1);
    expect(events.map(brief)).toEqual(['rootAgent: {}', 'subAgent1: call longRunningTask', 'subAgent2: 遅れた発言']);
  });

  test('入れ子でも同じ。外の SequentialAgent は、次の子に進まない', async () => {
    const { promise, open } = gate();
    const nested = llmAgent('nested1', [callLong(), say('使われない')], [silentTask()]);
    const inner = new ParallelAgent({ name: 'inner', subAgents: [nested.agent, delayed('nested2', promise)] });
    const downstream = new MockAgent('downstream', () => [createEvent({ content: say('動いてはいけない').content })]);
    const { events } = await run(new SequentialAgent({ name: 'rootAgent', subAgents: [inner, downstream] }), true, {
      onEvent: (event) => event.author === 'nested1' && open(),
    });
    expect(downstream.runs).toBe(0);
    expect(events.map((event) => event.author)).toEqual(['rootAgent', 'inner', 'nested1', 'nested2']);
    expect(events.some((event) => event.actions.endOfAgent)).toBe(false);
  });

  test('全員が終わったら「終わった」', async () => {
    const agent = new ParallelAgent({ name: 'rootAgent', subAgents: [llmAgent('subAgent1', [say('a')]).agent, llmAgent('subAgent2', [say('b')]).agent] });
    const { events } = await run(agent, true);
    expect(events.map(brief).at(-1)).toBe('rootAgent: endOfAgent');
  });
});

describe('LoopAgent', () => {
  test('止まったら、次の子（exit_loop）にも、次の周にも進まない', async () => {
    const first = llmAgent('subAgent1', [say('1 人目の答え')]);
    const second = llmAgent('subAgent2', [callLong()], [silentTask()]);
    const third = llmAgent('subAgent3', [calls({ name: 'exit_loop', args: {} })], [EXIT_LOOP]);
    const { events } = await run(new LoopAgent({ name: 'rootAgent', subAgents: [first.agent, second.agent, third.agent], maxIterations: 2 }), true);
    expect([first, second, third].map((sub) => sub.model.requests.length)).toEqual([1, 1, 0]);
    expect(events.map(brief)).toEqual([
      'rootAgent: {"currentSubAgent":"subAgent1","timesLooped":0}',
      'subAgent1: 1 人目の答え',
      'subAgent1: endOfAgent',
      'rootAgent: {"currentSubAgent":"subAgent2","timesLooped":0}',
      'subAgent2: call longRunningTask',
    ]);
  });

  test('止まる子の残りの出来事は、最後まで流す', async () => {
    const sub1 = new MockAgent('sub1', () => [
      createEvent({ content: calls({ id: 'fc-loop-1', name: 'waitTool' }).content, longRunningToolIds: ['fc-loop-1'] }),
      createEvent({ content: say('ここまで').content }),
    ]);
    const sub2 = new MockAgent('sub2', () => [createEvent({ content: say('動いてはいけない').content })]);
    const { events } = await run(new LoopAgent({ name: 'loop', subAgents: [sub1, sub2], maxIterations: 3 }), true);
    expect(events.map((event) => event.author)).toEqual(['loop', 'sub1', 'sub1']);
    expect([sub1.runs, sub2.runs]).toEqual([1, 0]);
    expect(events.some((event) => event.actions.endOfAgent)).toBe(false);
  });

  test.each([[true], [false]])('誰も待たないときの周（isResumable: %s）', async (isResumable) => {
    const step = new MockAgent('step', () => [createEvent({ content: say('tick').content })]);
    const { events } = await run(new LoopAgent({ name: 'loop', subAgents: [step], maxIterations: 2 }), isResumable);
    expect(events.map(brief)).toEqual(
      isResumable
        ? ['loop: {"currentSubAgent":"step","timesLooped":0}', 'step: tick', 'loop: {"currentSubAgent":"step","timesLooped":1}', 'step: tick', 'loop: endOfAgent']
        : ['step: tick', 'step: tick'],
    );
  });
});

describe('transfer_to_agent', () => {
  test('移した先のさらに先が止まれば、途中の全員が止まる。「終わった」は誰にも付かない', async () => {
    const sub1 = llmAgent('sub1', [transfer('sub2'), say('使われない')]);
    const sub2 = llmAgent('sub2', [callLong(), say('使われない')], [silentTask()]);
    const root = llmAgent('rootAgent', [transfer('sub1'), say('使われない')], [], [sub1.agent, sub2.agent]);
    const { events } = await run(root.agent, true);
    expect([root, sub1, sub2].map((a) => a.model.requests.length)).toEqual([1, 1, 1]);
    expect(events.map((event) => event.author)).toEqual(['rootAgent', 'rootAgent', 'sub1', 'sub1', 'sub2']);
    expect(brief(events.at(-1)!)).toBe('sub2: call longRunningTask');
    expect(events.some((event) => event.actions.endOfAgent)).toBe(false);
  });

  test('移して終わったあとの「終わった」の出来事は、次の質問の受け手を変えない', async () => {
    const sub = llmAgent('sub1', [say('私が答えます')]);
    const root = llmAgent('rootAgent', [transfer('sub1')], [], [sub.agent]);
    const { saved } = await run(root.agent, true);
    expect(saved.map(brief).slice(-2)).toEqual(['sub1: endOfAgent', 'rootAgent: endOfAgent']);
    expect(determineAgentForResumption(createSession({ id: 's', appName: 'app', events: saved }), root.agent).name).toBe('sub1');
  });
});

test('AgentTool の中の Runner には、親の設定が渡らない（本物の 289〜304 行と同じ）', async () => {
  const child = llmAgent('child', [callLong(), say('子の答え')], [pendingTask()]);
  const root = llmAgent('rootAgent', [calls({ name: 'child', args: { request: 'お願い' } }), say('親の答え')], [new AgentTool({ agent: child.agent })]);
  await run(root.agent, true);
  expect(child.model.requests).toHaveLength(2);
  expect(root.model.requests).toHaveLength(2);
});
