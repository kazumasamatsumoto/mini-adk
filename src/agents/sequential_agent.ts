// 第 15 回: 子を前から 1 人ずつ回す SequentialAgent。モデルを持たない（入れ物のエージェント）。
// 本物では adk-js/core/src/agents/sequential_agent.ts の class SequentialAgent（87〜247 行）。中身は runAsyncImpl（93〜157 行）:
//   子を前から for で回し（104 行）、子の runAsync に自分の箱を渡して（127 行）、出来事をそのまま yield する（133 行）。
// 箱を写して agent を子に差し替えるのは、子の側の BaseAgent.runAsync（base_agent.ts 335 行 → 542〜549 行）。
//
// 第 27 回: 子が答えを待って止まったら、次の子に進まない（PauseTracker。本物の 126・132・143〜148 行）。
//   子を回す前に「今は誰の番か」（currentSubAgent）を、全部終わったら「終わった」を、出来事にして流す（111〜117・153〜156 行）。
//
// 本物との違い: 本物は、止まった実行の続きを、控えた子から始める所（loadAgentState・getStartIndex・isLastBranchEventPaused）と、
// 声の会話（runLiveImpl。子に task_completed の道具を足す）も持つ。mini-adk は、前から順に回すだけ。
// 本物の v2.6.0 では、このクラスに @deprecated が付いている（78〜86 行。Workflow を使うように、と書いてある）。
import type { Event } from '../events/event.ts';
import { BaseAgent } from './base_agent.ts';
import { PauseTracker } from './invocation_context.ts';
import type { InvocationContext } from './invocation_context.ts';

/** SequentialAgent の進み具合の控え（本物の 24〜27 行） */
export interface SequentialAgentState {
  /** 今、番が来ている子の名前 */
  currentSubAgent: string;
}

/** 控えを作る（本物の 35〜42 行） */
export function createSequentialAgentState(params: Partial<SequentialAgentState> = {}): SequentialAgentState {
  return {
    currentSubAgent: '',
    ...params,
  };
}

/** SequentialAgent に付ける印（本物の 57〜59 行） */
const SEQUENTIAL_AGENT_SIGNATURE_SYMBOL = Symbol.for('google.adk.sequentialAgent');

/** SequentialAgent か（本物の 66〜73 行） */
export function isSequentialAgent(obj: unknown): obj is SequentialAgent {
  return (
    typeof obj === 'object' &&
    obj !== null &&
    SEQUENTIAL_AGENT_SIGNATURE_SYMBOL in obj &&
    (obj as Record<symbol, unknown>)[SEQUENTIAL_AGENT_SIGNATURE_SYMBOL] === true
  );
}

/** 子を、前から 1 人ずつ回す */
export class SequentialAgent extends BaseAgent {
  readonly [SEQUENTIAL_AGENT_SIGNATURE_SYMBOL] = true;

  protected override async *runAsyncImpl(context: InvocationContext): AsyncGenerator<Event, void, void> {
    if (context.abortSignal?.aborted || this.subAgents.length === 0) {
      return;
    }

    for (let i = 0; i < this.subAgents.length; i++) {
      if (context.abortSignal?.aborted) {
        return;
      }

      const subAgent = this.subAgents[i]!;
      // 第 27 回: 子を回す前に、「今は誰の番か」を控える
      if (context.isResumable) {
        context.setAgentState(this.name, { agentState: createSequentialAgentState({ currentSubAgent: subAgent.name }) });
        yield this.createAgentStateEvent(context);
        if (context.abortSignal?.aborted) {
          return;
        }
      }
      context.setAgentState(subAgent.name);
      context.resetSubAgentStates(subAgent.name);

      const pauseTracker = new PauseTracker();
      // 子の runAsync に、自分の箱をそのまま渡す。子の出来事は、受け取るたびにそのまま流す
      for await (const event of subAgent.runAsync(context)) {
        if (context.abortSignal?.aborted) {
          return;
        }

        pauseTracker.observe(context, event);
        yield event;

        if (context.abortSignal?.aborted) {
          return;
        }
      }

      // 第 27 回: 子が答えを待っているなら、次の子に進まずに終わる
      if (pauseTracker.shouldPause) {
        return;
      }
    }

    if (context.isResumable && !context.abortSignal?.aborted) {
      context.setAgentState(this.name, { endOfAgent: true });
      yield this.createAgentStateEvent(context);
    }
  }
}
