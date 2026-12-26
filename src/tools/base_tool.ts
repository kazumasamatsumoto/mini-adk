// 第 4 回: 道具（ツール）の土台。
// 本物では adk-js/core/src/tools/base_tool.ts の abstract class BaseTool（70〜182 行）。
//
// 道具は、モデルが「これを動かしてほしい」と頼める関数のこと。道具には仕事が 2 つある。
//   1. モデルに自分を知らせる … 名前・説明・引数の形を書いた「関数の宣言」を、モデルへの依頼（LlmRequest）に足す（processLlmRequest）
//   2. 頼まれたら動く … モデルが作った引数を受け取って、結果を返す（runAsync）
// この回で追うのは 1。2 を呼ぶ側（エージェントのループ）は第 7 回で作る。
import type { Context } from '../agents/context.ts';
import type { FunctionDeclaration } from '../genai_types.ts';
import { registerToolDeclaration } from '../models/llm_request.ts';
import type { LlmRequest } from '../models/llm_request.ts';

/**
 * runAsync に渡すもの。args は、モデルが作った引数。
 * toolContext は道具に渡す文脈（agents/context.ts の Context。第 8 回から）。
 * 本物では toolContext は省けない。mini-adk は、第 4 回のように args だけでも呼べるよう、省けるようにした。
 */
export interface RunAsyncToolRequest {
  args: Record<string, unknown>;
  toolContext?: Context;
}

/**
 * processLlmRequest に渡すもの。llmRequest は、これからモデルに送る依頼。
 * toolContext は第 12 回から（agents/llm_agent.ts の runOneStepAsync が渡す）。本物では省けない。
 */
export interface ToolProcessLlmRequest {
  toolContext?: Context;
  llmRequest: LlmRequest;
}

/** BaseTool の constructor に渡すもの。本物には customMetadata もある */
export interface BaseToolParams {
  name: string;
  description: string;
  /** 第 26 回: 答えがすぐには出ない道具か */
  isLongRunning?: boolean;
}

/** すべての道具の親。FunctionTool は、これを継ぐ */
export abstract class BaseTool {
  /** 道具の名前。モデルは、この名前で道具を呼ぶ */
  readonly name: string;
  /** 道具の説明。モデルは、これを読んで、いつ使うかを決める */
  readonly description: string;
  /** 第 26 回: 答えがすぐには出ない道具か。省けば false */
  readonly isLongRunning: boolean;

  constructor(params: BaseToolParams) {
    this.name = params.name;
    this.description = params.description;
    this.isLongRunning = params.isLongRunning ?? false;
  }

  /**
   * この道具の「関数の宣言」を返す。子のクラスが上書きする。
   * undefined を返す道具は、LlmRequest に宣言を足さない
   * （本物では、Gemini に組み込みの Google 検索のように、手元で宣言を作らない道具がそうなる）。
   */
  _getDeclaration(): FunctionDeclaration | undefined {
    return undefined;
  }

  /** 道具を動かす。子のクラスが中身を書く */
  abstract runAsync(request: RunAsyncToolRequest): Promise<unknown>;

  /**
   * モデルに送る前の依頼（LlmRequest）に、この道具を足す。
   * 本物で呼ぶ側は、agents/llm_agent.ts の runOneStepAsync の中の `await tool.processLlmRequest({toolContext, llmRequest})`（2666 行）。
   *
   * 本物との違い: 本物は、同じ名前で先に入っているのが「モデルの中で動く道具」（in-model tool）なら、
   * エラーにせず置き換える（base_tool.ts 162〜167 行）。mini-adk にはその種類の道具が無いので、同じ名前は、いつもエラー。
   */
  async processLlmRequest({ llmRequest }: ToolProcessLlmRequest): Promise<void> {
    const functionDeclaration = this._getDeclaration();
    if (!functionDeclaration) {
      return;
    }

    if (llmRequest.toolsDict && Object.hasOwn(llmRequest.toolsDict, this.name)) {
      throw new Error(`Duplicate tool name: ${this.name}`);
    }

    registerToolDeclaration({
      llmRequest,
      tool: this,
      declaration: functionDeclaration,
    });
  }
}
