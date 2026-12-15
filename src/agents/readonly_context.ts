// 第 11 回: 読むだけの文脈 ReadonlyContext のうち、状態（state）を読む所だけ。
// 本物では adk-js/core/src/agents/readonly_context.ts の class ReadonlyContext（17〜78 行）。get state は 58〜63 行。
// 指示文の {key} を埋める injectSessionState と、指示文を返す関数（InstructionProvider）が、これを受け取る。
// 本物の ReadonlyContext は、userId・sessionId・agentName なども読める（第 12 回で広げる）。
import { State } from '../sessions/state.ts';
import type { RunContext } from './llm_agent.ts';

export class ReadonlyContext {
  /** 実行の間に持ち回るもの。本物は InvocationContext（第 12 回）。今は session だけを使う */
  readonly invocationContext: Pick<RunContext, 'session'>;

  constructor(invocationContext: Pick<RunContext, 'session'>) {
    this.invocationContext = invocationContext;
  }

  /** 今のセッションの状態。delta に空の入れ物を渡すので、ここから書いても、出来事には載らない */
  get state(): Readonly<State> {
    return new State(this.invocationContext.session.state, {});
  }
}
