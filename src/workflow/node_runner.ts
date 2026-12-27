// 第 30 回: ノードを 1 つ動かす係。
// 本物では adk-js/core/src/workflow/node_runner.ts の executeChildNode（104〜131 行）・runChildNode（141〜316 行）・runOnce（398〜553 行）。
// 本物にも NodeRunner というクラスは無い。node_runner.ts という名前のファイルの、関数。
//
// すること: 箱を作る → ノードの run を回す → 出来事を 1 つずつ見て、箱に控え、通り道へ流す → 箱を返す（失敗なら投げる）。
// しないこと: 状態（NodeState.status）を書くこと。それは呼ぶ側の仕事。
//
// 第 32 回: 枝（useSubBranch・overrideBranch）と、Workflow が渡す止める合図（abortSignal）を足した（本物の 157〜187 行）。
// どちらも、子に渡す 1 回の実行の箱（InvocationContext）を写して入れる。どちらも替わらなければ、親のものをそのまま渡す。
//
// 第 33 回: 人の返事（resumeInputs）を、子に渡す（本物の 194 行）。
//
// 本物との違い: やり直し（retryConfig。第 34 回）・ノードの前後のプラグイン・子の出力を親の出力にする useAsOutput・
// 会話の範囲（isolationScope）・実行の記録（telemetry）・続きから動かすときのための入力の控え（第 34 回）は、まだ無い。
import { InvocationContext } from '../agents/invocation_context.ts';
import type { Event } from '../events/event.ts';
import type { BaseNode } from './base_node.ts';
import { createSubBranch } from './branch_path.ts';
import { InvocationAbortedError, NodeReportedError, NodeTimeoutError } from './errors.ts';
import { NodeContext } from './node_context.ts';
import { createNodeState } from './node_state.ts';
import type { NodeState } from './node_state.ts';
import { NodeStatus } from './node_status.ts';

/** ctx.runNode に渡せる設定（本物の 32〜60 行のうち、5 つ） */
export interface RunNodeOptions {
  /** 道と author に使う名前。省けば、ノードの名前 */
  nodeName?: string;
  /** 何回目の実行か。省けば、ノードの名前 */
  runId?: string;
  /** 第 32 回: 自分だけの枝で動かすか */
  useSubBranch?: boolean;
  /** 第 32 回: 動かす枝を、じかに決める。useSubBranch より強い */
  overrideBranch?: string;
  /** 第 32 回: 道を、じかに決める */
  overrideNodePath?: string;
}

export interface ExecuteChildNodeParams {
  /** 頼んだ側の箱 */
  parent: NodeContext;
  node: BaseNode;
  input: unknown;
  options?: RunNodeOptions;
  /** 第 32 回: 止める合図。省けば、頼んだ側の実行のもの。Workflow が、兄弟を止めるために渡す */
  abortSignal?: AbortSignal;
  /** 呼ぶ側が持っている、状態の控え */
  nodeState?: NodeState;
  /** 第 33 回: 人の返事。省けば、頼んだ側のものを、そのまま渡す */
  resumeInputs?: Record<string, unknown>;
}

export async function executeChildNode(params: ExecuteChildNodeParams): Promise<NodeContext> {
  const { parent, node, input, options = {} } = params;
  const nodeName = options.nodeName ?? node.name;
  const nodePath = options.overrideNodePath ?? (parent.nodePath ? `${parent.nodePath}.${nodeName}` : nodeName);
  const runId = options.runId ?? nodeName;

  let branch = parent.branch;
  if (options.overrideBranch !== undefined) {
    branch = options.overrideBranch;
  } else if (options.useSubBranch) {
    branch = createSubBranch(parent.branch, { name: nodeName, runId: options.runId });
  }

  const abortSignal = params.abortSignal ?? parent.invocationContext.abortSignal;
  const unchanged = branch === parent.invocationContext.branch && abortSignal === parent.invocationContext.abortSignal;

  const child = new NodeContext({
    invocationContext: unchanged
      ? parent.invocationContext
      : new InvocationContext({ ...parent.invocationContext, branch, abortSignal }),
    channel: parent.channel,
    nodePath,
    runId,
    resumeInputs: params.resumeInputs ?? parent.resumeInputs,
  });
  const nodeState = params.nodeState ?? createNodeState({ status: NodeStatus.RUNNING, input, runId });
  child.attemptCount = nodeState.attemptCount;

  await runOnce({ node, child, input, nodeName });
  failIfNodeReportedError(child, nodeName);
  return child;
}

/** エラーの出来事を出して、何も残さなかったら、投げたのと同じにする。何か残したら、立ち直ったと見なす（本物の 326〜339 行） */
function failIfNodeReportedError(child: NodeContext, nodeName: string): void {
  const reported = child.reportedError;
  if (!reported || child.output !== undefined || child.route !== undefined || child.interruptIds.length > 0) {
    return;
  }
  throw new NodeReportedError({ nodeName, ...reported });
}

interface RunOnceParams {
  node: BaseNode;
  child: NodeContext;
  input: unknown;
  nodeName: string;
}

/** ノードの run を、終わりまで 1 回回す */
async function runOnce({ node, child, input, nodeName }: RunOnceParams): Promise<void> {
  const consume = async (event: Event): Promise<void> => {
    enrichEvent(event, child, nodeName);
    if (event.output !== undefined) {
      child.output = event.output;
    }
    if (event.route !== undefined) {
      child.route = event.route;
    }
    if (event.errorCode !== undefined) {
      child.reportedError = { errorCode: event.errorCode, errorMessage: event.errorMessage };
    }
    for (const id of event.longRunningToolIds ?? []) {
      if (!child.interruptIds.includes(id)) {
        child.interruptIds.push(id);
      }
    }
    if (event.partial) {
      child.channel.push(event);
    } else {
      await child.channel.pushAndWait(event);
    }
  };

  const parentSignal = child.invocationContext.abortSignal;
  if (!node.timeout || node.timeout <= 0) {
    // 時間の決まりが無ければ、そのまま回す。外から止める合図は、ノードに見せるだけ
    child.abortSignal = parentSignal;
    try {
      for await (const event of node.run(child, input)) {
        await consume(event);
      }
    } finally {
      child.abortSignal = undefined;
    }
    return;
  }

  // 時間の決まりがあれば、1 歩ずつ、時計と競争させる（本物の 501〜552 行）
  const timeout = node.timeout;
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  if (parentSignal?.aborted) {
    controller.abort();
  } else {
    parentSignal?.addEventListener('abort', onParentAbort, { once: true });
  }
  let deadlineFired = false;
  const timer = setTimeout(() => {
    deadlineFired = true;
    controller.abort();
  }, timeout * 1000);
  child.abortSignal = controller.signal;

  const aborted = new Promise<never>((_, reject) => {
    const fail = () =>
      reject(
        deadlineFired
          ? new NodeTimeoutError({ nodeName, timeout })
          : new InvocationAbortedError(`Invocation aborted while running node '${nodeName}'.`),
      );
    if (controller.signal.aborted) {
      fail();
    } else {
      controller.signal.addEventListener('abort', fail, { once: true });
    }
  });

  const iterator = node.run(child, input)[Symbol.asyncIterator]();
  try {
    let result = await Promise.race([iterator.next(), aborted]);
    while (!result.done) {
      await Promise.race([consume(result.value), aborted]);
      result = await Promise.race([iterator.next(), aborted]);
    }
  } finally {
    clearTimeout(timer);
    parentSignal?.removeEventListener('abort', onParentAbort);
    child.abortSignal = undefined;
    // ノードの finally を動かす。待たない（止まらないノードに、付き合わないため）
    void Promise.resolve(iterator.return?.(undefined)).catch(() => {});
  }
}

/** 誰の・どの実行の出来事かを埋める。道（path）だけは、ノードに書かせず、いつも本当のものにする（本物の 605〜629 行） */
function enrichEvent(event: Event, child: NodeContext, nodeName: string): void {
  event.author ||= nodeName;
  event.invocationId ||= child.invocationId;
  event.nodeInfo = { ...event.nodeInfo, path: child.nodePath };
  if (child.branch !== undefined && event.branch === undefined) {
    event.branch = child.branch;
  }
}
