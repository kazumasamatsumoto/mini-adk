// 第 8 回: 道具に渡す文脈（Context）のうち、「したこと」（actions）を書く所だけ。
// 本物では adk-js/core/src/agents/context.ts の class Context（62 行〜）。constructor（88〜105 行）と get actions（114〜116 行）。
// 本物の Context は、実行の文脈（invocationContext）・状態（state）・ファイル（artifact）・人の確認なども持つ（第 12 回で作る）。
import { createEventActions } from '../events/event_actions.ts';
import type { EventActions } from '../events/event_actions.ts';

export class Context {
  /** この道具の呼び出しで「したこと」。結果の出来事の actions になる */
  readonly eventActions: EventActions;
  /** どの関数呼び出しのための呼び出しか（関数呼び出しの id） */
  readonly functionCallId?: string;

  /** eventActions を渡さなければ、新しい入れ物を作る（本物の 96 行と同じ） */
  constructor(options: { eventActions?: EventActions; functionCallId?: string } = {}) {
    this.eventActions = options.eventActions || createEventActions();
    this.functionCallId = options.functionCallId;
  }

  /** 道具が書く所。toolContext.actions.skipSummarization = true のように使う */
  get actions(): EventActions {
    return this.eventActions;
  }
}
