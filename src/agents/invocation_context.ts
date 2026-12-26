// 第 12 回: 1 回の実行（invocation）の間、持ち回る箱 InvocationContext。質問を受け取ってから、最後の答えを出すまでで 1 つ。
// 本物では adk-js/core/src/agents/invocation_context.ts の class InvocationContext（297〜783 行）・InvocationCostManager（228〜256 行）・
// LlmCallsLimitExceededError（194〜202 行）・newInvocationContextId（785〜787 行。第 8 回から）・requireAgent（1363〜1371 行）。
//
// 作る所: Runner の createInvocationContext（実行のはじめに 1 つ）と、BaseAgent の createInvocationContext（エージェントが自分用に写す。第 13 回までは LlmAgent にあった）。
// 使う所: 道具に渡す Context（context.ts）が、これを指す。
//
// 第 14 回: agent の型を BaseAgent にした（移した先のエージェントも、同じ箱の写しで回るため）。
// 第 15 回: 枝（branch）を足した。ParallelAgent が、子ごとに「親の名前.子の名前」を付けた箱を作る（本物の 130・317・486 行）。
// 第 22 回: プラグインを束ねる係（pluginManager）を足した。Runner が入れ、写しても同じものを指す（本物の 148・400・502 行）。
//
// 本物との違い: 本物は、ファイル・記憶・認証の係、声の会話、再開、圧縮なども持つ。
// mini-adk は、ここまでの回で作ったものだけを持つ。
import { randomUUID } from 'node:crypto';
import type { Content } from '../genai_types.ts';
import { PluginManager } from '../plugins/plugin_manager.ts';
import type { BaseSessionService } from '../sessions/base_session_service.ts';
import { createSession } from '../sessions/session.ts';
import type { Session } from '../sessions/session.ts';
import type { BaseAgent } from './base_agent.ts';
import type { RunConfig } from './run_config.ts';

/** InvocationContext を作るときに渡すもの（本物の 124〜182 行） */
export interface InvocationContextParams {
  sessionService?: BaseSessionService;
  invocationId: string;
  agent?: BaseAgent;
  userContent?: Content;
  session: Session;
  endInvocation?: boolean;
  runConfig?: RunConfig;
  abortSignal?: AbortSignal;
  /** 第 15 回: 枝。ParallelAgent が子ごとに付ける。出来事に写り、getContents が兄弟の枝の出来事を外すのに使う */
  branch?: string;
  /** 第 22 回: プラグインを束ねる係。本物では省けない。前の回の呼び方のために省けるようにし、省けば、空のものを作る */
  pluginManager?: PluginManager;
}

/** モデルを呼んだ回数が上限を超えた */
export class LlmCallsLimitExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LlmCallsLimitExceededError';
  }
}

/** モデルを呼んだ回数を数える係。箱を写しても、同じ係を指し続ける */
class InvocationCostManager {
  private numberOfLlmCalls = 0;

  incrementAndEnforceLlmCallsLimit(runConfig?: RunConfig): void {
    this.numberOfLlmCalls++;

    if (runConfig && runConfig.maxLlmCalls! > 0 && this.numberOfLlmCalls > runConfig.maxLlmCalls!) {
      throw new LlmCallsLimitExceededError(`Max number of llm calls limit of ${runConfig.maxLlmCalls!} exceeded`);
    }
  }
}

/** 1 回の実行の間、Runner・エージェント・道具が持ち回る箱 */
export class InvocationContext {
  /** 会話をしまう係 */
  readonly sessionService?: BaseSessionService;
  /** 1 回の実行の id（e- で始まる） */
  readonly invocationId: string;
  /** 今、動いているエージェント */
  agent?: BaseAgent;
  /** この実行を始めた質問 */
  readonly userContent?: Content;
  /** 会話 1 つ（出来事と状態） */
  readonly session: Session;
  /** 道具やコールバックが true にすると、エージェントのループが止まる */
  endInvocation: boolean;
  /** 1 回の実行の設定 */
  runConfig?: RunConfig;
  /** 外から止める合図 */
  readonly abortSignal?: AbortSignal;
  /** 第 15 回: 枝（例: fanout.a）。根では undefined */
  readonly branch?: string;
  /** 第 22 回: プラグインを束ねる係。1 回の実行の間、どのエージェントの箱でも同じもの */
  readonly pluginManager: PluginManager;
  private readonly invocationCostManager: InvocationCostManager;

  constructor(params: InvocationContextParams) {
    this.sessionService = params.sessionService;
    this.invocationId = params.invocationId;
    this.agent = params.agent;
    this.userContent = params.userContent;
    this.session = params.session;
    this.endInvocation = params.endInvocation || false;
    this.runConfig = params.runConfig;
    this.abortSignal = params.abortSignal;
    this.branch = params.branch;
    this.pluginManager = params.pluginManager ?? new PluginManager();
    // 写しのもとに数え係があれば、それを使い続ける。新しい実行なら、新しく作る（本物の 526〜528 行）
    this.invocationCostManager =
      (params as { invocationCostManager?: InvocationCostManager }).invocationCostManager ?? new InvocationCostManager();
  }

  get appName(): string {
    return this.session.appName;
  }

  get userId(): string {
    return this.session.userId;
  }

  /** モデルを呼ぶ直前に 1 つ数える。上限を超えたら投げる */
  incrementLlmCallCount(): void {
    this.invocationCostManager.incrementAndEnforceLlmCallsLimit(this.runConfig);
  }

  /** 写しを作る。overrides に渡した項目だけを差し替える */
  clone(overrides: Partial<InvocationContextParams> = {}): InvocationContext {
    return new InvocationContext({ ...this, ...overrides });
  }
}

/** 1 回の実行の id。e- に UUID を続けたもの。本物は newId()、mini-adk は randomUUID() */
export function newInvocationContextId(): string {
  return `e-${randomUUID()}`;
}

/** 箱の中のエージェントを返す。無ければ投げる（本物の 1363〜1371 行） */
export function requireAgent(ctx: InvocationContext): BaseAgent {
  if (!ctx.agent) {
    throw new Error('InvocationContext.agent is not set: there is no agent at this level.');
  }
  return ctx.agent;
}

/**
 * 前の回までの呼び方（session だけを渡す・何も渡さない）を、InvocationContext に直す。本物には無い。
 * InvocationContext が来たら、写さずにそのまま返す。
 */
export function toInvocationContext(input?: InvocationContext | Partial<InvocationContextParams>): InvocationContext {
  if (input instanceof InvocationContext) {
    return input;
  }
  return new InvocationContext({
    ...input,
    invocationId: input?.invocationId ?? '',
    session: input?.session ?? createSession({ id: '', appName: '' }),
  });
}
