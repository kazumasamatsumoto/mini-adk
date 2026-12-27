// 第 30 回: ノード 1 回分の箱 NodeContext。
// 本物では adk-js/core/src/workflow/node_context.ts の class NodeContext（79〜337 行）。
//
// 2 つの役目がある。
//   ノードの中身（runImpl）から見ると … 会話・状態を読み、ほかのノードを動かす（runNode）ための入口
//   動かした側から見ると … ノードが残したもの（output・route・interruptIds）を読む所
//
// 本物との違い: runNode に渡せるのはノードだけ（本物は関数・道具・エージェントも。第 31 回）。
// 番号を振り、続きから動かすときに前の結果を使う係（scheduler）・返事の控え（resumeInputs）・枝を分ける所・認証・
// 書いてよい状態の決まり（stateSchema）・出来事をじかに流す emit は、まだ無い。
import type { InvocationContext } from '../agents/invocation_context.ts';
import type { Event } from '../events/event.ts';
import { createEventActions } from '../events/event_actions.ts';
import type { EventActions } from '../events/event_actions.ts';
import type { Session } from '../sessions/session.ts';
import { State } from '../sessions/state.ts';
import type { AsyncQueue } from '../utils/async_queue.ts';
import type { BaseNode } from './base_node.ts';
import type { RouteValue } from './graph.ts';
import { executeChildNode } from './node_runner.ts';
import type { RunNodeOptions } from './node_runner.ts';

export interface NodeContextOptions {
  invocationContext: InvocationContext;
  /** 出来事の通り道 */
  channel: AsyncQueue<Event>;
  /** どのノードの箱か（親.子 の形。いちばん外は空の文字列） */
  nodePath: string;
  /** 何回目の実行か */
  runId: string;
}

export class NodeContext {
  readonly invocationContext: InvocationContext;
  readonly channel: AsyncQueue<Event>;
  readonly nodePath: string;
  readonly runId: string;
  readonly actions: EventActions = createEventActions();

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

  constructor(opts: NodeContextOptions) {
    this.invocationContext = opts.invocationContext;
    this.channel = opts.channel;
    this.nodePath = opts.nodePath;
    this.runId = opts.runId;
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

  /** ノードを 1 つ動かす。出来事は同じ通り道に流れ、終わったら、そのノードの箱が返る */
  runNode(node: BaseNode, input?: unknown, options?: RunNodeOptions): Promise<NodeContext> {
    return executeChildNode({ parent: this, node, input, options });
  }
}
