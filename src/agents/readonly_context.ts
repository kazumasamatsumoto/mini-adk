// 第 11 回: 読むだけの文脈 ReadonlyContext。指示文を埋める injectSessionState と、指示文を返す関数（InstructionProvider）が受け取る。
// 本物では adk-js/core/src/agents/readonly_context.ts の class ReadonlyContext（17〜78 行）。
// 第 12 回: 外側の箱を InvocationContext にして、質問・実行の id・ユーザー・セッション・エージェントの名前も読めるようにした。
import type { Content } from '../genai_types.ts';
import type { Session } from '../sessions/session.ts';
import { State } from '../sessions/state.ts';
import { requireAgent, toInvocationContext } from './invocation_context.ts';
import type { InvocationContext } from './invocation_context.ts';

export class ReadonlyContext {
  /** 外側の箱（1 回の実行で 1 つ）。写さずに、そのまま指す */
  readonly invocationContext: InvocationContext;

  /** 本物は InvocationContext だけを受け取る。mini-adk は、第 11 回のように { session } だけでも作れる */
  constructor(invocationContext: InvocationContext | { session: Session }) {
    this.invocationContext = toInvocationContext(invocationContext);
  }

  /** この実行を始めた質問 */
  get userContent(): Content | undefined {
    return this.invocationContext.userContent;
  }

  get invocationId(): string {
    return this.invocationContext.invocationId;
  }

  get userId(): string {
    return this.invocationContext.userId;
  }

  get sessionId(): string {
    return this.invocationContext.session.id;
  }

  get agentName(): string {
    return requireAgent(this.invocationContext).name;
  }

  /** 今のセッションの状態。delta に空の入れ物を渡すので、ここから書いても、出来事には載らない */
  get state(): Readonly<State> {
    return new State(this.invocationContext.session.state, {});
  }

  get session(): Session {
    return this.invocationContext.session;
  }
}
