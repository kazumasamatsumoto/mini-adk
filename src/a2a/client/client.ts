// 第 38 回: 頼みを封筒に入れて HTTP で送り、返ってきた封筒を開ける係。
// 本物の ADK は、ここを自分では書かず、ライブラリ @a2a-js/sdk に任せている（a2a_remote_agent.ts の 215〜225 行で作り、483 行で sendMessage を呼ぶ）。
//
// ライブラリとの違い: 送り方は JSON-RPC の message/send だけ。少しずつ受け取る sendMessageStream と、HTTP+JSON・gRPC の送り方は無い
import { randomUUID } from 'node:crypto';
import type { FetchFunction } from '../../utils/fetch_utils.ts';
import type { AgentCard, JSONRPCResponse, Message, MessageSendParams, Task } from '../types.ts';

/** 送る係の形。RemoteA2AAgent は、これだけを知っている */
export interface Client {
  sendMessage(params: MessageSendParams): Promise<Message | Task>;
}

/** 名刺を見て、送る係を作る */
export function createClientFromAgentCard(card: AgentCard, fetchImpl: FetchFunction): Client {
  const main = { url: card.url, transport: card.preferredTransport ?? 'JSONRPC' };
  const target = [main, ...(card.additionalInterfaces ?? [])].find(({ transport }) => transport === 'JSONRPC');
  if (!target) {
    throw new Error(`No JSONRPC interface in agent card: ${card.name}`);
  }
  return new JsonRpcClient(target.url, fetchImpl);
}

export class JsonRpcClient implements Client {
  private readonly url: string;
  private readonly fetchImpl: FetchFunction;

  constructor(url: string, fetchImpl: FetchFunction) {
    this.url = url;
    this.fetchImpl = fetchImpl;
  }

  async sendMessage(params: MessageSendParams): Promise<Message | Task> {
    const envelope = { jsonrpc: '2.0', id: randomUUID(), method: 'message/send', params };
    const response = await this.fetchImpl(this.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(envelope),
    });
    const text = await response.text();
    const answer = parseEnvelope(text);
    if (!answer) {
      throw new Error(`A2A server did not return a JSON-RPC response (HTTP ${response.status}).`);
    }
    if ('error' in answer) {
      throw new Error(`${answer.error.message} (code ${answer.error.code})`);
    }
    return answer.result as Message | Task;
  }
}

/** 返ってきた文字を、封筒として読む。封筒でなければ undefined */
function parseEnvelope(text: string): JSONRPCResponse | undefined {
  try {
    const body = JSON.parse(text);
    return body?.error?.message || body?.result?.kind ? body : undefined;
  } catch {
    return undefined;
  }
}
