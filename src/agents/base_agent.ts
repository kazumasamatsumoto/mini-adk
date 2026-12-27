// 第 14 回: エージェントの土台 BaseAgent。名前・説明・親・子（subAgents）を持ち、エージェントの木を作る。
// 本物では adk-js/core/src/agents/base_agent.ts の abstract class BaseAgent（99〜718 行）:
//   constructor（185〜202 行）→ setParentAgentForSubAgents（703〜717 行）で、子の parentAgent に自分を入れる。
//   rootAgent（133〜135 行 → getRootAgent 761〜767 行）・findAgent と findSubAgent（501〜524 行）・validateAgentName（727〜743 行）。
//   runAsync（328〜371 行）→ createInvocationContext（542〜549 行）→ runAsyncImpl（480〜482 行。中身は継いだクラスが書く）。
//
// 第 12 回・第 13 回で LlmAgent に書いていた runAsync と createInvocationContext は、本物と同じく、ここに移した。
//
// 第 22 回: 動く前・動いた後・投げたときに、箱の中のプラグインを呼ぶようにした
//   （handleBeforeAgentCallback 576〜635 行・handleAfterAgentCallback 644〜701 行・handleAgentErrorCallback 455〜471 行）。
// 第 27 回: 係の進み具合（agentStates・endOfAgents）を、出来事にして流す createAgentStateEvent（245〜266 行）。
// 第 28 回: 控えてある自分の進み具合を読む loadAgentState（219〜236 行）。続きから動かすとき、どこから始めるかを決めるのに使う。
//
// 第 31 回: ワークフローの部品（BaseNode）を継ぐようにした（99〜101 行）。ノードとして動かされたときの中身は runImpl（395〜400 行）。
//
// 本物との違い: 本物の BaseAgent は、エージェントごとの前後のコールバック
// （beforeAgentCallback・afterAgentCallback）・声の会話（runLive）・写し（clone）・
// 実行の記録（recordAgentInvocation）も持つ。mini-adk は、木と、回す入口と、プラグインの割り込みだけ。
import { createEvent } from '../events/event.ts';
import type { Event } from '../events/event.ts';
import { createEventActions, isDefaultEventActions } from '../events/event_actions.ts';
import type { Content } from '../genai_types.ts';
import { isInvocationCancellation, toError } from '../utils/error_utils.ts';
import { BaseNode } from '../workflow/base_node.ts';
import type { BaseNodeConfig } from '../workflow/base_node.ts';
import type { NodeContext } from '../workflow/node_context.ts';
import { Context } from './context.ts';
import { InvocationContext, createBaseAgentState } from './invocation_context.ts';
import type { BaseAgentState } from './invocation_context.ts';

/** BaseAgent を作るときに渡すもの（本物の 58〜65 行のうち、コールバックを除いたもの） */
export interface BaseAgentConfig extends BaseNodeConfig {
  name: string;
  /** 何の係か。ほかのエージェントが、移す相手を選ぶときに読む */
  description?: string;
  /** ふつうは渡さない。親の constructor が入れる */
  parentAgent?: BaseAgent;
  subAgents?: BaseAgent[];
}

// 第 18 回: エージェントの目印（本物の 71〜85 行）。どのファイルから読み込んだものでも、同じ記号で見分けられる
const BASE_AGENT_SIGNATURE_SYMBOL = Symbol.for('google.adk.baseAgent');

/** エージェントか。ファイルから読み込んだものを、AgentFile が見分けるのに使う */
export function isBaseAgent(obj: unknown): obj is BaseAgent {
  return (
    typeof obj === 'object' &&
    obj !== null &&
    BASE_AGENT_SIGNATURE_SYMBOL in obj &&
    obj[BASE_AGENT_SIGNATURE_SYMBOL] === true
  );
}

export abstract class BaseAgent extends BaseNode {
  readonly [BASE_AGENT_SIGNATURE_SYMBOL] = true;
  /** 親。親の constructor が入れる。根（いちばん上）では undefined */
  parentAgent?: BaseAgent;
  readonly subAgents: BaseAgent[];

  constructor(config: BaseAgentConfig) {
    // 第 31 回: 名前と説明は、BaseNode が持つ。エージェントの名前の決まりの方が厳しいので、先に確かめる
    super({ ...config, name: validateAgentName(config.name) });
    this.parentAgent = config.parentAgent;
    this.subAgents = config.subAgents || [];

    this.setParentAgentForSubAgents();
  }

  /** 木のいちばん上のエージェント */
  get rootAgent(): BaseAgent {
    return getRootAgent(this);
  }

  /** 入口。呼ぶ側の箱を受け取り、自分用に写してから回す */
  async *runAsync(parentContext: InvocationContext): AsyncGenerator<Event, void, void> {
    const context = this.createInvocationContext(parentContext);

    try {
      const beforeAgentCallbackEvent = await this.handleBeforeAgentCallback(context);
      if (beforeAgentCallbackEvent) {
        yield beforeAgentCallbackEvent;
      }

      if (context.endInvocation || parentContext.abortSignal?.aborted) {
        return;
      }

      for await (const event of this.runAsyncImpl(context)) {
        yield event;
      }

      if (context.endInvocation || parentContext.abortSignal?.aborted) {
        return;
      }

      const afterAgentCallbackEvent = await this.handleAfterAgentCallback(context);
      if (afterAgentCallbackEvent) {
        yield afterAgentCallbackEvent;
      }
    } catch (error) {
      if (!isInvocationCancellation(error, context.abortSignal)) {
        await context.pluginManager.runOnAgentErrorCallback({
          agent: this,
          callbackContext: new Context({ invocationContext: context }),
          error: toError(error),
        });
      }
      throw error;
    }
  }

  /** 第 31 回: ノードとして動かされたとき。箱を渡して、ふだんの入口へ。入力は使わない（エージェントの入力は、会話だから） */
  protected async *runImpl(ctx: NodeContext, _nodeInput: unknown): AsyncGenerator<Event, void, void> {
    yield* this.runAsync(ctx.getInvocationContext());
  }

  /** 第 22 回: 動く前。プラグインが返せば、endInvocation を立てて、それを答えの出来事にする */
  private async handleBeforeAgentCallback(invocationContext: InvocationContext): Promise<Event | undefined> {
    if (!invocationContext.pluginManager.hasPlugins) {
      return undefined;
    }

    const callbackContext = new Context({ invocationContext });
    const content = await invocationContext.pluginManager.runBeforeAgentCallback({ agent: this, callbackContext });
    if (invocationContext.abortSignal?.aborted) {
      return undefined;
    }

    if (content) {
      invocationContext.endInvocation = true;
    }
    return this.createCallbackEvent(invocationContext, callbackContext, content);
  }

  /** 第 22 回: 動いた後。プラグインが返せば、出来事を 1 つ足す */
  private async handleAfterAgentCallback(invocationContext: InvocationContext): Promise<Event | undefined> {
    if (!invocationContext.pluginManager.hasPlugins) {
      return undefined;
    }

    const callbackContext = new Context({ invocationContext });
    const content = await invocationContext.pluginManager.runAfterAgentCallback({ agent: this, callbackContext });
    if (invocationContext.abortSignal?.aborted) {
      return undefined;
    }

    return this.createCallbackEvent(invocationContext, callbackContext, content);
  }

  /** 返した中身か、書いた actions（state の変更など）があれば、出来事にする。どちらも無ければ undefined */
  private createCallbackEvent(
    invocationContext: InvocationContext,
    callbackContext: Context,
    content?: Content,
  ): Event | undefined {
    if (!content && isDefaultEventActions(callbackContext.eventActions)) {
      return undefined;
    }
    return createEvent({
      invocationId: invocationContext.invocationId,
      author: this.name,
      branch: invocationContext.branch,
      ...(content ? { content } : {}),
      actions: callbackContext.eventActions,
    });
  }

  /** 中身。継いだクラスが書く（LlmAgent なら、モデルを呼ぶループ） */
  protected abstract runAsyncImpl(context: InvocationContext): AsyncGenerator<Event, void, void>;

  /** 自分と子孫から、名前で探す。自分なら自分を返す */
  findAgent(name: string): BaseAgent | undefined {
    if (this.name === name) {
      return this;
    }

    return this.findSubAgent(name);
  }

  /** 子孫だけから、名前で探す。子を前から順に、深さ優先で */
  findSubAgent(name: string): BaseAgent | undefined {
    for (const subAgent of this.subAgents) {
      const result = subAgent.findAgent(name);
      if (result) {
        return result;
      }
    }

    return undefined;
  }

  /** 自分用の箱を作る。呼ぶ側の箱の中身を全部写し、agent だけを自分にする */
  protected createInvocationContext(parentContext: InvocationContext): InvocationContext {
    return new InvocationContext({
      ...parentContext,
      agent: this,
    });
  }

  /** 第 28 回: 控えてある、自分の進み具合の写し。無ければ undefined（＝はじめから動く）。parseState を渡すと、形を整えて返す（本物の 219〜236 行） */
  protected loadAgentState(ctx: InvocationContext): BaseAgentState | undefined;
  protected loadAgentState<S extends object>(ctx: InvocationContext, parseState: (raw: BaseAgentState) => S): S | undefined;
  protected loadAgentState<S extends object>(
    ctx: InvocationContext,
    parseState?: (raw: BaseAgentState) => S,
  ): S | BaseAgentState | undefined {
    if (!Object.hasOwn(ctx.agentStates, this.name)) {
      return undefined;
    }
    const stateCopy = createBaseAgentState(ctx.agentStates[this.name]);
    return parseState ? parseState(stateCopy) : stateCopy;
  }

  /** 第 27 回: 自分の進み具合（どこまで進んだか・終わったか）だけを載せた、中身の無い出来事。セッションに残すため（本物の 245〜266 行） */
  protected createAgentStateEvent(ctx: InvocationContext): Event {
    const eventActions = createEventActions();
    if (Object.hasOwn(ctx.agentStates, this.name)) {
      eventActions.agentState = createBaseAgentState(ctx.agentStates[this.name]);
    }
    if (Object.hasOwn(ctx.endOfAgents, this.name) && ctx.endOfAgents[this.name]) {
      eventActions.endOfAgent = true;
    }
    return createEvent({
      invocationId: ctx.invocationId,
      author: this.name,
      branch: ctx.branch,
      actions: eventActions,
    });
  }

  /** 子の parentAgent に自分を入れる。もう親のいる子なら投げる（1 人のエージェントは、1 つの木の 1 か所にだけいる） */
  private setParentAgentForSubAgents(): void {
    for (const subAgent of this.subAgents) {
      if (subAgent.parentAgent) {
        throw new Error(
          `Agent "${subAgent.name}" already has a parent agent, current parent: "${subAgent.parentAgent.name}", trying to add: "${this.name}"`,
        );
      }

      subAgent.parentAgent = this;
    }
  }
}

/**
 * 名前を確かめる。識別子の形（文字・_・$ で始まり、文字・数字・_・$・- が続く）で、'user' でないこと。
 * 'user' は、利用者の発言の出来事の author に使うので、エージェントには付けられない。
 */
export function validateAgentName(name: string): string {
  if (typeof name !== 'string' || !isIdentifier(name)) {
    throw new Error(
      `Found invalid agent name: "${name}". Agent name must be a valid identifier. It should start with a letter (a-z, A-Z) or an underscore (_), and can only contain letters, digits (0-9), underscores, and hyphens.`,
    );
  }

  if (name === 'user') {
    throw new Error(`Agent name cannot be 'user'. 'user' is reserved for end-user's input.`);
  }

  return name;
}

function isIdentifier(str: string): boolean {
  return /^[\p{ID_Start}$_][\p{ID_Continue}$_-]*$/u.test(str);
}

/** 親をたどって、いちばん上まで上がる */
function getRootAgent(rootAgent: BaseAgent): BaseAgent {
  while (rootAgent.parentAgent) {
    rootAgent = rootAgent.parentAgent;
  }

  return rootAgent;
}
