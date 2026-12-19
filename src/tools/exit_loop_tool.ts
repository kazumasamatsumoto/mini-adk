// 第 15 回: LoopAgent の繰り返しを止める道具 exit_loop。
// 本物では adk-js/core/src/tools/exit_loop_tool.ts の class ExitLoopTool（20〜52 行）と EXIT_LOOP（57 行）。
// 中身は 2 行だけ: actions.escalate と actions.skipSummarization を true にして、'' を返す（45〜51 行）。
//   escalate … 関数の結果の出来事に載り、LoopAgent が読んで止まる（loop_agent.ts 176〜178 行）。
//   skipSummarization … isFinalResponse が true を返すので、道具を呼んだ LlmAgent も、結果をまとめるためにモデルを呼び直さない。
import type { FunctionDeclaration } from '../genai_types.ts';
import { BaseTool } from './base_tool.ts';
import type { RunAsyncToolRequest } from './base_tool.ts';

/** LoopAgent の中の LlmAgent が呼ぶと、繰り返しが止まる道具 */
export class ExitLoopTool extends BaseTool {
  constructor() {
    super({
      name: 'exit_loop',
      description: 'Exits the loop.\n\nCall this function only when you are instructed to do so.',
    });
  }

  /** 宣言は、名前と説明だけ（引数が無い） */
  override _getDeclaration(): FunctionDeclaration {
    return {
      name: this.name,
      description: this.description,
    };
  }

  /** 本物では toolContext は省けない。mini-adk の RunAsyncToolRequest では省けるので、無ければ投げる */
  override async runAsync({ toolContext }: RunAsyncToolRequest): Promise<unknown> {
    if (!toolContext) {
      throw new Error('exit_loop needs toolContext.');
    }
    toolContext.actions.escalate = true;
    toolContext.actions.skipSummarization = true;
    return '';
  }
}

/** ExitLoopTool を 1 つ作っておいたもの。エージェントの tools にそのまま入れる */
export const EXIT_LOOP = new ExitLoopTool();
