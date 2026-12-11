// 第 2 回: 台本どおりに答える、偽物のモデル。テストと、モデルを呼ばない実行のために使う。
// 本物の src には無い。本物のテストが同じ形の偽物を使っている
// （adk-js/core/test/tools/agent_tool_test.ts の class ScriptedResponseLlm extends BaseLlm）。
import { BaseLlm } from './base_llm.ts';
import type { LlmRequest } from './llm_request.ts';
import type { LlmResponse } from './llm_response.ts';

export class ScriptedLlm extends BaseLlm {
  /** 受け取った LlmRequest の記録。何を渡されたかを、あとから確かめられる */
  readonly requests: LlmRequest[] = [];

  /** 台本。呼ばれるたびに、前から 1 つずつ返す */
  private readonly responses: readonly LlmResponse[];

  constructor({ model = 'scripted-llm', responses }: { model?: string; responses: readonly LlmResponse[] }) {
    super({ model });
    this.responses = responses;
  }

  // async * を付けた関数は、呼んだだけでは中身が動かない。
  // 呼ぶ側の for await が 1 つ目を取りに来たときに、初めて先頭の行から動き出す。
  override async *generateContentAsync(
    llmRequest: LlmRequest,
  ): AsyncGenerator<LlmResponse, void> {
    const llmResponse = this.responses[this.requests.length];
    this.requests.push(llmRequest);
    if (llmResponse === undefined) {
      throw new Error(`ScriptedLlm: 台本が尽きた（${this.requests.length} 回目の呼び出し）`);
    }
    yield llmResponse;
  }
}
