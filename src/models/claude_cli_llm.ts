// 第 3 回: 手元の claude コマンドを、モデルとして呼ぶ（文章だけを返す所まで）。
// 第 5 回: 関数呼び出しに対応した（宣言を指示文とスキーマに直して渡し、返事の functionCalls を functionCall の Part に戻す）。
// 第 6 回: 子プロセスを spawn で起動し、失敗（起動できない・終了コード・壊れた JSON）・時間切れと中止（AbortSignal）・使用量（usage）を扱う。
// 第 7 回: 入力に、関数呼び出しと関数の結果も入れる（convertFunctionPartsToText で文章の Part に直してから contentsToPrompt に渡す）。
// 第 17 回: stream が true で、関数の宣言が無い依頼なら、claude を --output-format stream-json --include-partial-messages で起動し、
// 標準出力の行（1 行 1 つの JSON）を 1 行ずつ読んで、文章の細切れ（text_delta）を partial の返事として yield する。
// 本物の Gemini の stream の枝（google_llm.ts 306〜329 行）と同じく、細切れは StreamingResponseAggregator に通し、最後に close() の束ねた返事を返す。
// 関数の宣言がある依頼は、stream が true でも細切れにしない（--json-schema を付けると、claude が流す細切れは
// 返事の JSON の書きかけ（input_json_delta）になり、文章として読めないため。claude 2.1.347 で確かめた）。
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
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Content, GenerateContentResponseUsageMetadata, Part } from '../genai_types.ts';
import { BaseLlm } from './base_llm.ts';
import {
  buildFunctionCallSchema,
  buildFunctionSystemInstruction,
  collectFunctionDeclarations,
  convertFunctionPartsToText,
} from './claude_cli_functions.ts';
import type { LlmRequest } from './llm_request.ts';
import type { LlmResponse } from './llm_response.ts';
import { StreamingResponseAggregator } from '../utils/streaming_utils.ts';

/** RunCommand に渡すもの（第 6 回） */
export interface RunCommandOptions {
  /** 止まったら（時間切れ・中止）、子プロセスを止めて、その理由（signal.reason）を投げる */
  signal?: AbortSignal;
}

/**
 * 子プロセスを起動して、標準出力を文字列で返す関数の型。
 * テストでは、ここを偽物に差し替える（claude を呼ばない）。
 */
export type RunCommand = (command: string, args: readonly string[], options?: RunCommandOptions) => Promise<string>;

/**
 * 第 17 回: 子プロセスを起動して、標準出力を 1 行ずつ返す関数の型。子プロセスが終わるのを待たずに、行が届くたびに yield する。
 * テストでは、ここを偽物に差し替える（claude を呼ばない）。
 */
export type StreamCommand = (command: string, args: readonly string[], options?: RunCommandOptions) => AsyncGenerator<string, void, undefined>;

/**
 * 子プロセスの失敗（第 6 回）。起動できない・終了コードが 0 でない・出力が JSON として読めない、のどれか。
 * 時間切れと中止は、このエラーではなく、signal.reason（TimeoutError・AbortError）をそのまま投げる。
 */
export class ClaudeCliError extends Error {
  /** 終了コード。起動できなかったときや、出力が読めなかったときは undefined */
  readonly exitCode?: number;
  /** 子プロセスの標準出力 */
  readonly stdout?: string;
  /** 子プロセスの標準エラー */
  readonly stderr?: string;

  constructor(message: string, options: { exitCode?: number; stdout?: string; stderr?: string; cause?: unknown } = {}) {
    super(message, { cause: options.cause });
    this.name = 'ClaudeCliError';
    this.exitCode = options.exitCode;
    this.stdout = options.stdout;
    this.stderr = options.stderr;
  }
}

/** claude の JSON の usage（第 6 回。この回で読む項目だけ） */
export interface ClaudeUsage {
  /** キャッシュを使わずに読んだトークン */
  input_tokens?: number;
  /** 読んで、キャッシュに書いたトークン */
  cache_creation_input_tokens?: number;
  /** キャッシュから読んだトークン */
  cache_read_input_tokens?: number;
  /** 書いた（答えた）トークン */
  output_tokens?: number;
}

/** claude -p --output-format json が標準出力に書く JSON のうち、この回で読む項目 */
export interface ClaudeResult {
  /** 失敗なら true */
  is_error?: boolean;
  /** 'success' や、失敗の種類の名前（is_error が true でも 'success' のことがある） */
  subtype?: string;
  /** API が失敗したときの HTTP の番号（第 6 回。例: 存在しないモデル名で 404） */
  api_error_status?: number;
  /** 使用量（第 6 回） */
  usage?: ClaudeUsage;
  /** 返事の文字列（--json-schema を付けたときは、JSON を文字列にしたもの） */
  result?: string;
  /** --json-schema のスキーマどおりに作られた、返事のオブジェクト */
  structured_output?: {
    text?: string;
    /** 関数呼び出しの列（第 5 回。宣言のある依頼のときだけ） */
    functionCalls?: { name?: string; args?: Record<string, unknown> }[];
  };
}

/**
 * 第 17 回: claude -p --output-format stream-json が 1 行ずつ書く JSON のうち、この回で読む項目。
 * 文章の細切れは type が stream_event で、event.delta.type が text_delta のもの（--include-partial-messages を付けたときだけ出る）。
 * 最後の行は type が result で、--output-format json の JSON（ClaudeResult）と同じ項目を持つ。
 */
export interface ClaudeStreamMessage extends ClaudeResult {
  /** system・stream_event・assistant・result など */
  type?: string;
  /** stream_event のときの中身 */
  event?: { type?: string; delta?: { type?: string; text?: string; partial_json?: string } };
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

/** buildClaudeStreamArgs が受け取るもの（第 17 回。返事のスキーマは渡さない） */
export type ClaudeStreamArgsParams = Omit<ClaudeArgsParams, 'jsonSchema'>;

/**
 * 第 17 回: 細切れで返してもらうときの引数。buildClaudeArgs との違いは 3 つ:
 * --output-format を stream-json に、--verbose と --include-partial-messages を足し、--json-schema を付けない。
 */
export function buildClaudeStreamArgs({ prompt, model, systemPrompt }: ClaudeStreamArgsParams): string[] {
  return [
    '-p', prompt,
    '--model', model,
    // 1 行に 1 つの JSON を、できたそばから書かせる
    '--output-format', 'stream-json',
    // -p で stream-json を使うときに要る
    '--verbose',
    // 返事の書きかけ（文章の細切れ）も、1 行ずつ書かせる
    '--include-partial-messages',
    '--tools', '',
    '--strict-mcp-config',
    '--setting-sources', '',
    '--system-prompt', systemPrompt,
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
 * claude の usage を、本物の usageMetadata と同じ名前の項目に直す（第 6 回）。
 * 読み込んだトークン（promptTokenCount）は、キャッシュの有無で分かれた 3 つの足し算。
 */
export function toUsageMetadata(usage: ClaudeUsage): GenerateContentResponseUsageMetadata {
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const prompt = (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + cacheRead;
  const output = usage.output_tokens ?? 0;
  return {
    promptTokenCount: prompt,
    cachedContentTokenCount: cacheRead,
    candidatesTokenCount: output,
    totalTokenCount: prompt + output,
  };
}

/**
 * claude の JSON を LlmResponse に直す。
 * 本物の Gemini では、createLlmResponse（adk-js/core/src/models/llm_response.ts）が、
 * API の答えを LlmResponse に直している。使用量は、うまくいったときも失敗したときも入れる（本物と同じ）。
 */
export function toLlmResponse(result: ClaudeResult): LlmResponse {
  // 第 6 回: 使用量。usage が無ければ、項目そのものを入れない
  const usage = result.usage ? { usageMetadata: toUsageMetadata(result.usage) } : {};
  if (result.is_error) {
    return {
      // API の HTTP の番号があれば、それを使う（本物の runAndHandleError も、エラーの code を String にする）
      errorCode: result.api_error_status !== undefined ? String(result.api_error_status) : (result.subtype ?? 'UNKNOWN_ERROR'),
      errorMessage: result.result ?? '',
      ...usage,
    };
  }
  const output = result.structured_output;
  if (output?.text === undefined) {
    return {
      errorCode: 'NO_STRUCTURED_OUTPUT',
      errorMessage: 'claude の出力に structured_output.text が無い',
      ...usage,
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
  return { content: { role: 'model', parts }, ...usage };
}

/** エラーの文に入れる出力を、200 文字で切る */
function clip(text: string): string {
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

/**
 * 標準出力（JSON の文字列）を読む（第 6 回）。
 * JSON として読めない・オブジェクトでなければ、ClaudeCliError を投げる。
 */
export function parseClaudeResult(stdout: string): ClaudeResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch (error) {
    throw new ClaudeCliError(`claude の出力を JSON として読めない: ${clip(stdout)}`, { stdout, cause: error });
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ClaudeCliError(`claude の出力が JSON のオブジェクトではない: ${clip(stdout)}`, { stdout });
  }
  return parsed as ClaudeResult;
}

/** 第 17 回: stream-json の 1 行を読む。JSON のオブジェクトとして読めなければ ClaudeCliError */
export function parseClaudeStreamLine(line: string): ClaudeStreamMessage {
  return parseClaudeResult(line) as ClaudeStreamMessage;
}

/**
 * 第 17 回: stream-json の 1 行を、細切れの返事 1 つに直す。
 * 文章の細切れ（text_delta）は文章の Part 1 つ、最後の result は使用量だけ、ほかの行は空の返事（束ねる係が捨てる）。
 */
export function toStreamResponse(message: ClaudeStreamMessage): LlmResponse {
  const delta = message.event?.delta;
  if (message.type === 'stream_event' && message.event?.type === 'content_block_delta' && delta?.type === 'text_delta') {
    return { content: { role: 'model', parts: [{ text: delta.text ?? '' }] } };
  }
  if (message.type === 'result' && message.usage) {
    return { usageMetadata: toUsageMetadata(message.usage) };
  }
  return {};
}

/** 終了コードが 0 でなかったときの標準出力が、claude の書いた失敗の JSON（is_error: true）なら、それを返す */
function failureResult(error: unknown): ClaudeResult | undefined {
  if (!(error instanceof ClaudeCliError) || error.exitCode === undefined || !error.stdout) {
    return undefined;
  }
  try {
    const result = parseClaudeResult(error.stdout);
    return result.is_error === true ? result : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 本当に子プロセスを起動する関数。ClaudeCliLlm の runCommand の既定値。
 * 第 5 回から export する（実行例が、包んで標準出力を覗くため）。
 * 第 6 回: spawn で起動し、終了コード・起動の失敗・signal（時間切れと中止）を扱う。
 */
export const execCommand: RunCommand = (command, args, options = {}) => {
  const { signal } = options;
  return new Promise<string>((resolve, reject) => {
    // はじめから止まっていれば、起動しない
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    // 標準入力は閉じる（'ignore'）。「入力はもう来ない」と子プロセスに伝える
    const child = spawn(command, [...args], { stdio: ['ignore', 'pipe', 'pipe'], signal });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    // 起動できない（ENOENT など）か、signal で止められた
    child.on('error', (error) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      reject(new ClaudeCliError(`${command} を起動できない: ${error.message}`, { cause: error }));
    });
    // 子プロセスが終わった（code は終了コード）
    child.on('close', (code) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      if (code !== 0) {
        reject(
          new ClaudeCliError(`${command} が終了コード ${code} で終わった: ${clip(stderr.trim())}`, {
            exitCode: code ?? undefined,
            stdout,
            stderr,
          }),
        );
        return;
      }
      resolve(stdout);
    });
  });
};

/**
 * 第 17 回: 本当に子プロセスを起動し、標準出力を 1 行ずつ返す。ClaudeCliLlm の streamCommand の既定値。
 * 起動できない・終了コードが 0 でないときは、読めた行を返し終えてから ClaudeCliError。signal が止まったら子プロセスを止め、signal.reason を投げる。
 * 呼ぶ側が途中で受け取るのをやめたら（for await の break など）、子プロセスを止める。
 */
export async function* streamCommand(
  command: string,
  args: readonly string[],
  options: RunCommandOptions = {},
): AsyncGenerator<string, void, undefined> {
  const { signal } = options;
  // はじめから止まっていれば、起動しない
  signal?.throwIfAborted();
  const child = spawn(command, [...args], { stdio: ['ignore', 'pipe', 'pipe'], signal });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
  // 子プロセスが終わったら、終了コードで解決する。起動できない・signal で止められたときは失敗にする
  const closed = new Promise<number | null>((resolve, reject) => {
    child.on('error', (error) => {
      reject(signal?.aborted ? signal.reason : new ClaudeCliError(`${command} を起動できない: ${error.message}`, { cause: error }));
    });
    child.on('close', (code) => resolve(code));
  });
  closed.catch(() => {});
  try {
    // 標準出力を、改行ごとに 1 行ずつ読む。行が届いたら、子プロセスが終わるのを待たずに返す
    for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
      if (line.trim() !== '') {
        yield line;
      }
    }
    const code = await closed;
    if (signal?.aborted) {
      throw signal.reason;
    }
    if (code !== 0) {
      throw new ClaudeCliError(`${command} が終了コード ${code} で終わった: ${clip(stderr.trim())}`, {
        exitCode: code ?? undefined,
        stderr,
      });
    }
  } finally {
    // 途中でやめた・失敗したときは、子プロセスを止める
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
    }
  }
}

/** ClaudeCliLlm を作るときに渡すもの。本物の GeminiParams と違い、apiKey が無い */
export interface ClaudeCliLlmParams {
  /** モデルの名前。claude の --model に渡す（既定は haiku） */
  model?: string;
  /** 起動するコマンドの名前（既定は claude） */
  command?: string;
  /** 子プロセスを起動する関数。テストでは偽物を渡す */
  runCommand?: RunCommand;
  /** 時間切れまでのミリ秒（第 6 回。既定は 120000 ＝ 2 分） */
  timeoutMs?: number;
  /** 第 17 回: 細切れで返してもらうときに、子プロセスを起動して 1 行ずつ読む関数。テストでは偽物を渡す */
  streamCommand?: StreamCommand;
}

export class ClaudeCliLlm extends BaseLlm {
  /** 起動するコマンドの名前 */
  readonly command: string;

  /** 子プロセスを起動する関数。テストでは偽物に差し替える */
  private readonly runCommand: RunCommand;

  /** 時間切れまでのミリ秒 */
  readonly timeoutMs: number;

  /** 第 17 回: 1 行ずつ読む関数 */
  private readonly streamCommand: StreamCommand;

  // API キーを受け取る引数は無い（本物の Gemini の constructor には apiKey がある）
  constructor(params: ClaudeCliLlmParams = {}) {
    const { model = 'haiku', command = 'claude', runCommand = execCommand, timeoutMs = 120_000 } = params;
    super({ model });
    this.command = command;
    this.runCommand = runCommand;
    this.timeoutMs = timeoutMs;
    this.streamCommand = params.streamCommand ?? streamCommand;
  }

  override async *generateContentAsync(
    llmRequest: LlmRequest,
    // 第 17 回: true なら、細切れで返す（関数の宣言が無い依頼だけ）
    stream = false,
    // 第 6 回: 呼ぶ側が止めるための signal（本物と同じ 3 つ目の引数）
    abortSignal?: AbortSignal,
  ): AsyncGenerator<LlmResponse, void> {
    const systemInstruction = llmRequest.config?.systemInstruction ?? DEFAULT_SYSTEM_PROMPT;
    // 第 5 回: 依頼に入っている関数の宣言を集める（依頼そのものは書き換えない）
    const declarations = collectFunctionDeclarations(llmRequest.config?.tools);
    const hasFunctions = declarations.length > 0;
    // 第 7 回: 関数呼び出しと関数の結果を、文章の Part に直してから入力にする（依頼そのものは書き換えない）
    const prompt = contentsToPrompt(convertFunctionPartsToText(llmRequest.contents));
    // 第 6 回: 時間切れの signal と、呼ぶ側の abortSignal を 1 つにまとめる（どちらかが止まれば止まる）
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const signal = abortSignal ? AbortSignal.any([timeout, abortSignal]) : timeout;

    // 第 17 回: 細切れで返す枝（本物の google_llm.ts 306〜329 行の if (stream) にあたる）
    if (stream && !hasFunctions) {
      const streamArgs = buildClaudeStreamArgs({ prompt, model: llmRequest.model ?? this.model, systemPrompt: systemInstruction });
      const aggregator = new StreamingResponseAggregator();
      for await (const line of this.streamCommand(this.command, streamArgs, { signal })) {
        const message = parseClaudeStreamLine(line);
        // 最後の行が失敗なら、エラーの返事を 1 つ返して終わる
        if (message.type === 'result' && message.is_error) {
          yield toLlmResponse(message);
          return;
        }
        // 文章の細切れは partial: true になって、すぐ返る。ほかの行は返らない
        yield* aggregator.processResponse(toStreamResponse(message));
      }
      // 流れが終わったら、束ねた返事（全部の文章と使用量。partial: false）を返す
      const finalResponse = aggregator.close();
      if (finalResponse) {
        yield finalResponse;
      }
      return;
    }

    const args = buildClaudeArgs({
      prompt,
      model: llmRequest.model ?? this.model,
      // 宣言を、指示文に足す（本物の appendInstructions と同じく、空行で区切る）
      systemPrompt: hasFunctions
        ? `${systemInstruction}\n\n${buildFunctionSystemInstruction(declarations)}`
        : systemInstruction,
      // 宣言を、返事のスキーマにする（宣言が無ければ、第 3 回と同じ文章だけのスキーマ）
      jsonSchema: hasFunctions ? buildFunctionCallSchema(declarations) : undefined,
    });
    let result: ClaudeResult;
    try {
      // 子プロセスを起動し、終わるまで待って、標準出力（JSON の文字列）を受け取る
      const stdout = await this.runCommand(this.command, args, { signal });
      result = parseClaudeResult(stdout);
    } catch (error) {
      // 終了コードが 0 でなくても、claude が失敗の JSON を書いていれば、それを読む
      const failure = failureResult(error);
      if (!failure) throw error;
      result = failure;
    }
    const llmResponse = toLlmResponse(result);
    yield llmResponse;
  }
}
