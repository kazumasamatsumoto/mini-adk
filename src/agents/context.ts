// 道具（第 13 回からはコールバックも）に渡す文脈 Context。道具を 1 回呼ぶたびに、新しく 1 つ作る。
// 本物では adk-js/core/src/agents/context.ts の class Context（62〜268 行）。constructor は 88〜105 行。
// 第 8 回: actions を書く所。第 11 回: state。第 12 回: 外側の箱を InvocationContext にし、abortSignal を足した。
// 質問・ユーザー・セッションなどを読む所は、ReadonlyContext から継ぐ。
//
// 本物との違い: 本物の Context は、ファイル（saveArtifact など）・認証（requestCredential など）・記憶（searchMemory）・
// 人の確認（requestConfirmation）の窓口にもなる。mini-adk には、その係がまだ無いので、作っていない。
import { createEventActions } from '../events/event_actions.ts';
import type { EventActions } from '../events/event_actions.ts';
import { State } from '../sessions/state.ts';
import type { Session } from '../sessions/session.ts';
import { toInvocationContext } from './invocation_context.ts';
import type { InvocationContext } from './invocation_context.ts';
import { ReadonlyContext } from './readonly_context.ts';

export class Context extends ReadonlyContext {
  private readonly _state: State;
  /** この呼び出しで「したこと」。結果の出来事の actions になる */
  readonly eventActions: EventActions;
  /** どの関数呼び出しのための呼び出しか（関数呼び出しの id） */
  readonly functionCallId?: string;
  /** 外から止める合図。外側の箱のもの */
  readonly abortSignal?: AbortSignal;

  /** 本物では invocationContext は省けない。mini-adk は、第 8 回のように actions だけでも使えるようにした */
  constructor(
    options: {
      invocationContext?: InvocationContext | { session: Session };
      eventActions?: EventActions;
      functionCallId?: string;
    } = {},
  ) {
    super(toInvocationContext(options.invocationContext));
    this.eventActions = options.eventActions || createEventActions();
    this._state = new State(this.invocationContext.session.state, this.eventActions.stateDelta);
    this.functionCallId = options.functionCallId;
    this.abortSignal = this.invocationContext.abortSignal;
  }

  /** 今のセッションの状態。書くと、session.state と、この呼び出しの actions.stateDelta の両方に入る */
  override get state(): State {
    return this._state;
  }

  /** 道具が書く所。toolContext.actions.skipSummarization = true のように使う */
  get actions(): EventActions {
    return this.eventActions;
  }
}
