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
// 第 27 回: 止まるための部品を足した。設定 resumabilityConfig（本物の 469・514・550〜552 行）・係の進み具合 agentStates と endOfAgents（458〜464・566〜602 行）・
//   答えの出ていない呼び出しを数える getUnresolvedLongRunningCallIds と shouldPauseInvocation（702〜760 行）・それを一歩の間覚えておく PauseTracker（875〜904 行）。
//
// 第 28 回: 止まった実行を、続きから動かすための部品を足した。セッションの出来事から控えを組み立て直す populateInvocationAgentStates（608〜638 行）・
//   この実行・この枝の出来事を選ぶ getEvents（646〜672 行）・答えの無い呼び出しが末尾に残っているかを見る hasPausedTrailingEvent と isLastBranchEventPaused（1120〜1346 行）。
//
// 本物との違い: 本物は、ファイル・記憶・認証の係、声の会話、圧縮なども持つ。道具の確認の頼み（adk_request_confirmation）と
// ワークフローの部品（NodeTool）のための場合分けは、mini-adk には無い。mini-adk は、ここまでの回で作ったものだけを持つ。
import { randomUUID } from 'node:crypto';
import type { ResumabilityConfig } from '../apps/resumability_config.ts';
import { getFunctionCalls, getFunctionResponses, isContentlessUserEvent } from '../events/event.ts';
import type { Event } from '../events/event.ts';
import type { Content } from '../genai_types.ts';
import { PluginManager } from '../plugins/plugin_manager.ts';
import { defineStateProperty } from '../sessions/internal_state.ts';
import type { BaseSessionService } from '../sessions/base_session_service.ts';
import { createSession } from '../sessions/session.ts';
import type { Session } from '../sessions/session.ts';
import { isDescendantBranch } from '../utils/branch_trie.ts';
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
  /** 第 27 回: 答えを待つ間は止まるか。省けば、止まらない */
  resumabilityConfig?: ResumabilityConfig;
  /** 第 27 回: 係の名前ごとの、進み具合の控え */
  agentStates?: Record<string, BaseAgentState>;
  /** 第 27 回: 係の名前ごとの、終わったかどうか */
  endOfAgents?: Record<string, boolean>;
}

/** 第 27 回: 係の進み具合の控え。中身は係ごとに違う（本物の 53 行） */
export type BaseAgentState = Record<string, unknown>;

/** 浅い写しを作る（本物の 82〜86 行） */
export function createBaseAgentState(params: BaseAgentState = {}): BaseAgentState {
  return { ...params };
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
  /** 第 15 回: 枝（例: fanout.a）。根では undefined。第 28 回: 続きから動かすとき、Runner が、前の枝に戻す */
  branch?: string;
  /** 第 22 回: プラグインを束ねる係。1 回の実行の間、どのエージェントの箱でも同じもの */
  readonly pluginManager: PluginManager;
  /** 第 27 回: 答えを待つ間は止まるか */
  readonly resumabilityConfig?: ResumabilityConfig;
  /** 第 27 回: 係の進み具合。箱を写しても、同じ入れ物を指す */
  agentStates: Record<string, BaseAgentState>;
  endOfAgents: Record<string, boolean>;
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
    this.agentStates = params.agentStates ?? {};
    this.endOfAgents = params.endOfAgents ?? {};
    this.resumabilityConfig = params.resumabilityConfig;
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

  /** 第 27 回: この実行は、答えを待つ間、止まってよいか（本物の 550〜552 行） */
  get isResumable(): boolean {
    return Boolean(this.resumabilityConfig?.isResumable);
  }

  /** 第 27 回: 係の進み具合を書く。endOfAgent なら「終わった」、agentState なら「ここまで進んだ」、どちらも無ければ消す（本物の 566〜584 行） */
  setAgentState<S extends object = BaseAgentState>(agentName: string, options?: { agentState?: S; endOfAgent?: boolean }): void {
    if (options?.endOfAgent) {
      defineStateProperty(this.endOfAgents, agentName, true);
      delete this.agentStates[agentName];
    } else if (options?.agentState != null) {
      defineStateProperty(this.agentStates, agentName, { ...options.agentState });
      defineStateProperty(this.endOfAgents, agentName, false);
    } else {
      delete this.endOfAgents[agentName];
      delete this.agentStates[agentName];
    }
  }

  /** 第 27 回: 子孫の進み具合を消す（本物の 592〜602 行） */
  resetSubAgentStates(agentName: string): void {
    const agent = this.agent?.findAgent(agentName);
    if (!agent) {
      return;
    }

    for (const subAgent of agent.subAgents) {
      this.setAgentState(subAgent.name);
      this.resetSubAgentStates(subAgent.name);
    }
  }

  /**
   * 第 28 回: この実行の出来事を前から読み、「誰の番か」「終わったか」の控えを、組み立て直す（本物の 608〜638 行）。
   * 控えを書かない係（途中のエージェント）も、中身のある出来事を流していれば「動き始めた」と控える。
   */
  populateInvocationAgentStates(): void {
    if (!this.isResumable) {
      return;
    }

    for (const event of this.getEvents({ currentInvocation: true })) {
      const key = event.author;
      if (!key) {
        continue;
      }

      if (event.actions.endOfAgent) {
        defineStateProperty(this.endOfAgents, key, true);
        delete this.agentStates[key];
      } else if (event.actions.agentState != null) {
        defineStateProperty(this.agentStates, key, { ...event.actions.agentState });
        defineStateProperty(this.endOfAgents, key, false);
      } else if (event.author !== 'user' && event.content && !Object.hasOwn(this.agentStates, key)) {
        defineStateProperty(this.agentStates, key, createBaseAgentState());
        defineStateProperty(this.endOfAgents, key, false);
      }
    }
  }

  /** 第 28 回: セッションの出来事。この実行のもの・この枝のものだけに絞れる（本物の 646〜672 行） */
  getEvents(options?: { currentInvocation?: boolean; currentBranch?: boolean }): Event[] {
    let results = [...this.session.events];
    if (options?.currentInvocation) {
      results = results.filter((event) => event.invocationId === this.invocationId);
    }
    if (options?.currentBranch) {
      results = results.filter((event) => isBranchMatch(event, this.branch, this.session.events));
    }
    return results;
  }

  /**
   * 第 27 回: この出来事の中の、まだ答えの出ていない、長く走る道具の呼び出しの id（本物の 702〜744 行）。
   * 本物は、印の無い古い形の頼み（adk_request_input など）も数え、ワークフローの部品が答えたものは外す。mini-adk には、どちらも無い。
   */
  getUnresolvedLongRunningCallIds(event: Event): string[] {
    if (event.partial) {
      return [];
    }

    const interruptIds = new Set(event.longRunningToolIds ?? []);
    if (interruptIds.size === 0) {
      return [];
    }

    const unresolved: string[] = [];
    for (const fc of getFunctionCalls(event)) {
      if (!fc.id || !interruptIds.has(fc.id)) {
        continue;
      }
      unresolved.push(fc.id);
    }
    return unresolved;
  }

  /** 第 27 回: この出来事を流したら、止まるべきか。isResumable は見ない（本物の 758〜760 行） */
  shouldPauseInvocation(event: Event): boolean {
    return this.getUnresolvedLongRunningCallIds(event).length > 0;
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

/** 第 27 回: 流れる出来事を見て、答えの出ていない呼び出しを覚えておく係。isResumable でなければ、何も覚えない（本物の 875〜904 行） */
export class PauseTracker {
  private readonly pendingCallIds = new Set<string>();

  observe(context: InvocationContext, event: Event): void {
    if (!context.isResumable) {
      return;
    }
    for (const callId of context.getUnresolvedLongRunningCallIds(event)) {
      this.pendingCallIds.add(callId);
    }
  }

  get shouldPause(): boolean {
    return this.pendingCallIds.size > 0;
  }
}

/** この枝の出来事か。user の返事は、この枝（と、その下）の呼び出しへの返事だけを数える（本物の 789〜848 行） */
function isBranchMatch(event: Event, branch: string | undefined, events: readonly Event[]): boolean {
  if (event.author !== 'user') {
    return event.branch === branch;
  }

  const responseIds = getFunctionResponses(event).flatMap((response) => response.id ?? []);
  if (branch && responseIds.length > 0) {
    const branchCallIds = new Set(
      events
        .filter((branchEvent) => branchEvent.branch === branch || isDescendantBranch(branchEvent.branch, branch))
        .flatMap((branchEvent) => getFunctionCalls(branchEvent).map((functionCall) => functionCall.id)),
    );
    if (!responseIds.some((id) => branchCallIds.has(id))) {
      return false;
    }
  }
  return event.branch == null || branch == null || event.branch === branch || isDescendantBranch(event.branch, branch);
}

/**
 * 第 28 回: この実行・この枝の末尾に、user がまだ答えていない、長く走る道具の呼び出しが残っているか（本物の 1120〜1267 行）。
 * PauseTracker は「今の一歩で流れた出来事」を、こちらは「セッションに残っている出来事」を見る。
 */
export function hasPausedTrailingEvent(context: InvocationContext): boolean {
  if (!context.isResumable) {
    return false;
  }

  const branchEvents = context.getEvents({ currentInvocation: true, currentBranch: true });
  const answeredByUser = new Set<string>();
  for (let i = branchEvents.length - 1; i >= 0; i--) {
    const event = branchEvents[i]!;
    if (event.partial || isContentlessUserEvent(event)) {
      continue;
    }
    if (event.author === 'user') {
      for (const response of getFunctionResponses(event)) {
        if (response.id) {
          answeredByUser.add(response.id);
        }
      }
      continue;
    }

    if (getFunctionCalls(event).length > 0) {
      if (context.getUnresolvedLongRunningCallIds(event).some((id) => !answeredByUser.has(id))) {
        return true;
      }
      continue;
    }

    // 関数の結果と、中身の無い控えは、飛ばして前へ。文章の返事まで来たら、それより前は見ない
    if (getFunctionResponses(event).length === 0 && (event.content?.parts?.length ?? 0) > 0) {
      break;
    }
  }
  return false;
}

/** 第 28 回: この枝か、その下のどれかの枝に、答えの無い呼び出しが残っているか（本物の 1304〜1346 行） */
export function isLastBranchEventPaused(context: InvocationContext): boolean {
  if (hasPausedTrailingEvent(context)) {
    return true;
  }
  const descendantBranches = new Set(
    context
      .getEvents({ currentInvocation: true })
      .map((event) => event.branch)
      .filter((branch) => isDescendantBranch(branch, context.branch)),
  );
  return [...descendantBranches].some((branch) => hasPausedTrailingEvent(context.clone({ branch })));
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
