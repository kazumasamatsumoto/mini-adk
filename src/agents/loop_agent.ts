// 第 15 回: 子を順に回すことを、繰り返す LoopAgent。モデルを持たない（入れ物のエージェント）。
// 本物では adk-js/core/src/agents/loop_agent.ts の class LoopAgent（106〜269 行）:
//   constructor（114〜117 行。maxIterations を省くと Number.MAX_SAFE_INTEGER）→ runAsyncImpl（119〜207 行）。
//   while（134 行）の中で、子を前から for で回し（139 行）、子の runAsync に自分の箱を渡して（164 行）、出来事をそのまま yield する（170 行）。
//   出来事の actions.escalate を見たら shouldExit を true にし（176〜178 行）、その子が終わった所で for を抜け（187〜189 行）、while も終わる。
// escalate を書くのは、たとえば道具の exit_loop（tools/exit_loop_tool.ts 48 行）。
//
// 本物との違い: 本物は、止めた実行の再開のための状態（何周目の、どの子か。loadAgentState・getStartState・PauseTracker）と、
// 声の会話（runLiveImpl）も持つ。mini-adk は、繰り返すことと、止まることだけ。
// 本物の v2.6.0 では、このクラスに @deprecated が付いている（97〜105 行。Workflow を使うように、と書いてある）。
import type { Event } from '../events/event.ts';
import { BaseAgent } from './base_agent.ts';
import type { BaseAgentConfig } from './base_agent.ts';
import type { InvocationContext } from './invocation_context.ts';

/** LoopAgent を作るときに渡すもの（本物の 62〜69 行） */
export interface LoopAgentConfig extends BaseAgentConfig {
  /** 何周まで回すか。省くと止まらない（Number.MAX_SAFE_INTEGER） */
  maxIterations?: number;
}

/** LoopAgent に付ける印（本物の 75 行） */
const LOOP_AGENT_SIGNATURE_SYMBOL = Symbol.for('google.adk.loopAgent');

/** LoopAgent か（本物の 82〜89 行） */
export function isLoopAgent(obj: unknown): obj is LoopAgent {
  return (
    typeof obj === 'object' &&
    obj !== null &&
    LOOP_AGENT_SIGNATURE_SYMBOL in obj &&
    (obj as Record<symbol, unknown>)[LOOP_AGENT_SIGNATURE_SYMBOL] === true
  );
}

/** 子を前から順に回すことを、escalate が来るか maxIterations 周になるまで繰り返す */
export class LoopAgent extends BaseAgent {
  readonly [LOOP_AGENT_SIGNATURE_SYMBOL] = true;
  readonly maxIterations: number;

  constructor(config: LoopAgentConfig) {
    super(config);
    this.maxIterations = config.maxIterations ?? Number.MAX_SAFE_INTEGER;
  }

  protected override async *runAsyncImpl(context: InvocationContext): AsyncGenerator<Event, void, void> {
    if (context.abortSignal?.aborted || this.subAgents.length === 0) {
      return;
    }

    let timesLooped = 0;
    let shouldExit = false;

    while (timesLooped < this.maxIterations && !shouldExit) {
      if (context.abortSignal?.aborted) {
        return;
      }

      for (let i = 0; i < this.subAgents.length; i++) {
        if (context.abortSignal?.aborted) {
          return;
        }

        const subAgent = this.subAgents[i]!;
        for await (const event of subAgent.runAsync(context)) {
          if (context.abortSignal?.aborted) {
            return;
          }

          yield event;

          if (context.abortSignal?.aborted) {
            return;
          }

          // 子の出来事に escalate があれば、この子が終わったら止める（その子の残りの出来事は、最後まで流す）
          if (event.actions.escalate) {
            shouldExit = true;
          }
        }

        if (shouldExit) {
          break;
        }
      }

      if (!context.abortSignal?.aborted) {
        timesLooped++;
      }
    }
  }
}
