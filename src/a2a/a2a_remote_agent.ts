// 第 38 回: 呼ぶ側。A2A の向こうにいるエージェントを、手元のサブエージェントと同じ形（BaseAgent）で使えるようにする。
// 本物では adk-js/core/src/a2a/a2a_remote_agent.ts の RemoteA2AAgent（234〜526 行）・RemoteA2AAgentConfig（104〜175 行）・adoptCardDescription（189〜208 行）。
//
// 呼ぶ側から見える所は、LlmAgent と同じ runAsync。中身の runAsyncImpl が、モデルを呼ぶ代わりに、頼みを HTTP で送り、返事を出来事に戻す。
//
// 本物との違い:
//   - 返事は、1 回で受け取る（message/send だけ）。少しずつ受け取る道（sendMessageStream。440〜481 行）は無い
//   - client の作り方の差し替え（clientFactory）、送り方の設定（messageSendConfig・metadata）、中身の直し方の差し替え、追跡の情報（trace）は無い
//   - 話し終わった印（turnComplete）は、mini-adk の出来事に無いので、書かない
import { randomUUID } from 'node:crypto';
import { BaseAgent } from '../agents/base_agent.ts';
import type { BaseAgentConfig } from '../agents/base_agent.ts';
import type { InvocationContext } from '../agents/invocation_context.ts';
import { createEvent } from '../events/event.ts';
import type { Event } from '../events/event.ts';
import { getErrorMessage } from '../utils/error_utils.ts';
import { fetchWithTimeout } from '../utils/fetch_utils.ts';
import { logger } from '../utils/logger.ts';
import type { A2AEvent } from './a2a_event.ts';
import { A2ARemoteAgentRunProcessor } from './a2a_remote_agent_run_processor.ts';
import { getUserFunctionCallAt, toMissingRemoteSessionParts } from './a2a_remote_agent_utils.ts';
import { resolveAgentCard } from './agent_card.ts';
import { createClientFromAgentCard } from './client/client.ts';
import type { Client } from './client/client.ts';
import { toAdkEvent } from './event_converter_utils.ts';
import { A2A_METADATA_KEY_PREFIX, AdkMetadataKeys, getA2ASessionMetadata } from './metadata_converter_utils.ts';
import { toA2AParts } from './part_converter_utils.ts';
import type { AgentCard, Part as A2APart, Message, MessageSendParams } from './types.ts';

export interface RemoteA2AAgentConfig extends BaseAgentConfig {
  /** 名刺そのものか、名刺を置いているサーバーの URL */
  agentCard?: AgentCard | string;
  /** 送る係。渡せば、それを使う */
  client?: Client;
  /** 返事の頭が来るまで待つ時間（ミリ秒）。省けば 600000（10 分） */
  timeoutMs?: number;
  /** 送る前に呼ぶ。送る中身を見たり、直したりできる */
  beforeRequestCallbacks?: ((context: InvocationContext, params: MessageSendParams) => void | Promise<void>)[];
  /** 返事が届いて、出来事に直す前に呼ぶ */
  afterRequestCallbacks?: ((context: InvocationContext, response: A2AEvent) => void | Promise<void>)[];
}

const DEFAULT_TIMEOUT_MS = 600_000;
const MAX_CARD_DESCRIPTION_CHARS = 1024;
const QUOTED_CONTENT_BEGIN = '<<<BEGIN_QUOTED_AGENT_CONTENT>>>';
const QUOTED_CONTENT_END = '<<<END_QUOTED_AGENT_CONTENT>>>';
const QUOTED_CONTENT_ELIDED = '<<<ELIDED_MARKER>>>';

/** 取ってきた名刺の説明を、囲みの中に入れる。親のモデルの指示文に載るので、よその人が書いた文だと分かるようにする */
function adoptCardDescription(description: string): string {
  const capped =
    description.length > MAX_CARD_DESCRIPTION_CHARS
      ? `${description.slice(0, MAX_CARD_DESCRIPTION_CHARS)}... [truncated]`
      : description;
  const elided = capped
    .replaceAll(QUOTED_CONTENT_BEGIN, QUOTED_CONTENT_ELIDED)
    .replaceAll(QUOTED_CONTENT_END, QUOTED_CONTENT_ELIDED);
  return `${QUOTED_CONTENT_BEGIN}\n${elided}\n${QUOTED_CONTENT_END}`;
}

export class RemoteA2AAgent extends BaseAgent {
  /** 説明。省けば、名刺の説明を使う */
  override description: string;
  private readonly a2aConfig: RemoteA2AAgentConfig;
  private readonly timeoutMs: number;
  private client?: Client;
  private isInitialized = false;

  constructor(config: RemoteA2AAgentConfig) {
    super(config);
    const { agentCard, client } = config;
    if (typeof agentCard === 'string' && !agentCard.trim() && client) {
      throw new Error('Agent card source string cannot be empty.');
    }
    if (!client && (typeof agentCard === 'string' ? !agentCard.trim() : !agentCard)) {
      throw new Error('Either AgentCard or Client must be provided');
    }
    this.a2aConfig = config;
    // 名刺そのものを渡されたら、説明は、もう読める。URL なら、取りに行くまで分からない
    this.description = config.description || (typeof agentCard === 'object' ? agentCard.description : '') || '';
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) {
      throw new Error(`The timeoutMs of remote A2A agent ${this.name} must be a positive finite number, but it is ${this.timeoutMs}.`);
    }
  }

  /** つなぐ準備。初めて動くときに 1 回だけ。名刺を確かめ、送る係を作る */
  private async init(): Promise<void> {
    if (this.isInitialized) {
      return;
    }
    this.client = this.a2aConfig.client;

    const { agentCard } = this.a2aConfig;
    if (agentCard) {
      const card = await resolveAgentCard(agentCard, { timeoutMs: this.timeoutMs });
      if (!this.description && card.description) {
        this.description = adoptCardDescription(card.description);
      }
      this.client ??= createClientFromAgentCard(card, fetchWithTimeout({ timeoutMs: this.timeoutMs }));
    }
    this.isInitialized = true;
  }

  protected async *runAsyncImpl(context: InvocationContext): AsyncGenerator<Event, void, void> {
    const local = { author: this.name, invocationId: context.invocationId, branch: context.branch };
    try {
      await this.init();
    } catch (e) {
      logger.error(`A2ARemoteAgent ${this.name} failed to initialize: ${getErrorMessage(e)}`);
      yield createEvent({ ...local, errorMessage: `Failed to initialize remote A2A agent ${this.name}: ${getErrorMessage(e)}` });
      return;
    }

    let params: MessageSendParams | undefined;
    try {
      // 1. 何を送るかを決める
      const { parts, taskId, contextId } = this.selectParts(context);
      if (parts.length === 0) {
        logger.warn('No parts to send to remote A2A agent. Emitting empty event.');
        yield createEvent({ ...local, ...(contextId && { customMetadata: { [AdkMetadataKeys.CONTEXT_ID]: contextId } }) });
        return;
      }

      // 2. 発言にして、送る
      const { appName, userId, id: sessionId } = context.session;
      const message: Message = {
        kind: 'message',
        messageId: randomUUID(),
        role: 'user',
        parts,
        metadata: getA2ASessionMetadata({ appName, userId, sessionId }),
      };
      if (taskId) message.taskId = taskId;
      if (contextId) message.contextId = contextId;
      params = { message };

      for (const callback of this.a2aConfig.beforeRequestCallbacks ?? []) {
        await callback(context, params);
      }
      if (!this.client) {
        throw new Error(`A2A client is not initialized for agent ${this.name}.`);
      }
      const result = await this.client.sendMessage(params);
      for (const callback of this.a2aConfig.afterRequestCallbacks ?? []) {
        await callback(context, result);
      }

      // 3. 返事を、自分の名前の出来事に戻す
      const adkEvent = toAdkEvent(result, context.invocationId, this.name, context.branch);
      if (adkEvent) {
        new A2ARemoteAgentRunProcessor().updateCustomMetadata(adkEvent, result);
        yield adkEvent;
      }
    } catch (e) {
      const errorMessage = `A2A request failed: ${getErrorMessage(e)}`;
      logger.error(`A2ARemoteAgent ${this.name} failed: ${getErrorMessage(e)}`);
      const customMetadata = {
        [`${A2A_METADATA_KEY_PREFIX}error`]: errorMessage,
        ...(params && { [`${A2A_METADATA_KEY_PREFIX}request`]: params }),
      };
      yield createEvent({ ...local, errorMessage, customMetadata });
    }
  }

  /** 相手が待っていた返事なら、それを同じ仕事へ。そうでなければ、相手がまだ見ていない分を全部（本物の 330〜373 行） */
  private selectParts(context: InvocationContext): { parts: A2APart[]; taskId?: string; contextId?: string } {
    const { session } = context;
    if (session.events.length === 0) {
      throw new Error('No events in session to send');
    }
    const userFnCall = getUserFunctionCallAt(session, session.events.length - 1, this.name);
    if (userFnCall) {
      const { response, taskId, contextId } = userFnCall;
      return { parts: toA2AParts(response.content?.parts, response.longRunningToolIds), taskId, contextId };
    }
    return toMissingRemoteSessionParts(context, session);
  }
}
