// 第 15 回: 子を同時に回す ParallelAgent。モデルを持たない（入れ物のエージェント）。
// 本物では adk-js/core/src/agents/parallel_agent.ts の class ParallelAgent（55〜149 行）。中身は runAsyncImpl（61〜141 行）:
//   子ごとに、枝（branch）と止める合図を付けた箱を作り（createBranchCtxForSubAgent。93〜98 行 → 192〜208 行）、
//   子の runAsync を全部はじめて（103 行）、mergeAgentRuns（107〜109 行 → 253〜293 行）で 1 本の流れにまとめて yield する（118 行）。
// mergeAgentRuns は、子ごとに「次の出来事」を 1 つずつ待ち（nextAgentRunStep。215〜225 行）、Promise.race で先に来たものを流す（268 行）。
// 流した子の次は、流し終えてから頼む（281 行）。だから、1 つの子は、出した出来事が受け取られるまで先へ進まない。
// 直の子の出来事に escalate があれば、そこで終わり、兄弟を止める（277〜279 行・286〜291 行）。
//
// 第 27 回: 子の 1 人が答えを待って止まっても、兄弟は最後まで回す。そのあと「終わった」を書かずに終わる（PauseTracker。本物の 84・114・128〜140 行）。
//
// 第 28 回: 控えがあれば続き。もう終わった子は飛ばし、残りの子だけを回す（loadAgentState・endOfAgents。68〜77・88〜104 行）。
//
// 本物との違い: 本物の Aclosing（utils/context_utils.ts）の代わりに、AsyncGenerator の return() で閉じる。声の会話（runLiveImpl）は、本物でも未対応（147 行）。
// 本物の v2.6.0 では、このクラスに @deprecated が付いている（46〜54 行。Workflow を使うように、と書いてある）。
import type { Event } from '../events/event.ts';
import { BaseAgent } from './base_agent.ts';
import { InvocationContext, PauseTracker, createBaseAgentState } from './invocation_context.ts';

/** ParallelAgent に付ける印（本物の 21 行） */
const PARALLEL_AGENT_SIGNATURE_SYMBOL = Symbol.for('google.adk.parallelAgent');

/** ParallelAgent か（本物の 28〜35 行） */
export function isParallelAgent(obj: unknown): obj is ParallelAgent {
  return (
    typeof obj === 'object' &&
    obj !== null &&
    PARALLEL_AGENT_SIGNATURE_SYMBOL in obj &&
    (obj as Record<symbol, unknown>)[PARALLEL_AGENT_SIGNATURE_SYMBOL] === true
  );
}

/** 子を同時に回し、出来事を、来た順に 1 本にまとめて流す */
export class ParallelAgent extends BaseAgent {
  readonly [PARALLEL_AGENT_SIGNATURE_SYMBOL] = true;

  protected override async *runAsyncImpl(context: InvocationContext): AsyncGenerator<Event, void, void> {
    if (context.abortSignal?.aborted || this.subAgents.length === 0) {
      return;
    }

    const agentState = this.loadAgentState(context);
    if (context.isResumable && agentState === undefined) {
      context.setAgentState(this.name, { agentState: createBaseAgentState() });
      yield this.createAgentStateEvent(context);
      if (context.abortSignal?.aborted) {
        return;
      }
    }

    const directSubAgentNames = new Set(this.subAgents.map((subAgent) => subAgent.name));
    const branchAbort = createBranchAbort(context.abortSignal);
    let escalated = false;
    const pauseTracker = new PauseTracker();
    try {
      const agentRuns: AsyncGenerator<Event, void, void>[] = [];
      for (const subAgent of this.subAgents) {
        // 第 28 回: 続きなら、子の控えを消さない
        if (agentState === undefined) {
          context.setAgentState(subAgent.name);
          context.resetSubAgentStates(subAgent.name);
        }

        // 子ごとに、枝と止める合図を付けた箱を作る
        const subAgentCtx = createBranchCtxForSubAgent({
          agent: this,
          subAgent,
          originalContext: context,
          abortSignal: branchAbort.controller.signal,
        });
        // 第 28 回: もう「終わった」と書かれた子は、回さない
        const isFinished = Object.hasOwn(subAgentCtx.endOfAgents, subAgent.name) && subAgentCtx.endOfAgents[subAgent.name];
        if (!isFinished) {
          // 呼ぶだけ。async * の中身は、mergeAgentRuns が next() を呼んだときに動き出す
          agentRuns.push(subAgent.runAsync(subAgentCtx));
        }
      }

      for await (const event of mergeAgentRuns(agentRuns, branchAbort.controller, directSubAgentNames)) {
        if (context.abortSignal?.aborted) {
          return;
        }

        pauseTracker.observe(context, event);
        if (asksThisAgentToExit(event, directSubAgentNames)) {
          escalated = true;
        }
        yield event;

        if (context.abortSignal?.aborted) {
          return;
        }
      }
    } finally {
      branchAbort.dispose();
    }

    // 第 27 回: 子の誰かが答えを待っているなら、「終わった」とは書かない
    if (pauseTracker.shouldPause || context.abortSignal?.aborted) {
      return;
    }

    const allSubAgentsFinished = this.subAgents.every(
      (subAgent) => Object.hasOwn(context.endOfAgents, subAgent.name) && context.endOfAgents[subAgent.name],
    );
    if (context.isResumable && (escalated || allSubAgentsFinished)) {
      context.setAgentState(this.name, { endOfAgent: true });
      yield this.createAgentStateEvent(context);
    }
  }
}

interface BranchAbort {
  readonly controller: AbortController;
  readonly dispose: () => void;
}

/**
 * 子たちのための、止める合図を作る。親の合図が止まれば、こちらも止まる。
 * こちらを止めても、親の合図は止まらない（途中で抜けたときに兄弟だけを止めるため）。本物の 161〜180 行。
 */
function createBranchAbort(parentSignal?: AbortSignal): BranchAbort {
  const controller = new AbortController();
  if (!parentSignal) {
    return { controller, dispose: () => {} };
  }
  if (parentSignal.aborted) {
    controller.abort(parentSignal.reason);
    return { controller, dispose: () => {} };
  }
  const onParentAbort = () => {
    controller.abort(parentSignal.reason);
  };
  parentSignal.addEventListener('abort', onParentAbort, { once: true });
  return {
    controller,
    dispose: () => {
      parentSignal.removeEventListener('abort', onParentAbort);
    },
  };
}

interface CreateBranchContextParams {
  readonly agent: BaseAgent;
  readonly subAgent: BaseAgent;
  readonly originalContext: InvocationContext;
  readonly abortSignal: AbortSignal;
}

/** 子のための箱。中身は写し、枝（親の枝.自分の名前.子の名前）と止める合図だけを差し替える（本物の 192〜208 行） */
function createBranchCtxForSubAgent({ agent, subAgent, originalContext, abortSignal }: CreateBranchContextParams): InvocationContext {
  const branchSuffix = `${agent.name}.${subAgent.name}`;
  const branch = originalContext.branch ? `${originalContext.branch}.${branchSuffix}` : branchSuffix;

  return new InvocationContext({
    ...originalContext,
    branch,
    abortSignal,
  });
}

interface AgentRunStep {
  readonly result: IteratorResult<Event, void>;
  readonly index: number;
}

/** 子 1 人の、次の出来事を待つ約束。どの子のものかを index で覚えておく（本物の 215〜225 行） */
function nextAgentRunStep(run: AsyncGenerator<Event, void, void>, index: number): Promise<AgentRunStep> {
  const promise = run.next().then((result) => ({ result, index }));
  // 待っている間に失敗しても、Node の unhandledRejection にならないように、すぐに catch を付けておく
  void promise.catch(() => {});
  return promise;
}

/** 直の子が escalate を書いた出来事か（本物の 227〜236 行） */
function asksThisAgentToExit(event: Event, directSubAgentNames: ReadonlySet<string>): boolean {
  return Boolean(event.actions.escalate && event.author !== undefined && directSubAgentNames.has(event.author));
}

/**
 * 子たちの出来事の流れを、来た順に 1 本にまとめる（本物の 253〜293 行）。
 * 子ごとに次を 1 つだけ待ち、流し終えてから、その子の次を頼む。
 */
async function* mergeAgentRuns(
  agentRuns: AsyncGenerator<Event, void, void>[],
  branchAbortController: AbortController,
  directSubAgentNames: ReadonlySet<string>,
): AsyncGenerator<Event, void, void> {
  const pendingPromises = new Map<number, Promise<AgentRunStep>>();
  let completedNormally = false;

  try {
    for (const [index, run] of agentRuns.entries()) {
      pendingPromises.set(index, nextAgentRunStep(run, index));
    }

    while (pendingPromises.size > 0) {
      // どれか 1 人の次の出来事が来るまで待つ
      const { result, index } = await Promise.race(pendingPromises.values());

      if (result.done) {
        pendingPromises.delete(index);
        await agentRuns[index]!.return(undefined);
        continue;
      }

      yield result.value;
      if (asksThisAgentToExit(result.value, directSubAgentNames)) {
        return;
      }

      // 流し終えてから、その子の次を頼む
      pendingPromises.set(index, nextAgentRunStep(agentRuns[index]!, index));
    }

    completedNormally = true;
  } finally {
    if (!completedNormally) {
      // 途中で終わった（escalate・呼ぶ側の break・失敗）なら、先に兄弟を止めてから閉じる
      branchAbortController.abort();
    }
    await Promise.allSettled(agentRuns.map((run) => run.return(undefined)));
  }
}
