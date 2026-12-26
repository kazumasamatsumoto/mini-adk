// 第 4 回: ふつうの関数を道具にする FunctionTool。
// 本物では adk-js/core/src/tools/function_tool.ts の class FunctionTool（225 行〜）と toSchema（137〜149 行）、
// Zod のスキーマを直す所は adk-js/core/src/utils/simple_zod_to_json.ts の zodObjectToSchema（129 行〜）。
//
// TypeScript の型は、動かすときには消えている。だから、関数の引数の形を、あとからモデルに教えることはできない。
// そこで、引数の形を Zod のスキーマ（動くときにも残る値）で書いてもらい、そこから「関数の宣言」を作る。
import { z } from 'zod';
import type { Context } from '../agents/context.ts';
import type { FunctionDeclaration, Schema } from '../genai_types.ts';
import { BaseTool } from './base_tool.ts';
import type { RunAsyncToolRequest } from './base_tool.ts';

/**
 * 引数の形。Zod のオブジェクトのスキーマか、無し。
 * 本物は、Zod の v3 と v4 の両方と、@google/genai の Schema を直接書いたものも受け取る。mini-adk は Zod の v4 だけ。
 */
export type ToolInputParameters = z.ZodObject | undefined;

/** execute が受け取る引数の型。スキーマから決まる（スキーマが無ければ、モデルが作ったままの引数） */
export type ToolExecuteArgument<TParameters extends ToolInputParameters> = TParameters extends z.ZodObject
  ? z.infer<TParameters>
  : Record<string, unknown>;

/** 道具の中身になる関数。2 つ目の引数は toolContext（第 8 回から。本物と同じ形） */
export type ToolExecuteFunction<TParameters extends ToolInputParameters> = (
  input: ToolExecuteArgument<TParameters>,
  toolContext?: Context,
) => Promise<unknown> | unknown;

/**
 * FunctionTool を作るときに渡すもの。name・description・parameters の 3 つが、モデルに見せる宣言になる。
 * 本物には response（戻り値のスキーマ）・customMetadata・requireConfirmation もある。
 */
export type ToolOptions<TParameters extends ToolInputParameters> = {
  name?: string;
  description: string;
  parameters?: TParameters;
  execute: ToolExecuteFunction<TParameters>;
  /** 第 26 回: 答えがすぐには出ない道具か。LongRunningFunctionTool は、いつも true にする */
  isLongRunning?: boolean;
};

/**
 * 引数の形を、宣言に入れるスキーマ（Schema）に直す。本物の toSchema と同じ分かれ方。
 * スキーマが無ければ、引数の無いオブジェクト。あれば zodObjectToSchema に渡す。
 */
function toSchema(parameters: ToolInputParameters): Schema {
  if (parameters === undefined) {
    return { type: 'OBJECT', properties: {} };
  }

  return zodObjectToSchema(parameters);
}

/**
 * Zod のオブジェクトのスキーマを、Schema に直す。
 * 本物の zodObjectToSchema の、Zod v4 の枝（136〜171 行）と同じやり方:
 * Zod に付いている toJSONSchema で JSON Schema にし、その途中で
 * additionalProperties を消し、type を大文字にする（'string' → 'STRING'。Gemini の Schema の書き方）。
 * 本物は、ここで readOnly を消し、数や長さの制約も直す。mini-adk はしない。
 */
export function zodObjectToSchema(schema: z.ZodObject): Schema {
  return z.toJSONSchema(schema, {
    target: 'openapi-3.0',
    io: 'input',
    override: (ctx) => {
      const { jsonSchema } = ctx;

      if (jsonSchema.additionalProperties !== undefined) {
        delete jsonSchema.additionalProperties;
      }

      if (typeof jsonSchema.type === 'string') {
        (jsonSchema as { type: string }).type = jsonSchema.type.toUpperCase();
      }
    },
  }) as Schema;
}

/** ふつうの関数（execute）を包んで、モデルが呼べる道具にする */
export class FunctionTool<TParameters extends ToolInputParameters = undefined> extends BaseTool {
  /** 道具の中身 */
  private readonly execute: ToolExecuteFunction<TParameters>;
  /** 引数の形（Zod のスキーマ） */
  private readonly parameters?: TParameters;

  constructor(options: ToolOptions<TParameters>) {
    // name を省いたら、execute の関数の名前を使う
    const name = options.name ?? (options.execute as { name?: string }).name;
    if (!name) {
      throw new Error('Tool name cannot be empty. Either name the `execute` function or provide a `name`.');
    }
    super({
      name,
      description: options.description,
      isLongRunning: options.isLongRunning,
    });
    this.execute = options.execute;
    this.parameters = options.parameters;
  }

  /**
   * 名前・説明・引数のスキーマから、関数の宣言を作って返す。
   * BaseTool.processLlmRequest が、これを呼ぶ。
   */
  override _getDeclaration(): FunctionDeclaration {
    return {
      name: this.name,
      description: this.description,
      parameters: toSchema(this.parameters),
    };
  }

  /**
   * モデルが作った引数を Zod で確かめてから、execute を呼ぶ。
   * スキーマに合わないときも、execute が失敗したときも、道具の名前を付けたエラーにして投げ直す。
   * 本物は、この間に「人の確認が要るか」（requireConfirmation）も見る。呼ぶ側（エージェントのループ）は第 7 回で作る。
   */
  override async runAsync(req: RunAsyncToolRequest): Promise<unknown> {
    try {
      const validatedArgs = this.validateArgs(req.args);

      return await this.execute(validatedArgs, req.toolContext);
    } catch (error) {
      // 本物は utils/error_utils.ts の formatError で文にする。mini-adk は Error の message だけ
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Error in tool '${this.name}': ${message}`, {
        cause: error,
      });
    }
  }

  /** スキーマがあれば、引数を parse で確かめる。無ければ、そのまま通す */
  private validateArgs(args: Record<string, unknown>): ToolExecuteArgument<TParameters> {
    if (this.parameters !== undefined) {
      return this.parameters.parse(args) as ToolExecuteArgument<TParameters>;
    }
    return args as ToolExecuteArgument<TParameters>;
  }
}
