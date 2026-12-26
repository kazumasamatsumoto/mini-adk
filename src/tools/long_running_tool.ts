// 第 26 回: 長く走る道具 LongRunningFunctionTool。答えがすぐには出ない仕事（人の承認・時間のかかる処理など）を頼む道具。
// 本物では adk-js/core/src/tools/long_running_tool.ts の class LongRunningFunctionTool（28〜52 行）。
//
// 裏で走らせ続ける仕組みは、ここには無い。FunctionTool との違いは 2 つだけ:
//   1. isLongRunning を true にする … 読むのは agents/functions.ts と agents/llm_agent.ts（印を付ける・結果を待たない）
//   2. 宣言の説明の後ろに、1 文を足す … 読むのはモデル（途中の状態が返ったら、もう一度呼ばない）
import type { FunctionDeclaration } from '../genai_types.ts';
import { FunctionTool } from './function_tool.ts';
import type { ToolInputParameters, ToolOptions } from './function_tool.ts';

/** 説明の後ろに足す文（本物と同じ文） */
const LONG_RUNNING_INSTRUCTION = `

NOTE: This is a long-running operation. Do not call this tool again if it has already returned some intermediate or pending status.`;

/** 長く走る道具。execute は、途中の状態（受け付けた番号など）を返すか、何も返さない */
export class LongRunningFunctionTool<TParameters extends ToolInputParameters = undefined> extends FunctionTool<TParameters> {
  constructor(options: ToolOptions<TParameters>) {
    super({ ...options, isLongRunning: true });
  }

  /** 宣言の説明の後ろに、もう一度呼ばないでという文を足す */
  override _getDeclaration(): FunctionDeclaration {
    const declaration = super._getDeclaration();
    if (declaration.description) {
      declaration.description += LONG_RUNNING_INSTRUCTION;
    } else {
      declaration.description = LONG_RUNNING_INSTRUCTION.trimStart();
    }
    return declaration;
  }
}
