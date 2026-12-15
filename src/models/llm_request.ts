// 第 2 回: モデルに渡すもの。第 4 回で、道具（toolsDict と registerToolDeclaration）を足した。
// 本物では adk-js/core/src/models/llm_request.ts の interface LlmRequest（29〜78 行）と、
// registerToolDeclaration（425〜448 行）・registerTool（454〜464 行）。
import type { Content, FunctionDeclaration, GenerateContentConfig, Tool } from '../genai_types.ts';
import type { BaseTool } from '../tools/base_tool.ts';

/**
 * モデルへの 1 回の依頼。エージェントがこれを組み立てて、BaseLlm.generateContentAsync に渡す。
 *
 * 本物にあって、まだ作っていない項目:
 * allowedTools（使ってよい道具の絞り込み）・liveConnectConfig（音声などのライブ用）・キャッシュの設定など。
 */
export interface LlmRequest {
  /** モデルの名前。省いたら、呼ばれた BaseLlm の model を使う */
  model?: string;

  /** モデルに見せる発言の列（ユーザーの質問や、これまでのやり取り） */
  contents: Content[];

  /** 追加の設定（指示文と、道具の宣言 config.tools） */
  config?: GenerateContentConfig;

  /**
   * 道具の一覧（第 4 回）。名前から、道具そのものを引く辞書。モデルには送らない。
   * モデルが「get_weather を動かして」と名前で頼んできたとき、動かす相手をここから探す（探す側は第 7 回で作る）。
   *
   * 本物との違い: 本物では省けない（toolsDict: {[key: string]: BaseTool}）。
   * mini-adk は、道具を使わない第 2 回・第 3 回の依頼（contents だけ）がそのまま書けるように、省けるようにした。
   * 省いた依頼に道具を足すときは、registerToolDeclaration が作る。
   */
  toolsDict?: Record<string, BaseTool>;
}

/**
 * 指示文を、依頼に足す（第 11 回）。すでにあれば、空行をはさんで後ろにつなぐ。
 * 本物では llm_request.ts の appendInstructions（353〜377 行）。本物は、画像などを含む Content も受け取る。
 */
export function appendInstructions(llmRequest: LlmRequest, instructions: readonly string[]): void {
  if (instructions.length === 0) {
    return;
  }
  llmRequest.config ??= {};
  const current = llmRequest.config.systemInstruction;
  llmRequest.config.systemInstruction = [...(current ? [current] : []), ...instructions].join('\n\n');
}

/** registerToolDeclaration に渡すもの */
export interface RegisterToolDeclarationParams {
  llmRequest: LlmRequest;
  tool: BaseTool;
  declaration: FunctionDeclaration;
}

/** 関数の宣言の列（functionDeclarations）を持つ Tool か */
function isToolWithFunctionDeclarations(
  tool: Tool,
): tool is Tool & { functionDeclarations: FunctionDeclaration[] } {
  return Array.isArray(tool.functionDeclarations);
}

/**
 * 道具と、その関数の宣言を、依頼に足す。足す先は 2 つ。
 *   - llmRequest.toolsDict … 道具そのもの（手元に残る。あとで動かすため）
 *   - llmRequest.config.tools … 関数の宣言（モデルに送る。モデルに道具を知らせるため）
 * BaseTool.processLlmRequest が、これを呼ぶ。
 *
 * 本物との違い: 本物は、同じ名前の道具がすでにあると警告を出す（430〜437 行）。mini-adk は、
 * その前に BaseTool.processLlmRequest がエラーにするので、出さない。
 */
export function registerToolDeclaration({
  llmRequest,
  tool,
  declaration,
}: RegisterToolDeclarationParams): void {
  // 本物では toolsDict は必ずある。mini-adk は省けるので、無ければここで作る
  llmRequest.toolsDict ??= Object.create(null) as Record<string, BaseTool>;
  registerTool(llmRequest.toolsDict, tool);

  llmRequest.config ??= {};
  llmRequest.config.tools ??= [];
  const existingTool = llmRequest.config.tools.find(isToolWithFunctionDeclarations);
  if (existingTool) {
    // 2 つ目からの道具は、同じ列に並べる。同じ名前の宣言があれば、置き換える
    const declarations = existingTool.functionDeclarations;
    const existingIndex = declarations.findIndex(
      (existing) => existing.name === declaration.name,
    );
    if (existingIndex !== -1) {
      declarations[existingIndex] = declaration;
    } else {
      declarations.push(declaration);
    }
  } else {
    // 1 つ目の道具。宣言の列を持つ Tool を、新しく 1 つ足す
    llmRequest.config.tools.push({ functionDeclarations: [declaration] });
  }
}

/**
 * 道具を、名前を鍵にして toolsDict に入れる。
 * ふつうの代入（toolsDict[tool.name] = tool）でなく defineProperty を使うのは、本物と同じ理由:
 * __proto__ のような名前の道具でも、辞書の「自分の項目」として入るようにするため。
 */
export function registerTool(toolsDict: Record<string, BaseTool>, tool: BaseTool): void {
  Object.defineProperty(toolsDict, tool.name, {
    value: tool,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}
