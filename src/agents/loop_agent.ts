// 第 15 回: 子を順に回すことを、繰り返す LoopAgent。モデルを持たない（入れ物のエージェント）。
// 本物では adk-js/core/src/agents/loop_agent.ts の class LoopAgent（106〜269 行）:
//   constructor（114〜117 行。maxIterations を省くと Number.MAX_SAFE_INTEGER）→ runAsyncImpl（119〜207 行）。
//   while（134 行）の中で、子を前から for で回し（139 行）、子の runAsync に自分の箱を渡して（164 行）、出来事をそのまま yield する（170 行）。
//   出来事の actions.escalate を見たら shouldExit を true にし（176〜178 行）、その子が終わった所で for を抜け（187〜189 行）、while も終わる。
// escalate を書くのは、たとえば道具の exit_loop（tools/exit_loop_tool.ts 48 行）。
//
// 第 27 回: 子が答えを待って止まったら、次の子にも次の周にも進まない（PauseTracker。本物の 131〜134・169・184〜201 行）。
//   子を回す前に「何周目の、誰の番か」を、全部終わったら「終わった」を、出来事にして流す（146〜157・203〜206 行）。
//
// 第 28 回: 控え（何周目の、誰の番か）があれば、その続きから始める（loadAgentState・getStartState。126〜128・209〜232 行）。
//
// 本物との違い: 本物は、声の会話（runLiveImpl）も持つ。
// 本物の v2.6.0 では、このクラスに @deprecated が付いている（97〜105 行。Workflow を使うように、と書いてある）。
import type { Event } from '../events/event.ts';
import { BaseAgent } from './base_agent.ts';
import type { BaseAgentConfig } from './base_agent.ts';
import { PauseTracker, isLastBranchEventPaused } from './invocation_context.ts';
import type { BaseAgentState, InvocationContext } from './invocation_context.ts';
import { logger } from '../utils/logger.ts';

/** LoopAgent の進み具合の控え（本物の 22〜27 行） */
export interface LoopAgentState {
  /** 今、番が来ている子の名前 */
  currentSubAgent: string;
  /** 終わった周の数 */
  timesLooped: number;
}

/** 控えを作る（本物の 35〜43 行） */
export function createLoopAgentState(params: Partial<LoopAgentState> = {}): LoopAgentState {
  return {
    currentSubAgent: '',
    timesLooped: 0,
    ...params,
  };
}

/** 第 28 回: 出来事から読んだ控えを、LoopAgentState の形に整える（本物の 45〜57 行） */
function parseLoopAgentState(raw: BaseAgentState): LoopAgentState {
  const timesLooped = raw['timesLooped'];
  return createLoopAgentState({
    currentSubAgent: typeof raw['currentSubAgent'] === 'string' ? raw['currentSubAgent'] : '',
    timesLooped: typeof timesLooped === 'number' && Number.isFinite(timesLooped) && timesLooped >= 0 ? Math.trunc(timesLooped) : 0,
  });
}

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

    // 第 28 回: 控えがあれば、続き。控えた周の、控えた子から始める
    const agentState = this.loadAgentState(context, parseLoopAgentState);
    let isResumingAtCurrentAgent = agentState !== undefined;
    let { timesLooped, startIndex } = this.getStartState(agentState);

    let shouldExit = false;
    let shouldPause = false;
    const pauseTracker = new PauseTracker();

    while (timesLooped < this.maxIterations && !shouldExit && !shouldPause) {
      if (context.abortSignal?.aborted) {
        return;
      }

      for (let i = startIndex; i < this.subAgents.length; i++) {
        if (context.abortSignal?.aborted) {
          return;
        }

        const subAgent = this.subAgents[i]!;
        // 続きの子は、控えを消さずに、そのまま回す
        if (!isResumingAtCurrentAgent) {
          // 第 27 回: 子を回す前に、「何周目の、誰の番か」を控える
          if (context.isResumable) {
            context.setAgentState(this.name, { agentState: createLoopAgentState({ currentSubAgent: subAgent.name, timesLooped }) });
            yield this.createAgentStateEvent(context);
            if (context.abortSignal?.aborted) {
              return;
            }
          }
          context.setAgentState(subAgent.name);
          context.resetSubAgentStates(subAgent.name);
        }

        isResumingAtCurrentAgent = false;

        for await (const event of subAgent.runAsync(context)) {
          if (context.abortSignal?.aborted) {
            return;
          }

          pauseTracker.observe(context, event);
          yield event;

          if (context.abortSignal?.aborted) {
            return;
          }

          // 子の出来事に escalate があれば、この子が終わったら止める（その子の残りの出来事は、最後まで流す）
          if (event.actions.escalate) {
            shouldExit = true;
          }
        }

        const subAgentEnded = Object.hasOwn(context.endOfAgents, subAgent.name) && context.endOfAgents[subAgent.name];
        shouldPause = pauseTracker.shouldPause || (!subAgentEnded && isLastBranchEventPaused(context));
        if (shouldExit || shouldPause) {
          break;
        }
      }

      if (!shouldPause && !context.abortSignal?.aborted) {
        startIndex = 0;
        timesLooped++;
        context.resetSubAgentStates(this.name);
      }
    }

    // 第 27 回: 子が答えを待っているなら、「終わった」とは書かない
    if (shouldPause || context.abortSignal?.aborted) {
      return;
    }

    if (context.isResumable) {
      context.setAgentState(this.name, { endOfAgent: true });
      yield this.createAgentStateEvent(context);
    }
  }
  /** 第 28 回: 何周目の、何番目の子から始めるか。控えの子がもういなければ、警告して先頭の子から（本物の 209〜232 行） */
  private getStartState(agentState?: LoopAgentState): { timesLooped: number; startIndex: number } {
    if (!agentState) {
      return { timesLooped: 0, startIndex: 0 };
    }

    const index = this.subAgents.findIndex((subAgent) => subAgent.name === agentState.currentSubAgent);
    if (agentState.currentSubAgent && index === -1) {
      logger.warn(`Sub-agent ${agentState.currentSubAgent} was not found. Restarting from the beginning.`);
    }
    return { timesLooped: agentState.timesLooped, startIndex: Math.max(index, 0) };
  }
}
