// 第 30 回: ノード 1 回分の箱 NodeContext。
// 本物では adk-js/core/src/workflow/node_context.ts の class NodeContext（79〜337 行）。
//
// 2 つの役目がある。
//   ノードの中身（runImpl）から見ると … 会話・状態を読み、ほかのノードを動かす（runNode）ための入口
//   動かした側から見ると … ノードが残したもの（output・route・interruptIds）を読む所
//
// 第 31 回: runNode に、関数とエージェントもそのまま渡せるようにした。エージェントに渡す箱を返す getInvocationContext（252〜254 行）も足した。
// 第 33 回: 人の返事を読む所 resumeInputs（192〜194 行）と、ノードが残したものだけの形 NodeResult（63〜76 行）を足した。
// 第 34 回: 何回目の実行かまで入れた道 runPath を足した。
//
// 本物との違い: runPath は、本物には無い。本物は、ctx.runNode で動かした子だけ、道（nodePath）そのものに番号を入れる。
// runNode に、道具（BaseTool）は渡せない。
// 番号を振り、続きから動かすときに前の結果を使う係（scheduler）・認証・
// 書いてよい状態の決まり（stateSchema）・出来事をじかに流す emit は、まだ無い。
import type { InvocationContext } from '../agents/invocation_context.ts';
import type { Event } from '../events/event.ts';
import { createEventActions } from '../events/event_actions.ts';
import type { EventActions } from '../events/event_actions.ts';
import type { Session } from '../sessions/session.ts';
import { State } from '../sessions/state.ts';
import type { AsyncQueue } from '../utils/async_queue.ts';
import type { RouteValue, RunnableNode } from './graph.ts';
import { executeChildNode } from './node_runner.ts';
import type { RunNodeOptions } from './node_runner.ts';
import { buildNode } from './utils/workflow_graph_utils.ts';

export interface NodeContextOptions {
  invocationContext: InvocationContext;
  /** 出来事の通り道 */
  channel: AsyncQueue<Event>;
  /** どのノードの箱か（親.子 の形。いちばん外は空の文字列） */
  nodePath: string;
  /** 何回目の実行か */
  runId: string;
  /** 第 34 回: 何回目の実行かまで入れた道（親@1.子@2 の形）。省けば空の文字列 */
  runPath?: string;
  /** 第 33 回: 人の返事。頼みの id → 返事 */
  resumeInputs?: Record<string, unknown>;
}

/** 第 33 回: ノードが残したもの。動かさずに済ませたノードは、箱の代わりに、これだけを返す */
export interface NodeResult {
  output: unknown;
  route?: RouteValue | RouteValue[];
  branch?: string;
  interruptIds: string[];
}

export class NodeContext {
  readonly invocationContext: InvocationContext;
  readonly channel: AsyncQueue<Event>;
  readonly nodePath: string;
  readonly runId: string;
  readonly runPath: string;
  readonly actions: EventActions = createEventActions();
  /** 第 33 回: 人の返事。頼みの id で引く。まだなら undefined（'toString' のような名前を引いても、何も出ない入れ物） */
  readonly resumeInputs: Record<string, unknown>;

  /** ノードが残した出力 */
  output: unknown = undefined;
  /** ノードが出した札 */
  route?: RouteValue | RouteValue[];
  /** ノードが待っている頼みの id。空なら、待っていない */
  interruptIds: string[] = [];
  /** ノードが、投げずに出来事で知らせた失敗 */
  reportedError?: { errorCode?: string; errorMessage?: string };
  /** 時間切れや中止の合図。動いている間だけ入っている */
  abortSignal?: AbortSignal;
  /** 何回目の挑戦か（1 から） */
  attemptCount = 1;

  private readonly _state: State;
  /** 第 34 回: 子の名前 → この箱から、何回動かしたか */
  private readonly childRuns = new Map<string, number>();

  constructor(opts: NodeContextOptions) {
    this.invocationContext = opts.invocationContext;
    this.channel = opts.channel;
    this.nodePath = opts.nodePath;
    this.runId = opts.runId;
    this.runPath = opts.runPath ?? '';
    this.resumeInputs = Object.assign(Object.create(null), opts.resumeInputs);
    this._state = new State(opts.invocationContext.session.state, this.actions.stateDelta);
  }

  /** 会話の状態。ノードの状態（NodeState）とは別のもの */
  get state(): State {
    return this._state;
  }

  get branch(): string | undefined {
    return this.invocationContext.branch;
  }

  get invocationId(): string {
    return this.invocationContext.invocationId;
  }

  get session(): Session {
    return this.invocationContext.session;
  }

  /** 第 34 回: この箱から動かす子の、番号を入れた道。番号が決まっていなければ、呼んだ順に 1 から振る */
  childRunPath(nodeName: string, runId?: string): string {
    const count = (this.childRuns.get(nodeName) ?? 0) + 1;
    this.childRuns.set(nodeName, count);
    const own = `${nodeName}@${runId ?? count}`;
    return this.runPath ? `${this.runPath}.${own}` : own;
  }

  /** 第 31 回: エージェントに渡す、1 回の実行の箱。ノードが見ているものを、エージェントが見るものに直す所は、ここだけ */
  getInvocationContext(): InvocationContext {
    return this.invocationContext;
  }

  /** ノードを 1 つ動かす。関数とエージェントは、ノードに直してから（第 31 回）。出来事は同じ通り道に流れ、終わったら、そのノードの箱が返る */
  runNode(nodeLike: RunnableNode, input?: unknown, options?: RunNodeOptions): Promise<NodeContext> {
    const node = buildNode(nodeLike);
    return executeChildNode({ parent: this, node, input, options });
  }
}
