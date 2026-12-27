// 第 32 回: グラフを回す係 Workflow。
// 本物では adk-js/core/src/workflow/workflow.ts の class LoopState（96〜125 行）・Workflow（148〜795 行）・isWorkflow（805〜812 行）・createWorkflowAbort（820〜838 行）。
//
// Workflow もノード。中身（runImpl）が、グラフを回すループ:
//   始める … START の先のノードに、整理券（Trigger）を積む（seedStartTriggers）
//   回す　 … 整理券のあるノードを、待たずに全部始める（scheduleReadyNodes）→ どれか 1 つが終わるのを待つ（Promise.race）
//   　　　 → 終わったノードの札（route）から次を引き、また整理券を積む（handleCompletion → bufferDownstreamTriggers）
//   　　　 ・次が合流（requiresAllPredecessors）なら、前の全員が終わるまで、積まない（bufferBarrierTrigger）
//   終える … 終わりのノードの出力を、自分の出力にする（finalize）
//
// 第 33 回: 人の返事で、続きを動かす。始める前に、Session の出来事から返事を読み（applyResumeInputs。306〜317 行）、
// 聞いたノードの番が来たら、動かさずに、返事をそのノードの出力にする（startNodeTask の中。475〜503 行）。
//
// 第 34 回: 始める前に、出来事からノードごとの控えを組み立て直す（rehydrate。235〜249 行）。
// ノードの番が来たら、まず控えを見る。結果が残っていれば、動かさずに、それを使う（startNodeTask の中。458〜473 行）。
// 失敗のやり直しは、ここではなく、ノードを動かす係（node_runner.ts）がする。
//
// 本物との違い:
//   - 1 つの実行の範囲は、実行の id で決める。本物は、番ごとに id を新しくし、「待ちで終わった番」をつなげて決める（eventsForCurrentRun）
//   - グラフの代わりに関数で書く dynamicEntry と、出力が出るまで待つ waitForOutput は無い
//   - 失敗を出来事にして流す所（reportNodeError）は無い。投げるだけ
//   - 番号を振る係（scheduler）・会話の範囲（isolationScope）・実行の記録（telemetry）は無い
import type { Event } from '../events/event.ts';
import { defineStateProperty } from '../sessions/internal_state.ts';
import { BaseNode } from './base_node.ts';
import type { BaseNodeConfig } from './base_node.ts';
import { commonPrefixOf } from './branch_path.ts';
import { createGraphFromEdgeItems } from './graph.ts';
import type { EdgeItem, Graph, RouteValue } from './graph.ts';
import type { NodeContext, NodeResult } from './node_context.ts';
import { executeChildNode } from './node_runner.ts';
import { createNodeState } from './node_state.ts';
import type { NodeState } from './node_state.ts';
import { NodeStatus } from './node_status.ts';
import type { Trigger } from './trigger.ts';
import { isFastForwardable, makeFastForwardResult, reconstructNodeRuns, resolvedInterruptResponses } from './utils/rehydration_utils.ts';
import type { RehydratedNode } from './utils/rehydration_utils.ts';

const WORKFLOW_SIGNATURE_SYMBOL = Symbol.for('google.adk.workflow.workflow');

export type WorkflowConfig = BaseNodeConfig & {
  /** グラフにする、辺の列 */
  edges: EdgeItem[];
  /** 同時に動かすノードの数。省けば、いくらでも */
  maxConcurrency?: number;
};

/** 1 回の実行の間だけの控え。終われば捨てる */
class LoopState {
  /** ノードの名前 → 状態の控え */
  readonly nodes = new Map<string, NodeState>();
  /** ノードの名前 → 最後の出力と、動いた枝 */
  readonly nodeOutputs = new Map<string, unknown>();
  readonly nodeBranches = new Map<string, string>();
  /** ノードの名前 → 整理券の列 */
  readonly triggerBuffer = new Map<string, Trigger[]>();
  /** 合流のノードの名前 → もう届いた、前のノードの名前。動かすときに消す */
  readonly joinArrivals = new Map<string, Set<string>>();
  /** ノードの名前 → 動いている最中の約束 */
  readonly pending = new Map<string, Promise<CompletedTask>>();
  readonly interruptIds = new Set<string>();
  /** 第 34 回: 名前@何回目 → 前の番の出来事から組み立て直した控え */
  rehydrated = new Map<string, RehydratedNode>();
  /** 1 つが失敗したとき、ほかを止める合図 */
  abortSignal?: AbortSignal;
}

interface CompletedTask {
  name: string;
  childCtx?: NodeContext | NodeResult;
  /** 失敗なら、投げられたもの。undefined を投げられても分かるよう、箱に入れる */
  failure?: { error: unknown };
}

export class Workflow extends BaseNode {
  readonly [WORKFLOW_SIGNATURE_SYMBOL] = true;
  readonly graph: Graph;
  readonly maxConcurrency?: number;

  constructor(config: WorkflowConfig) {
    super({ ...config, rerunOnResume: config.rerunOnResume ?? true });
    if (!config.edges?.length) {
      throw new Error(`Workflow "${this.name}" requires "edges".`);
    }
    const { maxConcurrency } = config;
    if (maxConcurrency !== undefined && (!Number.isInteger(maxConcurrency) || maxConcurrency < 1)) {
      throw new Error(`Workflow "${this.name}": "maxConcurrency" must be a positive integer (got ${maxConcurrency}).`);
    }
    this.maxConcurrency = maxConcurrency;
    this.graph = createGraphFromEdgeItems(config.edges);
  }

  /** 子の出来事は、通り道にじかに流れる。だから、ここからは何も yield しない */
  // eslint-disable-next-line require-yield
  protected async *runImpl(ctx: NodeContext, nodeInput: unknown): AsyncGenerator<Event, void, void> {
    const abort = createWorkflowAbort(ctx.invocationContext.abortSignal);
    try {
      const loop = new LoopState();
      loop.abortSignal = abort.controller.signal;
      this.rehydrate(loop, ctx);
      this.seedStartTriggers(loop, nodeInput);
      await this.runLoop(loop, ctx, abort.controller);
      this.finalize(loop, ctx);
    } finally {
      abort.dispose();
    }
  }

  // --- 始める ---

  /** 第 34 回: この実行の、これまでの出来事を読み、ノードごとの控えと、届いた返事を手元に戻す。はじめての番なら、どちらも空 */
  private rehydrate(loop: LoopState, ctx: NodeContext): void {
    const runEvents = ctx.invocationContext.getEvents({ currentInvocation: true });
    loop.rehydrated = reconstructNodeRuns(runEvents, ctx.runPath);
    this.applyResumeInputs(ctx, runEvents);
  }

  /** 第 33 回: 届いた返事を、箱に入れる */
  private applyResumeInputs(ctx: NodeContext, runEvents: readonly Event[]): void {
    for (const [interruptId, response] of resolvedInterruptResponses(runEvents)) {
      defineStateProperty(ctx.resumeInputs, interruptId, response);
    }
  }

  private seedStartTriggers(loop: LoopState, nodeInput: unknown): void {
    const startEdges = this.graph.edges.filter((edge) => edge.fromNode.name === '__START__');
    const useSubBranch = startEdges.length > 1;
    for (const edge of startEdges) {
      this.pushTrigger(loop, edge.toNode.name, { input: nodeInput, useSubBranch });
    }
  }

  // --- 回す ---

  private async runLoop(
    loop: LoopState,
    ctx: NodeContext,
    abortController: AbortController,
  ): Promise<void> {
    for (;;) {
      this.scheduleReadyNodes(loop, ctx);

      if (loop.pending.size === 0) {
        break;
      }

      // 動いているもののうち、いちばん先に終わった 1 つを受け取る
      const result = await Promise.race(loop.pending.values());
      loop.pending.delete(result.name);

      if (result.failure) {
        loop.nodes.get(result.name)!.status = NodeStatus.FAILED;
        await this.cleanupPending(loop, abortController);
        throw result.failure.error;
      }

      this.handleCompletion(loop, result.name, result.childCtx!);
    }
  }

  private scheduleReadyNodes(loop: LoopState, ctx: NodeContext): void {
    for (const nodeName of [...loop.triggerBuffer.keys()]) {
      const waiting = loop.nodes.get(nodeName)?.status === NodeStatus.WAITING;
      if (loop.pending.has(nodeName) || waiting) {
        continue;
      }
      if (this.maxConcurrency !== undefined && loop.pending.size >= this.maxConcurrency) {
        break;
      }
      const trigger = this.popTrigger(loop, nodeName);
      if (trigger) {
        this.startNodeTask(loop, ctx, nodeName, trigger);
      }
    }
  }

  /** ノードを 1 つ始める。終わりは待たず、約束を pending に置く（本物の prepareNodeStateForStarting と startNodeTask） */
  private startNodeTask(
    loop: LoopState,
    ctx: NodeContext,
    nodeName: string,
    trigger: Trigger,
  ): void {
    const node = this.getStaticNode(nodeName);
    const runCounter = (loop.nodes.get(nodeName)?.runCounter ?? 0) + 1;
    const runId = String(runCounter);
    const prior = loop.rehydrated.get(`${nodeName}@${runId}`);
    // 待っていたノードをもう 1 回動かすなら、入力は、そのとき控えたもの
    const input = prior?.input ?? trigger.input;
    const nodeState = createNodeState({ status: NodeStatus.RUNNING, input, runCounter, runId });
    loop.nodes.set(nodeName, nodeState);

    // 第 34 回: もう終わっている。動かさずに、控えの結果を使う
    if (prior && isFastForwardable(prior)) {
      loop.pending.set(nodeName, Promise.resolve({ name: nodeName, childCtx: makeFastForwardResult(ctx, prior) }));
      return;
    }

    // 第 33 回: 聞いたノードに、返事が来ている。中身は動かさず、返事を出力にして、終わったことにする
    const waited = prior !== undefined && prior.interruptIds.size > 0;
    if (waited && !node.rerunOnResume) {
      const values = [...prior.interruptIds].map((id) => ctx.resumeInputs[id]);
      if (values.every((value) => value !== undefined)) {
        const output = values.length === 1 ? values[0] : values;
        const childCtx: NodeResult = { output, branch: prior.branch ?? ctx.branch, interruptIds: [] };
        loop.pending.set(nodeName, Promise.resolve({ name: nodeName, childCtx }));
        return;
      }
    }

    const task: Promise<CompletedTask> = executeChildNode({
      parent: ctx,
      node,
      input,
      abortSignal: loop.abortSignal,
      nodeState,
      // 輪で戻ってきて、新しく始めるときは、返事を渡さない。同じ返事を、もう 1 回使わないように（本物の 523〜527 行）
      resumeInputs: runCounter > 1 && !waited ? {} : undefined,
      options: { runId, useSubBranch: trigger.useSubBranch, overrideBranch: trigger.branch },
    }).then(
      (childCtx) => ({ name: nodeName, childCtx }),
      (error) => ({ name: nodeName, failure: { error } }),
    );
    loop.pending.set(nodeName, task);
  }

  // --- 終わった 1 つを、次につなぐ ---

  private handleCompletion(loop: LoopState, nodeName: string, childCtx: NodeContext | NodeResult): void {
    const nodeState = loop.nodes.get(nodeName)!;
    if (childCtx.interruptIds.length > 0) {
      nodeState.status = NodeStatus.WAITING;
      nodeState.interrupts = [...childCtx.interruptIds];
      childCtx.interruptIds.forEach((id) => loop.interruptIds.add(id));
      return;
    }

    nodeState.status = NodeStatus.COMPLETED;
    if (childCtx.output !== undefined) {
      loop.nodeOutputs.set(nodeName, childCtx.output);
    } else {
      loop.nodeOutputs.delete(nodeName);
    }
    loop.nodeBranches.set(nodeName, childCtx.branch ?? '');

    this.bufferDownstreamTriggers(loop, nodeName, childCtx.output, childCtx.route, childCtx.branch);
  }

  private bufferDownstreamTriggers(
    loop: LoopState,
    nodeName: string,
    output: unknown,
    route: RouteValue | RouteValue[] | undefined,
    branch: string | undefined,
  ): void {
    const nextNodes = this.graph.getNextPendingNodes(nodeName, route ?? null);
    const useSubBranch = nextNodes.length > 1;

    for (const targetName of nextNodes) {
      if (this.getStaticNode(targetName).requiresAllPredecessors) {
        const arrivals = loop.joinArrivals.get(targetName) ?? new Set();
        loop.joinArrivals.set(targetName, arrivals.add(nodeName));
        this.bufferBarrierTrigger(loop, targetName);
      } else {
        this.pushTrigger(loop, targetName, { input: output, useSubBranch, branch });
      }
    }
  }

  /** 前の全員が届いて、終わっていれば、合流のノードの整理券を 1 枚積む。まだなら、何もしない */
  private bufferBarrierTrigger(loop: LoopState, targetName: string): void {
    const predecessors = new Set(
      this.graph.edges
        .filter((edge) => edge.toNode.name === targetName)
        .map((edge) => edge.fromNode.name),
    );
    const arrivals = loop.joinArrivals.get(targetName)!;
    // 届いた後で、もう 1 回動いていることもある。だから、終わっているかも見る
    const ready = [...predecessors].every(
      (name) => arrivals.has(name) && loop.nodes.get(name)?.status === NodeStatus.COMPLETED,
    );
    if (!ready) {
      return;
    }
    this.consumeArrivals(loop, targetName, predecessors, arrivals);

    const outputs: Record<string, unknown> = {};
    for (const name of predecessors) {
      defineStateProperty(outputs, name, loop.nodeOutputs.get(name));
    }
    const branches = [...predecessors].map((name) => loop.nodeBranches.get(name) ?? '');
    this.pushTrigger(loop, targetName, {
      input: outputs,
      useSubBranch: false,
      branch: commonPrefixOf(branches) || undefined,
    });
  }

  /**
   * 使った「届いた」の印を消す。次は、また全員を待つ（本物の 648〜662 行）。
   * 輪の中にあるときだけは、輪がもう動かさない前のノード（輪の前の準備など）の印を、残す。
   */
  private consumeArrivals(loop: LoopState, targetName: string, predecessors: Set<string>, arrivals: Set<string>): void {
    const reachable = this.descendants(targetName);
    if (!reachable.has(targetName)) {
      loop.joinArrivals.delete(targetName);
      return;
    }
    for (const name of predecessors) {
      if (reachable.has(name)) {
        arrivals.delete(name);
      }
    }
  }

  /** そのノードから、辺をたどって行けるノードの名前 */
  private descendants(nodeName: string): ReadonlySet<string> {
    const found = new Set<string>();
    const frontier = [nodeName];
    while (frontier.length > 0) {
      const from = frontier.pop();
      for (const { fromNode, toNode } of this.graph.edges) {
        if (fromNode.name === from && !found.has(toNode.name)) {
          found.add(toNode.name);
          frontier.push(toNode.name);
        }
      }
    }
    return found;
  }

  // --- 終える ---

  private finalize(loop: LoopState, ctx: NodeContext): void {
    if (loop.interruptIds.size > 0) {
      ctx.interruptIds = [...loop.interruptIds];
      return;
    }
    const terminalOutputs = [...this.graph.terminalNodeNames]
      .filter((name) => loop.nodeOutputs.has(name))
      .map((name) => loop.nodeOutputs.get(name));
    if (terminalOutputs.length > 1) {
      throw new Error(
        `Workflow ${this.name}: multiple terminal nodes produced output (${terminalOutputs.length}). ` +
          'A workflow must have at most one terminal output.',
      );
    }
    ctx.output = terminalOutputs[0];
  }

  // --- 小さな道具 ---

  private pushTrigger(loop: LoopState, nodeName: string, trigger: Trigger): void {
    const buffer = loop.triggerBuffer.get(nodeName);
    if (buffer) {
      buffer.push(trigger);
    } else {
      loop.triggerBuffer.set(nodeName, [trigger]);
    }
  }

  private popTrigger(loop: LoopState, nodeName: string): Trigger | undefined {
    const buffer = loop.triggerBuffer.get(nodeName);
    const trigger = buffer?.shift();
    if (buffer?.length === 0) {
      loop.triggerBuffer.delete(nodeName);
    }
    return trigger;
  }

  private getStaticNode(name: string): BaseNode {
    const node = this.graph.nodes.find((n) => n.name === name);
    if (!node) {
      throw new Error(`Node ${name} not found in graph.`);
    }
    return node;
  }

  /** 1 つが失敗したら、動いている兄弟に「止まって」と合図し、終わるのを待つ。合図を見るかは、ノードしだい */
  private async cleanupPending(loop: LoopState, abortController: AbortController): Promise<void> {
    abortController.abort();
    const outstanding = [...loop.pending.values()];
    loop.pending.clear();
    await Promise.allSettled(outstanding);
  }
}

export function isWorkflow(value: unknown): value is Workflow {
  return (
    typeof value === 'object' &&
    value !== null &&
    WORKFLOW_SIGNATURE_SYMBOL in value &&
    value[WORKFLOW_SIGNATURE_SYMBOL] === true
  );
}

/** この Workflow の中だけを止める合図。外から止められたら、それも伝える */
function createWorkflowAbort(parentSignal?: AbortSignal): { controller: AbortController; dispose: () => void } {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  if (parentSignal?.aborted) {
    controller.abort();
  } else {
    parentSignal?.addEventListener('abort', onParentAbort, { once: true });
  }
  return { controller, dispose: () => parentSignal?.removeEventListener('abort', onParentAbort) };
}
