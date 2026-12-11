// 第 3 回: 手元の claude コマンドを、モデルとして呼ぶ（文章だけを返す所まで）。
// 第 5 回: 関数呼び出しに対応した（宣言を指示文とスキーマに直して渡し、返事の functionCalls を functionCall の Part に戻す）。
//
// 本物であたる所は adk-js/core/src/models/google_llm.ts の class Gemini extends BaseLlm。
// Gemini は API キーを受け取り（constructor。無ければ環境変数 GOOGLE_GENAI_API_KEY・GOOGLE_API_KEY・GEMINI_API_KEY を見る）、
// generateContentAsync の中で、ネットワーク越しに API を呼ぶ:
//   const response = await this.apiClient.models.generateContent(params);
//   const llmResponse = createLlmResponse(response);
//   yield llmResponse;
// ClaudeCliLlm は同じ 3 行の形で、API の代わりに、ログイン済みの公式の claude コマンドを子プロセスとして起動する。
// このクラスは API キーもログイン情報も持たない。渡すのは引数だけ、受け取るのは標準出力の JSON だけ。
//
// 規約の注意: 公式のコマンドをそのまま呼ぶだけ。ログイン情報（トークンなど）を取り出さない・ほかの道具に渡さない。
// 自分のマシンで自分が使う前提で、ほかの人に使わせるサービスにはしない。規約は変わることがあるので、使う前に自分で確かめる。
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Content, Part } from '../genai_types.ts';
import { BaseLlm } from './base_llm.ts';
import {
  buildFunctionCallSchema,
  buildFunctionSystemInstruction,
  collectFunctionDeclarations,
} from './claude_cli_functions.ts';
import type { LlmRequest } from './llm_request.ts';
import type { LlmResponse } from './llm_response.ts';

/**
 * 子プロセスを起動して、標準出力を文字列で返す関数の型。
 * テストでは、ここを偽物に差し替える（claude を呼ばない）。
 */
export type RunCommand = (command: string, args: readonly string[]) => Promise<string>;

/** claude -p --output-format json が標準出力に書く JSON のうち、この回で読む項目 */
export interface ClaudeResult {
  /** 失敗なら true */
  is_error?: boolean;
  /** 'success' や、失敗の種類の名前 */
  subtype?: string;
  /** 返事の文字列（--json-schema を付けたときは、JSON を文字列にしたもの） */
  result?: string;
  /** --json-schema のスキーマどおりに作られた、返事のオブジェクト */
  structured_output?: {
    text?: string;
    /** 関数呼び出しの列（第 5 回。宣言のある依頼のときだけ） */
    functionCalls?: { name?: string; args?: Record<string, unknown> }[];
  };
}

/** 返事の形を決めるスキーマ。文章（text）が 1 つだけ。宣言のある依頼では、buildFunctionCallSchema のものを使う */
const TEXT_SCHEMA = {
  type: 'object',
  properties: { text: { type: 'string' } },
  required: ['text'],
};

/** 指示文（systemInstruction）が無いときに渡す、短い指示 */
const DEFAULT_SYSTEM_PROMPT = 'あなたは、質問に答えるアシスタントです。';

/** buildClaudeArgs が受け取るもの */
export interface ClaudeArgsParams {
  /** モデルへの入力（質問の文章） */
  prompt: string;
  /** モデルの名前 */
  model: string;
  /** 指示文 */
  systemPrompt: string;
  /** 返事のスキーマ（第 5 回）。省いたら、文章だけのスキーマ */
  jsonSchema?: Record<string, unknown>;
}

/**
 * claude コマンドに渡す引数を組み立てる。
 * 入力（prompt）は -p のすぐ後ろに置く（claude --help では --tools <tools...> と、値をいくつも取れる形なので、そのすぐ後ろには置かない）。
 */
export function buildClaudeArgs({ prompt, model, systemPrompt, jsonSchema = TEXT_SCHEMA }: ClaudeArgsParams): string[] {
  return [
    // -p: 画面を開かず、返事を標準出力に書いて終わる
    '-p', prompt,
    // どのモデルで答えるか（haiku・sonnet などの別名か、正式な名前）
    '--model', model,
    // 返事の文章だけでなく、結果・使用量などをまとめた JSON を 1 つ書かせる
    '--output-format', 'json',
    // 組み込みの道具（ファイルを読む・コマンドを動かす など）を 1 つも渡さない
    '--tools', '',
    // 設定にある MCP サーバー（外の道具）をつながない
    '--strict-mcp-config',
    // ユーザー・プロジェクト・ローカルの設定ファイルを読まない
    '--setting-sources', '',
    // 指示文を、まるごとこちらのものに置き換える
    '--system-prompt', systemPrompt,
    // 返事を、このスキーマどおりの JSON にさせる（structured_output に入って返る）
    '--json-schema', JSON.stringify(jsonSchema),
  ];
}

/** 発言 1 つから、文章（text の Part）だけをつなげて取り出す */
function textOf(content: Content): string {
  return (content.parts ?? []).map((part) => part.text ?? '').join('');
}

/**
 * 発言の列（contents）を、claude コマンドの入力（1 つの文字列）に直す。
 * 発言が 1 つならその文章だけ。2 つ以上なら「user: …」「model: …」と 1 行ずつ並べる。
 */
export function contentsToPrompt(contents: readonly Content[]): string {
  const [only] = contents;
  if (contents.length === 1 && only !== undefined) {
    return textOf(only);
  }
  return contents.map((content) => `${content.role ?? 'user'}: ${textOf(content)}`).join('\n');
}

/**
 * claude の JSON を LlmResponse に直す。
 * 本物の Gemini では、createLlmResponse（adk-js/core/src/models/llm_response.ts）が、
 * API の答えを LlmResponse に直している。
 */
export function toLlmResponse(result: ClaudeResult): LlmResponse {
  if (result.is_error) {
    return {
      errorCode: result.subtype ?? 'UNKNOWN_ERROR',
      errorMessage: result.result ?? '',
    };
  }
  const output = result.structured_output;
  if (output?.text === undefined) {
    return {
      errorCode: 'NO_STRUCTURED_OUTPUT',
      errorMessage: 'claude の出力に structured_output.text が無い',
    };
  }
  const functionCalls = output.functionCalls ?? [];
  const parts: Part[] = [];
  // 文章の Part。関数を呼ぶときの空の text は入れない
  if (output.text !== '' || functionCalls.length === 0) {
    parts.push({ text: output.text });
  }
  // 関数呼び出しを 1 つずつ functionCall の Part に（id は付けない）
  for (const { name, args } of functionCalls) {
    parts.push({ functionCall: { name, args } });
  }
  return { content: { role: 'model', parts } };
}

const execFileAsync = promisify(execFile);

/**
 * 本当に子プロセスを起動する関数。ClaudeCliLlm の runCommand の既定値。
 * 失敗（終了コード・壊れた JSON）と時間切れの扱いは、第 6 回で作る。
 * 第 5 回から export する（実行例 examples/ep05.ts が、包んで標準出力を覗くため）。
 */
export const execCommand: RunCommand = async (command, args) => {
  const running = execFileAsync(command, [...args], { maxBuffer: 16 * 1024 * 1024 });
  // 標準入力を閉じる。「入力はもう来ない」と子プロセスに伝える
  running.child.stdin?.end();
  const { stdout } = await running;
  return stdout;
};

/** ClaudeCliLlm を作るときに渡すもの。本物の GeminiParams と違い、apiKey が無い */
export interface ClaudeCliLlmParams {
  /** モデルの名前。claude の --model に渡す（既定は haiku） */
  model?: string;
  /** 起動するコマンドの名前（既定は claude） */
  command?: string;
  /** 子プロセスを起動する関数。テストでは偽物を渡す */
  runCommand?: RunCommand;
}

export class ClaudeCliLlm extends BaseLlm {
  /** 起動するコマンドの名前 */
  readonly command: string;

  /** 子プロセスを起動する関数。テストでは偽物に差し替える */
  private readonly runCommand: RunCommand;

  // API キーを受け取る引数は無い（本物の Gemini の constructor には apiKey がある）
  constructor(params: ClaudeCliLlmParams = {}) {
    const { model = 'haiku', command = 'claude', runCommand = execCommand } = params;
    super({ model });
    this.command = command;
    this.runCommand = runCommand;
  }

  override async *generateContentAsync(
    llmRequest: LlmRequest,
  ): AsyncGenerator<LlmResponse, void> {
    const systemInstruction = llmRequest.config?.systemInstruction ?? DEFAULT_SYSTEM_PROMPT;
    // 第 5 回: 依頼に入っている関数の宣言を集める（依頼そのものは書き換えない）
    const declarations = collectFunctionDeclarations(llmRequest.config?.tools);
    const hasFunctions = declarations.length > 0;
    const args = buildClaudeArgs({
      prompt: contentsToPrompt(llmRequest.contents),
      model: llmRequest.model ?? this.model,
      // 宣言を、指示文に足す（本物の appendInstructions と同じく、空行で区切る）
      systemPrompt: hasFunctions
        ? `${systemInstruction}\n\n${buildFunctionSystemInstruction(declarations)}`
        : systemInstruction,
      // 宣言を、返事のスキーマにする（宣言が無ければ、第 3 回と同じ文章だけのスキーマ）
      jsonSchema: hasFunctions ? buildFunctionCallSchema(declarations) : undefined,
    });
    // 子プロセスを起動し、終わるまで待って、標準出力（JSON の文字列）を受け取る
    const stdout = await this.runCommand(this.command, args);
    const result = JSON.parse(stdout) as ClaudeResult;
    const llmResponse = toLlmResponse(result);
    yield llmResponse;
  }
}
