// 第 36 回: エージェントを、A2A で頼みを受けるサーバーにする入口。
// 本物では adk-js/core/src/a2a/agent_to_a2a.ts の toA2a（396〜535 行）と resolveA2aUserBuilder（358〜386 行）。
//
// 本物との違い:
//   - 本物は express のアプリを返す。mini-adk は、ライブラリを足さず、node:http の Server を返す。どちらも、待ち受け（listen）は使う人が始める
//   - 認証（authentication）は無い。認証なしで開くと、はっきり書いたとき（allowUnauthenticated: true）だけ作る。書かなければ投げるのは、本物と同じ
//   - 入口は JSON-RPC だけ。本物は、もう 1 つ、HTTP+JSON の入口（/rest）も作る
//   - 少しずつ返せないので、名刺には streaming: false と書く
//   - 住所の途中の道（basePath・rpcPath）、名刺の差し替え、runner・taskStore の差し替えは無い
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { RunnerConfig } from '../runner/runner.ts';
import type { BaseSessionService } from '../sessions/base_session_service.ts';
import { InMemorySessionService } from '../sessions/in_memory_session_service.ts';
import { describeValueType, getErrorMessage } from '../utils/error_utils.ts';
import { logger } from '../utils/logger.ts';
import type { RunnableRoot } from '../workflow/run_node_as_invocation.ts';
import { getA2AAgentCard, isRunnableRoot } from './agent_card.ts';
import { A2AAgentExecutor } from './agent_executor.ts';
import { DefaultRequestHandler, InMemoryTaskStore } from './server/default_request_handler.ts';
import { agentCardHandler, jsonRpcHandler, sendJson } from './server/http_handlers.ts';
import type { HttpHandler } from './server/http_handlers.ts';
import { JsonRpcTransportHandler } from './server/json_rpc_transport_handler.ts';
import { AGENT_CARD_PATH } from './types.ts';
import type { AgentCard } from './types.ts';

export interface ToA2aOptions {
  /** 名刺に書く住所。省けば 127.0.0.1 */
  host?: string;
  /** 名刺に書くポート。省けば、待ち受けを始めたポート */
  port?: number;
  sessionService?: BaseSessionService;
  /** 認証なしで開く。自分の手元で試すときだけ true にする */
  allowUnauthenticated?: boolean;
}

export async function toA2a(agent: RunnableRoot, options: ToA2aOptions = {}): Promise<Server> {
  if (!isRunnableRoot(agent)) {
    throw new TypeError(`toA2a requires a BaseAgent or Workflow, got ${describeValueType(agent)}.`);
  }
  if (options.allowUnauthenticated !== true) {
    throw new Error('toA2a: refusing to create the A2A server without authentication. For local development only, set `allowUnauthenticated: true`.');
  }
  logger.warn('SECURITY WARNING: the A2A server has NO authentication. Do NOT use this outside of local, trusted development.');

  // 名刺。ポートを OS に選ばせると、番号は、待ち受けを始めるまで決まらない。だから、聞かれたときに作る
  const createAgentCard = (): Promise<AgentCard> => {
    const port = options.port ?? (server.address() as AddressInfo).port;
    const transports = [{ url: `http://${options.host ?? '127.0.0.1'}:${port}/jsonrpc`, transport: 'JSONRPC' }];
    return getA2AAgentCard(agent, transports, { capabilities: { streaming: false } });
  };

  const runnerConfig: RunnerConfig = {
    agent,
    appName: agent.name,
    sessionService: options.sessionService ?? new InMemorySessionService(),
  };
  const agentExecutor = new A2AAgentExecutor({ runner: runnerConfig });
  const requestHandler = new DefaultRequestHandler(new InMemoryTaskStore(), agentExecutor);

  const routes: Record<string, HttpHandler> = {
    [`GET /${AGENT_CARD_PATH}`]: agentCardHandler(createAgentCard),
    'POST /jsonrpc': jsonRpcHandler(new JsonRpcTransportHandler(requestHandler)),
  };

  const server = createServer((req, res) => {
    const path = req.url?.split('?')[0];
    const handler = Object.hasOwn(routes, `${req.method} ${path}`) ? routes[`${req.method} ${path}`] : undefined;
    if (!handler) {
      sendJson(res, 404, { error: 'Not found' });
      return;
    }
    handler(req, res).catch((e) => {
      logger.error(`A2A request failed: ${getErrorMessage(e)}`);
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'Internal server error' });
      }
    });
  });
  return server;
}
