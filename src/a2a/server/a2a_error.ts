// 第 36 回: 頼みを受け付けられないときのエラー。番号は、仕様の 8 章（-32700〜-32600 は JSON-RPC 2.0 の決まり、-32001 からは A2A の決まり）。
// 本物では @a2a-js/sdk の A2AError。文も、それに合わせた（contentTypeNotSupported だけは、SDK に無いので、仕様から足した）。

export class A2AError extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.name = 'A2AError';
    this.code = code;
  }

  toJSONRPCError(): { code: number; message: string } {
    return { code: this.code, message: this.message };
  }

  static parseError(message: string) {
    return new A2AError(-32700, message);
  }
  static invalidRequest(message: string) {
    return new A2AError(-32600, message);
  }
  static methodNotFound(method: string) {
    return new A2AError(-32601, `Method not found: ${method}`);
  }
  static invalidParams(message: string) {
    return new A2AError(-32602, message);
  }
  static internalError(message: string) {
    return new A2AError(-32603, message);
  }
  static taskNotFound(taskId: string) {
    return new A2AError(-32001, `Task not found: ${taskId}`);
  }
  static unsupportedOperation(operation: string) {
    return new A2AError(-32004, `Unsupported operation: ${operation}`);
  }
  static contentTypeNotSupported(kind: string) {
    return new A2AError(-32005, `Incompatible content types: ${kind}`);
  }
}
