// 第 25 回: 全部のエージェントに、同じ指示を足すプラグイン GlobalInstructionPlugin。モデルを呼ぶ前の口で、依頼の指示文を書き換える。
// 本物では adk-js/core/src/plugins/global_instruction_plugin.ts の class GlobalInstructionPlugin（26〜110 行）。
//
// 返事は差し替えない（いつも undefined を返す）ので、束ねる係は次のプラグインへ進み、モデルもそのまま呼ばれる。
// 書き換えるのは、呼ぶ側と同じ 1 つの llmRequest。だから、返さなくても届く。
//
// 本物との違い: 本物の指示文は、文字のほかに、Part・配列・Content のこともあり、形ごとに前へ足す（79〜97 行）。
// mini-adk の指示文は文字だけなので、文字の場合だけがある。
import type { Context } from '../agents/context.ts';
import { injectSessionState } from '../agents/instructions.ts';
import type { InstructionProvider } from '../agents/llm_agent.ts';
import { ReadonlyContext } from '../agents/readonly_context.ts';
import type { LlmRequest } from '../models/llm_request.ts';
import type { LlmResponse } from '../models/llm_response.ts';
import { BasePlugin } from './base_plugin.ts';

export class GlobalInstructionPlugin extends BasePlugin {
  private readonly globalInstruction?: string | InstructionProvider;

  /** 指示は、文字（{key} を state の値で埋める）か、指示を返す関数（返した文をそのまま使う） */
  constructor(globalInstruction?: string | InstructionProvider, name = 'global_instruction') {
    super(name);
    this.globalInstruction = globalInstruction;
  }

  override async beforeModelCallback(params: {
    callbackContext: Context;
    llmRequest: LlmRequest;
  }): Promise<LlmResponse | undefined> {
    if (!this.globalInstruction) {
      return undefined;
    }

    const readonlyContext = new ReadonlyContext(params.callbackContext.invocationContext);
    const finalGlobalInstruction = await this.resolveGlobalInstruction(readonlyContext);
    if (!finalGlobalInstruction) {
      return undefined;
    }

    params.llmRequest.config ??= {};
    const existingInstruction = params.llmRequest.config.systemInstruction;
    if (!existingInstruction) {
      params.llmRequest.config.systemInstruction = finalGlobalInstruction;
      return undefined;
    }

    params.llmRequest.config.systemInstruction = `${finalGlobalInstruction}\n\n${existingInstruction}`;
    return undefined;
  }

  private async resolveGlobalInstruction(readonlyContext: ReadonlyContext): Promise<string> {
    if (typeof this.globalInstruction === 'string') {
      return await injectSessionState(this.globalInstruction, readonlyContext);
    }
    return await this.globalInstruction!(readonlyContext);
  }
}
