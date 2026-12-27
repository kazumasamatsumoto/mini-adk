// 第 36 回: HTTP の出入り口。Node.js の標準（node:http）だけで、体を読み、返事を書く。
// 本物の ADK は、ここを express と、@a2a-js/sdk の agentCardHandler・jsonRpcHandler に任せている（core/src/a2a/agent_to_a2a.ts 503〜532 行）。
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AgentCard } from '../types.ts';
import { A2AError } from './a2a_error.ts';
import type { JsonRpcTransportHandler } from './json_rpc_transport_handler.ts';

export type HttpHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

/** 受け取る体の上限（本物の 510 行と同じ 50MB） */
const MAX_BODY_BYTES = 50 * 1024 * 1024;

/** GET で来た人に、名刺を返す */
export function agentCardHandler(getAgentCard: () => Promise<AgentCard>): HttpHandler {
  return async (_req, res) => sendJson(res, 200, await getAgentCard());
}

/** POST で来た封筒を、開ける係に渡して、返事の封筒を返す */
export function jsonRpcHandler(transportHandler: JsonRpcTransportHandler): HttpHandler {
  return async (req, res) => {
    // JSON だと名乗るものだけを受け取る。よそのページのフォームからは、この形では送れない（本物の 505〜509 行）
    if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) {
      return sendJson(res, 415, { error: 'Content-Type must be application/json' });
    }
    const body = await readBody(req);
    if (body === undefined) {
      return sendJson(res, 413, { error: 'Request body too large' });
    }

    const response = await transportHandler.handle(body);
    // 封筒が読めなかったときだけ 400。ほかは、失敗でも 200 で、理由は封筒の中（ライブラリと同じ）
    const unreadable = 'error' in response && response.error.code === A2AError.parseError('').code;
    sendJson(res, unreadable ? 400 : 200, response);
  };
}

export function sendJson(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

/** 少しずつ届く体を、最後まで集めて、文字にする。大きすぎたら undefined */
async function readBody(req: IncomingMessage): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) {
      chunks.push(chunk);
    }
  }
  return size <= MAX_BODY_BYTES ? Buffer.concat(chunks).toString('utf8') : undefined;
}
