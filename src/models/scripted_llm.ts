// 第 2 回: 台本どおりに答える、偽物のモデル。テストと、モデルを呼ばない実行のために使う。
// 本物の src には無い。本物のテストが同じ形の偽物を使っている
// （adk-js/core/test/tools/agent_tool_test.ts の class ScriptedResponseLlm extends BaseLlm）。
//
// 第 17 回: 台本の 1 つを、返事の配列にできるようにした（1 回の呼び出しで、細切れを順に yield する）。
// 受け取った stream の値も残す（streams）。本物のテストの CountingMockLlm（core/test/agents/llm_agent_test.ts）も、1 回の呼び出しで配列を返す。
import { BaseLlm } from './base_llm.ts';
import type { LlmRequest } from './llm_request.ts';
import type { LlmResponse } from './llm_response.ts';

export class ScriptedLlm extends BaseLlm {
  /** 受け取った LlmRequest の記録。何を渡されたかを、あとから確かめられる */
  readonly requests: LlmRequest[] = [];

  /** 第 17 回: 受け取った stream の値の記録（呼ばれた順） */
  readonly streams: boolean[] = [];

  /** 台本。呼ばれるたびに、前から 1 つずつ返す。1 つが配列なら、その呼び出しで配列の中身を順に返す */
  private readonly responses: readonly (LlmResponse | readonly LlmResponse[])[];

  constructor({ model = 'scripted-llm', responses }: { model?: string; responses: readonly (LlmResponse | readonly LlmResponse[])[] }) {
    super({ model });
    this.responses = responses;
  }

  // async * を付けた関数は、呼んだだけでは中身が動かない。
  // 呼ぶ側の for await が 1 つ目を取りに来たときに、初めて先頭の行から動き出す。
  override async *generateContentAsync(
    llmRequest: LlmRequest,
    stream = false,
  ): AsyncGenerator<LlmResponse, void> {
    const scripted = this.responses[this.requests.length];
    this.requests.push(llmRequest);
    this.streams.push(stream);
    if (scripted === undefined) {
      throw new Error(`ScriptedLlm: 台本が尽きた（${this.requests.length} 回目の呼び出し）`);
    }
    if (Array.isArray(scripted)) {
      for (const llmResponse of scripted as readonly LlmResponse[]) {
        yield llmResponse;
      }
      return;
    }
    yield scripted as LlmResponse;
  }
}
