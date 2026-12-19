import { describe, expect, test } from 'vitest';
import {
  BaseAgent,
  Context,
  EXIT_LOOP,
  ExitLoopTool,
  FunctionTool,
  InMemoryRunner,
  InvocationContext,
  LlmAgent,
  LoopAgent,
  ParallelAgent,
  ScriptedLlm,
  SequentialAgent,
  createEvent,
  createSession,
  getContents,
  getTransferTargets,
  isLoopAgent,
  isParallelAgent,
  isSegmentPrefix,
  isSequentialAgent,
} from '../src/index.ts';
import type { Content, Event, LlmAgentConfig, LlmRequest, LlmResponse } from '../src/index.ts';
import { z } from 'zod';

// 第 15 回「SequentialAgent・ParallelAgent・LoopAgent」。
// 順に … 本物は adk-js/core/src/agents/sequential_agent.ts の runAsyncImpl（93〜157 行）。子を前から 1 人ずつ、同じ箱で runAsync（127 行）。
// 同時に … parallel_agent.ts の runAsyncImpl（61〜141 行）・createBranchAbort（161〜180 行）・createBranchCtxForSubAgent（192〜208 行）・
//   nextAgentRunStep（215〜225 行）・asksThisAgentToExit（227〜236 行）・mergeAgentRuns（253〜293 行）。
// 繰り返し … loop_agent.ts の constructor（114〜117 行。maxIterations の既定は Number.MAX_SAFE_INTEGER）・runAsyncImpl（119〜207 行。escalate は 176〜178 行）。
// 止める道具 … tools/exit_loop_tool.ts（escalate と skipSummarization を書いて '' を返す。45〜51 行）。
// 枝 … utils/branch_trie.ts の isSegmentPrefix（15〜24 行）、agents/processors/content_processor_utils.ts の isEventBelongsToBranch（115〜121 行）。
// モデルは、台本どおりに答える偽物（ScriptedLlm）。claude は呼ばない。

const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const say = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
const call = (name: string, args: Record<string, unknown> = {}): LlmResponse => ({
  content: { role: 'model', parts: [{ functionCall: { id: 'c1', name, args } }] },
});
const textOf = (event: Event | undefined) => event?.content?.parts?.map((part) => part.text ?? '').join('');
const agent = (name: string, responses: LlmResponse[] = [], config: Partial<LlmAgentConfig> = {}) =>
  new LlmAgent({ name, model: new ScriptedLlm({ responses }), ...config });
const modelOf = (a: LlmAgent) => a.model as ScriptedLlm;
const textsOf = (request: LlmRequest | undefined) =>
  (request?.contents ?? []).map((content) => content.parts?.map((part) => part.text ?? '').join(' | '));

/** 台本どおりに、待ってから答える偽物のモデル（同時に動いているかを確かめる） */
class SlowLlm extends ScriptedLlm {
  constructor(private readonly ms: number, responses: LlmResponse[], private readonly log: string[]) {
    super({ responses });
  }
  override async *generateContentAsync(llmRequest: LlmRequest): AsyncGenerator<LlmResponse, void> {
    this.log.push(`start ${this.model}`);
    await new Promise((resolve) => setTimeout(resolve, this.ms));
    this.log.push(`end ${this.model}`);
    yield* super.generateContentAsync(llmRequest);
  }
}

/** 決まった出来事を順に出すだけのエージェント（モデルを持たない子） */
class ListAgent extends BaseAgent {
  readonly started: string[] = [];
  /** 作って yield しようとした出来事の文字（yield の前に足す） */
  readonly produced: string[] = [];
  constructor(name: string, private readonly items: { text: string; escalate?: boolean }[]) {
    super({ name });
  }
  protected override async *runAsyncImpl(context: InvocationContext): AsyncGenerator<Event, void, void> {
    this.started.push(context.branch ?? '');
    for (const item of this.items) {
      const event = createEvent({ invocationId: context.invocationId, author: this.name, branch: context.branch, content: { role: 'model', parts: [{ text: item.text }] } });
      if (item.escalate) {
        event.actions.escalate = true;
      }
      this.produced.push(item.text);
      yield event;
    }
  }
}

/** 根のエージェントを Runner で回し、質問を前から順にする。出来事を質問ごとに集める */
async function ask(root: BaseAgent, questions: string[]) {
  const runner = new InMemoryRunner({ agent: root, appName: 'app' });
  await runner.sessionService.createSession({ appName: 'app', userId: 'u1', sessionId: 's1' });
  const turns: Event[][] = [];
  for (const question of questions) {
    const events: Event[] = [];
    for await (const event of runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user(question) })) {
      events.push(event);
    }
    turns.push(events);
  }
  const session = await runner.sessionService.getSession({ appName: 'app', userId: 'u1', sessionId: 's1' });
  return { turns, session: session! };
}

describe('SequentialAgent（順に）', () => {
  test('子を前から 1 人ずつ回し、出来事をそのまま流す', async () => {
    const a = agent('a', [say('A です')]);
    const b = agent('b', [say('B です')]);
    const root = new SequentialAgent({ name: 'pipeline', subAgents: [a, b] });
    const { turns } = await ask(root, ['はじめて']);
    expect(turns[0]!.map((e) => `${e.author}:${textOf(e)}`)).toEqual(['a:A です', 'b:B です']);
  });

  test('モデルを持たない。subAgents の親は SequentialAgent', () => {
    const a = agent('a');
    const root = new SequentialAgent({ name: 'pipeline', subAgents: [a] });
    expect('model' in root).toBe(false);
    expect(a.parentAgent).toBe(root);
    expect(isSequentialAgent(root)).toBe(true);
    expect(isSequentialAgent(a)).toBe(false);
  });

  test('後の子は、前の子の発言を For context: で読む', async () => {
    const a = agent('a', [say('下書き：秋の空')]);
    const b = agent('b', [say('直した')]);
    await ask(new SequentialAgent({ name: 'pipeline', subAgents: [a, b] }), ['書いて']);
    expect(textsOf(modelOf(b).requests[0])).toEqual(['書いて', 'For context: | [a] said: 下書き：秋の空']);
  });

  test('outputKey で書いた値を、後の子の指示文の {key} で読める', async () => {
    const a = agent('writer', [say('秋の空')], { outputKey: 'draft' });
    const b = agent('reviewer', [say('よい')], { instruction: '下書きは「{draft}」。' });
    await ask(new SequentialAgent({ name: 'pipeline', subAgents: [a, b] }), ['書いて']);
    expect(modelOf(b).requests[0]!.config?.systemInstruction).toContain('下書きは「秋の空」。');
  });

  test('子が escalate を書いても、順の子は最後まで回る（止めるのは LoopAgent と ParallelAgent だけ）', async () => {
    const a = new ListAgent('a', [{ text: 'a1', escalate: true }]);
    const b = new ListAgent('b', [{ text: 'b1' }]);
    const { turns } = await ask(new SequentialAgent({ name: 'pipeline', subAgents: [a, b] }), ['q']);
    expect(turns[0]!.map(textOf)).toEqual(['a1', 'b1']);
  });

  test('子が 0 人なら、何も出さない', async () => {
    const { turns } = await ask(new SequentialAgent({ name: 'empty' }), ['q']);
    expect(turns[0]).toEqual([]);
  });

  test('はじめから止まっていれば、子を回さない', async () => {
    const a = new ListAgent('a', [{ text: 'a1' }]);
    const root = new SequentialAgent({ name: 'pipeline', subAgents: [a] });
    const controller = new AbortController();
    controller.abort();
    const ctx = new InvocationContext({ invocationId: 'e-1', session: createSession({ id: 's', appName: 'app' }), abortSignal: controller.signal });
    const events: Event[] = [];
    for await (const event of root.runAsync(ctx)) events.push(event);
    expect(events).toEqual([]);
    expect(a.started).toEqual([]);
  });

  test('呼ぶ側が途中で break すると、後の子は動かない', async () => {
    const a = new ListAgent('a', [{ text: 'a1' }]);
    const b = new ListAgent('b', [{ text: 'b1' }]);
    const root = new SequentialAgent({ name: 'pipeline', subAgents: [a, b] });
    const ctx = new InvocationContext({ invocationId: 'e-1', session: createSession({ id: 's', appName: 'app' }) });
    for await (const event of root.runAsync(ctx)) {
      expect(textOf(event)).toBe('a1');
      break;
    }
    expect(b.started).toEqual([]);
  });

  test('子に移す道具は付かない（親が LlmAgent でないので、移せる相手は 0 人）', async () => {
    const a = agent('a', [say('A')]);
    const b = agent('b', [say('B')]);
    await ask(new SequentialAgent({ name: 'pipeline', subAgents: [a, b] }), ['q']);
    expect(getTransferTargets(a)).toEqual([]);
    expect(modelOf(a).requests[0]!.toolsDict).toEqual({});
  });

  test('次の質問も、根の SequentialAgent が最初から回す', async () => {
    const a = agent('a', [say('A1'), say('A2')]);
    const b = agent('b', [say('B1'), say('B2')]);
    const { turns } = await ask(new SequentialAgent({ name: 'pipeline', subAgents: [a, b] }), ['1 つ目', '2 つ目']);
    expect(turns[1]!.map((e) => `${e.author}:${textOf(e)}`)).toEqual(['a:A2', 'b:B2']);
  });

  test('出来事は、根の Runner がセッションに足してから次へ進む（後の子の依頼に入っている）', async () => {
    const a = agent('a', [say('A')]);
    const b = agent('b', [say('B')]);
    const { session } = await ask(new SequentialAgent({ name: 'pipeline', subAgents: [a, b] }), ['q']);
    expect(session.events.map((e) => e.author)).toEqual(['user', 'a', 'b']);
  });
});

describe('ParallelAgent（同時に）', () => {
  test('子ごとに枝（branch）を付けた箱で回す。枝は「親の名前.子の名前」', async () => {
    const a = new ListAgent('a', [{ text: 'a1' }]);
    const b = new ListAgent('b', [{ text: 'b1' }]);
    const { turns } = await ask(new ParallelAgent({ name: 'fanout', subAgents: [a, b] }), ['q']);
    expect(a.started).toEqual(['fanout.a']);
    expect(b.started).toEqual(['fanout.b']);
    expect(turns[0]!.map((e) => `${e.branch}:${textOf(e)}`).sort()).toEqual(['fanout.a:a1', 'fanout.b:b1']);
  });

  test('箱に枝があれば、その下に足す', async () => {
    const a = new ListAgent('a', [{ text: 'a1' }]);
    const root = new ParallelAgent({ name: 'fanout', subAgents: [a] });
    const ctx = new InvocationContext({ invocationId: 'e-1', session: createSession({ id: 's', appName: 'app' }), branch: 'outer' });
    for await (const _ of root.runAsync(ctx)) {
      // 回すだけ
    }
    expect(a.started).toEqual(['outer.fanout.a']);
  });

  test('LlmAgent の出来事（モデルの返事・関数の結果）に、箱の枝が付く', async () => {
    const tool = new FunctionTool({ name: 'echo', description: 'echo', parameters: z.object({}), execute: () => 'ok' });
    const a = agent('a', [call('echo'), say('A')], { tools: [tool] });
    const { turns } = await ask(new ParallelAgent({ name: 'fanout', subAgents: [a] }), ['q']);
    expect(turns[0]!.map((e) => e.branch)).toEqual(['fanout.a', 'fanout.a', 'fanout.a']);
  });

  test('兄弟の枝の出来事は、依頼に入らない。枝の無い質問は入る', async () => {
    const tool = new FunctionTool({ name: 'echo', description: 'echo', parameters: z.object({}), execute: () => 'ok' });
    const a = agent('a', [call('echo'), say('A の案')], { tools: [tool] });
    const b = agent('b', [say('B の案')]);
    const { session } = await ask(new ParallelAgent({ name: 'fanout', subAgents: [a, b] }), ['案を出して']);
    // a の 2 回目の依頼を作る前に、b の案はもうセッションに入っている
    const bIndex = session.events.findIndex((e) => textOf(e) === 'B の案');
    const aAnswerIndex = session.events.findIndex((e) => textOf(e) === 'A の案');
    expect(bIndex).toBeGreaterThan(0);
    expect(bIndex).toBeLessThan(aAnswerIndex);
    // それでも、a の依頼には入らない
    expect(modelOf(a).requests).toHaveLength(2);
    expect(textsOf(modelOf(a).requests[1])).toEqual(['案を出して', '', '']);
    expect(textsOf(modelOf(b).requests[0])).toEqual(['案を出して']);
  });

  test('ParallelAgent の後の子（枝なし）は、両方の枝の出来事を読む', async () => {
    const a = agent('a', [say('A の案')]);
    const b = agent('b', [say('B の案')]);
    const judge = agent('judge', [say('A にする')]);
    const root = new SequentialAgent({ name: 'pipeline', subAgents: [new ParallelAgent({ name: 'fanout', subAgents: [a, b] }), judge] });
    await ask(root, ['案を出して']);
    expect(textsOf(modelOf(judge).requests[0])!.sort()).toEqual(
      ['案を出して', 'For context: | [a] said: A の案', 'For context: | [b] said: B の案'].sort(),
    );
  });

  test('子のモデルは同時に動く（2 人とも始まってから、終わる）', async () => {
    const log: string[] = [];
    const a = new LlmAgent({ name: 'a', model: new SlowLlm(40, [say('A')], log) });
    const b = new LlmAgent({ name: 'b', model: new SlowLlm(40, [say('B')], log) });
    (a.model as { model: string }).model = 'a';
    (b.model as { model: string }).model = 'b';
    await ask(new ParallelAgent({ name: 'fanout', subAgents: [a, b] }), ['q']);
    expect(log.slice(0, 2).sort()).toEqual(['start a', 'start b']);
  });

  test('1 つの枝は、出した出来事が受け取られるまで、次へ進まない', async () => {
    const a = new ListAgent('a', [{ text: 'a1' }, { text: 'a2' }]);
    const b = new ListAgent('b', [{ text: 'b1' }, { text: 'b2' }]);
    const root = new ParallelAgent({ name: 'fanout', subAgents: [a, b] });
    const ctx = new InvocationContext({ invocationId: 'e-1', session: createSession({ id: 's', appName: 'app' }) });
    const seen: string[] = [];
    for await (const event of root.runAsync(ctx)) {
      seen.push(textOf(event)!);
      break;
    }
    expect(seen).toEqual(['a1']);
    // 1 つ受け取って止めたので、どちらの枝も 2 つ目を作っていない（b は 1 つ目だけ、先に頼まれていた）
    expect(a.produced).toEqual(['a1']);
    expect(b.produced).toEqual(['b1']);
  });

  test('直の子が escalate を書いたら、兄弟を止めて終わる', async () => {
    const a = new ListAgent('a', [{ text: 'a1', escalate: true }, { text: 'a2' }]);
    const b = new ListAgent('b', [{ text: 'b1' }, { text: 'b2' }, { text: 'b3' }]);
    const { turns } = await ask(new ParallelAgent({ name: 'fanout', subAgents: [a, b] }), ['q']);
    const texts = turns[0]!.map(textOf);
    expect(texts).toContain('a1');
    expect(texts).not.toContain('a2');
    expect(texts).not.toContain('b3');
  });

  test('止める合図は、子の箱にだけ届く（親の abortSignal は変えない）', async () => {
    const signals: (AbortSignal | undefined)[] = [];
    class Peek extends BaseAgent {
      protected override async *runAsyncImpl(context: InvocationContext): AsyncGenerator<Event, void, void> {
        signals.push(context.abortSignal);
        yield createEvent({ invocationId: context.invocationId, author: this.name, branch: context.branch, content: { role: 'model', parts: [{ text: 'x' }] } });
        yield createEvent({ invocationId: context.invocationId, author: this.name, branch: context.branch, content: { role: 'model', parts: [{ text: 'y' }] } });
      }
    }
    const parent = new AbortController();
    const root = new ParallelAgent({ name: 'fanout', subAgents: [new Peek({ name: 'p' })] });
    const ctx = new InvocationContext({ invocationId: 'e-1', session: createSession({ id: 's', appName: 'app' }), abortSignal: parent.signal });
    for await (const _ of root.runAsync(ctx)) {
      break;
    }
    expect(signals[0]).not.toBe(parent.signal);
    expect(signals[0]!.aborted).toBe(true);
    expect(parent.signal.aborted).toBe(false);
  });

  test('枝の 1 つが投げたら、呼ぶ側まで届く', async () => {
    const a = agent('a', []); // 台本が空なので、ScriptedLlm が投げる → LlmAgent が errorCode の出来事にする
    class Boom extends BaseAgent {
      protected override async *runAsyncImpl(): AsyncGenerator<Event, void, void> {
        throw new Error('boom');
      }
    }
    await expect(ask(new ParallelAgent({ name: 'fanout', subAgents: [a, new Boom({ name: 'boom' })] }), ['q'])).rejects.toThrow('boom');
  });

  test('isParallelAgent', () => {
    expect(isParallelAgent(new ParallelAgent({ name: 'p' }))).toBe(true);
    expect(isParallelAgent(new SequentialAgent({ name: 's' }))).toBe(false);
  });
});

describe('LoopAgent（繰り返し）', () => {
  test('maxIterations 回、子を前から順に回す', async () => {
    const a = new ListAgent('a', [{ text: 'a' }]);
    const b = new ListAgent('b', [{ text: 'b' }]);
    const { turns } = await ask(new LoopAgent({ name: 'loop', subAgents: [a, b], maxIterations: 3 }), ['q']);
    expect(turns[0]!.map(textOf)).toEqual(['a', 'b', 'a', 'b', 'a', 'b']);
  });

  test('maxIterations を渡さなければ、Number.MAX_SAFE_INTEGER（実質、止まらない）', () => {
    expect(new LoopAgent({ name: 'loop' }).maxIterations).toBe(Number.MAX_SAFE_INTEGER);
    expect(new LoopAgent({ name: 'loop', maxIterations: 2 }).maxIterations).toBe(2);
  });

  test('子の出来事に escalate があれば、その子が終わった所で止まる（後の子は回らない）', async () => {
    const a = new ListAgent('a', [{ text: 'a1', escalate: true }, { text: 'a2' }]);
    const b = new ListAgent('b', [{ text: 'b1' }]);
    const { turns } = await ask(new LoopAgent({ name: 'loop', subAgents: [a, b], maxIterations: 5 }), ['q']);
    expect(turns[0]!.map(textOf)).toEqual(['a1', 'a2']);
    expect(b.started).toEqual([]);
  });

  test('exit_loop を呼んだら止まる。LlmAgent も、結果をまとめに行かない', async () => {
    const writer = agent('writer', [say('案 1'), say('案 2')]);
    const critic = agent('critic', [say('もっと短く'), call('exit_loop')], { tools: [EXIT_LOOP] });
    const { turns } = await ask(new LoopAgent({ name: 'loop', subAgents: [writer, critic], maxIterations: 5 }), ['書いて']);
    expect(turns[0]!.map((e) => `${e.author}:${textOf(e) || e.content?.parts?.[0]?.functionCall?.name || e.content?.parts?.[0]?.functionResponse?.name}`)).toEqual([
      'writer:案 1',
      'critic:もっと短く',
      'writer:案 2',
      'critic:exit_loop',
      'critic:exit_loop',
    ]);
    expect(modelOf(critic).requests).toHaveLength(2);
    const last = turns[0]!.at(-1)!;
    expect(last.actions.escalate).toBe(true);
    expect(last.actions.skipSummarization).toBe(true);
  });

  test('2 回目の writer の依頼には、1 回目のやり取りが入る（同じセッションを読む）', async () => {
    const writer = agent('writer', [say('案 1'), say('案 2')]);
    const critic = agent('critic', [say('もっと短く'), call('exit_loop')], { tools: [EXIT_LOOP] });
    await ask(new LoopAgent({ name: 'loop', subAgents: [writer, critic], maxIterations: 5 }), ['書いて']);
    expect(textsOf(modelOf(writer).requests[1])).toEqual(['書いて', '案 1', 'For context: | [critic] said: もっと短く']);
  });

  test('ほかの道具でも、actions.escalate を書けば止まる', async () => {
    const stop = new FunctionTool({
      name: 'stop',
      description: 'stop',
      parameters: z.object({}),
      execute: (_args, toolContext) => {
        toolContext!.actions.escalate = true;
        return 'stopped';
      },
    });
    const a = agent('a', [call('stop'), say('止めた')], { tools: [stop] });
    const { turns } = await ask(new LoopAgent({ name: 'loop', subAgents: [a], maxIterations: 5 }), ['q']);
    // skipSummarization を書いていないので、a はモデルをもう 1 回呼んでから、ループが止まる
    expect(turns[0]!.map((e) => textOf(e) || e.content?.parts?.[0]?.functionCall?.name || 'result')).toEqual(['stop', 'result', '止めた']);
    expect(modelOf(a).requests).toHaveLength(2);
  });

  test('止めないと、maxIterations まで回る', async () => {
    const a = agent('a', [say('1'), say('2')]);
    const { turns } = await ask(new LoopAgent({ name: 'loop', subAgents: [a], maxIterations: 2 }), ['q']);
    expect(turns[0]!.map(textOf)).toEqual(['1', '2']);
  });

  test('子が 0 人なら、何も出さない', async () => {
    const { turns } = await ask(new LoopAgent({ name: 'loop', maxIterations: 3 }), ['q']);
    expect(turns[0]).toEqual([]);
  });

  test('isLoopAgent', () => {
    expect(isLoopAgent(new LoopAgent({ name: 'l' }))).toBe(true);
    expect(isLoopAgent(new ParallelAgent({ name: 'p' }))).toBe(false);
  });
});

describe('exit_loop（ExitLoopTool）', () => {
  test('宣言は、名前と説明だけ（引数なし）', () => {
    expect(EXIT_LOOP).toBeInstanceOf(ExitLoopTool);
    expect(EXIT_LOOP._getDeclaration()).toEqual({
      name: 'exit_loop',
      description: 'Exits the loop.\n\nCall this function only when you are instructed to do so.',
    });
  });

  test('escalate と skipSummarization を書いて、空の文字を返す', async () => {
    const toolContext = new Context();
    expect(await EXIT_LOOP.runAsync({ args: {}, toolContext })).toBe('');
    expect(toolContext.actions.escalate).toBe(true);
    expect(toolContext.actions.skipSummarization).toBe(true);
  });
});

describe('枝（branch）', () => {
  test('isSegmentPrefix: 同じ枝・上の枝・枝なしは見える。兄弟と下の枝は見えない', () => {
    expect(isSegmentPrefix('p.a', 'p.a')).toBe(true);
    expect(isSegmentPrefix('p.a', 'p')).toBe(true);
    expect(isSegmentPrefix('p.a', '')).toBe(true);
    expect(isSegmentPrefix('p.a', 'p.b')).toBe(false);
    expect(isSegmentPrefix('p', 'p.a')).toBe(false);
    expect(isSegmentPrefix('p.ab', 'p.a')).toBe(false);
  });

  test('getContents に枝を渡さなければ、全部の枝を読む（第 14 回までと同じ）', () => {
    const events = [
      createEvent({ invocationId: 'e', author: 'user', content: user('q') }),
      createEvent({ invocationId: 'e', author: 'a', branch: 'p.a', content: { role: 'model', parts: [{ text: 'A' }] } }),
      createEvent({ invocationId: 'e', author: 'b', branch: 'p.b', content: { role: 'model', parts: [{ text: 'B' }] } }),
    ];
    expect(getContents(events, 'a').length).toBe(3);
    expect(getContents(events, 'a', 'p.a').map((c) => c.parts?.[0]?.text)).toEqual(['q', 'A']);
  });
});
