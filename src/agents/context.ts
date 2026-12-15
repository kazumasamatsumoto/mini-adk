// 第 8 回: 道具に渡す文脈（Context）のうち、「したこと」（actions）を書く所だけ。
// 本物では adk-js/core/src/agents/context.ts の class Context（62 行〜）。constructor（88〜105 行）と get actions（114〜116 行）。
// 第 11 回: 状態（state）を足した（本物の 97〜100 行と 110〜112 行）。ReadonlyContext を継ぐのも本物と同じ。
// 本物の Context は、ファイル（artifact）・記憶・人の確認なども持つ（第 12 回で広げる）。
import { createEventActions } from '../events/event_actions.ts';
import type { EventActions } from '../events/event_actions.ts';
import { createSession } from '../sessions/session.ts';
import { State } from '../sessions/state.ts';
import type { RunContext } from './llm_agent.ts';
import { ReadonlyContext } from './readonly_context.ts';

export class Context extends ReadonlyContext {
  private readonly _state: State;
  /** この道具の呼び出しで「したこと」。結果の出来事の actions になる */
  readonly eventActions: EventActions;
  /** どの関数呼び出しのための呼び出しか（関数呼び出しの id） */
  readonly functionCallId?: string;

  /**
   * eventActions を渡さなければ、新しい入れ物を作る（本物の 96 行と同じ）。
   * invocationContext は、本物では省けない。mini-adk は、第 8 回のように actions だけでも使えるよう、省いたら使い捨てのセッションにする。
   */
  constructor(
    options: {
      invocationContext?: Pick<RunContext, 'session'>;
      eventActions?: EventActions;
      functionCallId?: string;
    } = {},
  ) {
    super(options.invocationContext ?? { session: createSession({ id: '', appName: '' }) });
    this.eventActions = options.eventActions || createEventActions();
    this._state = new State(
      this.invocationContext.session.state,
      this.eventActions.stateDelta,
    );
    this.functionCallId = options.functionCallId;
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
