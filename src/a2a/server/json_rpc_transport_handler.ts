// 第 36 回: 届いた文字を、封筒（JSON-RPC 2.0）として開け、中の頼みを DefaultRequestHandler に渡し、返事をまた封筒に入れる。
// 本物の ADK は、ここも @a2a-js/sdk に任せている（JsonRpcTransportHandler の handle）。
// ライブラリとの違い: 分かる用件は message/send だけ。message/stream は、名刺で「できない」と言っているので、断る（文は、ライブラリと同じ）。
import { getErrorMessage } from '../../utils/error_utils.ts';
import type { JSONRPCResponse } from '../types.ts';
import { A2AError } from './a2a_error.ts';
import type { DefaultRequestHandler } from './default_request_handler.ts';

export class JsonRpcTransportHandler {
  private readonly requestHandler: DefaultRequestHandler;

  constructor(requestHandler: DefaultRequestHandler) {
    this.requestHandler = requestHandler;
  }

  /** 封筒を開けて、返事の封筒を返す。失敗も、投げずに、封筒の error に入れる */
  async handle(body: string): Promise<JSONRPCResponse> {
    let id: string | number | null = null;
    try {
      const request = parseRequest(body);
      id = request.id;
      return { jsonrpc: '2.0', id, result: await this.dispatch(request) };
    } catch (e) {
      const error = e instanceof A2AError ? e : A2AError.internalError(getErrorMessage(e));
      return { jsonrpc: '2.0', id, error: error.toJSONRPCError() };
    }
  }

  /** 用件の名前（method）で、呼ぶものを選ぶ */
  private async dispatch({ method, params }: { method: string; params: unknown }): Promise<unknown> {
    switch (method) {
      case 'message/send':
        return this.requestHandler.sendMessage(params);
      case 'message/stream':
        throw A2AError.unsupportedOperation(`Method ${method} requires streaming capability.`);
      default:
        throw A2AError.methodNotFound(method);
    }
  }
}

function parseRequest(body: string): { id: string | number | null; method: string; params: unknown } {
  let request: { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown } | null;
  try {
    request = JSON.parse(body);
  } catch {
    throw A2AError.parseError('Invalid JSON payload.');
  }
  const { jsonrpc, id = null, method, params } = request ?? {};
  const isId = id === null || typeof id === 'string' || Number.isInteger(id);
  if (jsonrpc !== '2.0' || !isId || !method || typeof method !== 'string') {
    throw A2AError.invalidRequest('Invalid JSON-RPC Request.');
  }
  return { id: id as string | number | null, method, params };
}
