// 第 5 回: 関数の宣言を、claude コマンドに渡せる形（指示文と、返事のスキーマ）に直す。
//
// 本物の Gemini は、宣言を config.tools に入れたまま API に渡す（adk-js/core/src/models/google_llm.ts 300〜304 行）。
// Gemini には関数呼び出しの口があるので、直さなくてよい。claude コマンドは --tools "" で道具の口を閉じているので、
// 宣言を「指示文」と「返事のスキーマ」に直して伝える。
// 本物にも、口の無いモデルのための同じ考えの直し方がある: Gemma 3 用の adk-js/core/src/models/gemma_llm.ts
// （宣言を集める moveFunctionCallsIntoSystemInstruction の 726〜736 行・指示文を作る buildGemmaFunctionSystemInstruction の 672〜689 行）。
import type { Content, FunctionDeclaration, Part, Schema, Tool } from '../genai_types.ts';

/**
 * config.tools から、関数の宣言を全部、順に集める。
 * 本物では gemma_llm.ts の moveFunctionCallsIntoSystemInstruction の中の for 文（726〜736 行）。
 */
export function collectFunctionDeclarations(tools: readonly Tool[] | undefined): FunctionDeclaration[] {
  const declarations: FunctionDeclaration[] = [];
  for (const tool of tools ?? []) {
    declarations.push(...(tool.functionDeclarations ?? []));
  }
  return declarations;
}

/**
 * 宣言を、指示文に足す文章にする。宣言が無ければ空の文字列。
 * 本物の buildGemmaFunctionSystemInstruction（gemma_llm.ts 672〜689 行）と同じ形で、宣言を JSON にして並べ、呼び方の決まりを書く。
 * 違いは返事の形。Gemma は文章の中に {"name": …, "parameters": …} を書かせるが、
 * claude は --json-schema で、返事を functionCalls の列にさせる（形は buildFunctionCallSchema が決める）。
 */
export function buildFunctionSystemInstruction(declarations: readonly FunctionDeclaration[]): string {
  if (declarations.length === 0) {
    return '';
  }
  const serialized = declarations.map((declaration) => JSON.stringify(declaration)).join(',\n');
  return (
    `次の関数を使えます:\n[${serialized}\n]\n` +
    '関数を呼ぶときは、functionCalls に name と args を入れ、text は空の文字列にしてください。\n' +
    '関数を呼ばないときは、functionCalls を空の配列にし、text に答えを書いてください。\n'
  );
}

/**
 * 宣言の引数の形（Schema。type が大文字）を、JSON Schema（type が小文字）に直す。もとのスキーマは書き換えない。
 * 第 4 回の zodObjectToSchema が大文字にしたものを、claude の --json-schema のために、小文字に戻す。
 */
export function toJsonSchema(schema: Schema): Record<string, unknown> {
  const out: Record<string, unknown> = { ...schema };
  if (schema.type !== undefined) {
    out['type'] = schema.type.toLowerCase();
  }
  if (schema.properties !== undefined) {
    out['properties'] = Object.fromEntries(
      Object.entries(schema.properties).map(([key, value]) => [key, toJsonSchema(value)]),
    );
  }
  if (schema.items !== undefined) {
    out['items'] = toJsonSchema(schema.items);
  }
  return out;
}

/**
 * claude の --json-schema に渡す、返事のスキーマを作る。返事は 2 つの項目を持つ:
 *   text … 文章の答え（関数を呼ぶときは空の文字列）
 *   functionCalls … 関数呼び出しの列。1 つは { name, args }。宣言ごとに、name の値と args の形が決まる（anyOf）
 * 本物の Gemma には、これにあたるものは無い（文章の中から JSON を探す。gemma_llm.ts の extractFunctionCallsFromResponse）。
 */
export function buildFunctionCallSchema(declarations: readonly FunctionDeclaration[]): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      text: { type: 'string' },
      functionCalls: {
        type: 'array',
        items: {
          anyOf: declarations.map((declaration) => ({
            type: 'object',
            properties: {
              name: { type: 'string', enum: [declaration.name] },
              args: toJsonSchema(declaration.parameters ?? { type: 'OBJECT', properties: {} }),
            },
            required: ['name', 'args'],
          })),
        },
      },
    },
    required: ['text', 'functionCalls'],
  };
}

/**
 * 第 7 回: 発言の列の中の、関数呼び出しと関数の結果の Part を、文章の Part に直した写しを返す（もとの列は書き換えない）。
 * エージェントのループでは、2 回目からの依頼に、前の一歩の関数呼び出しと関数の結果が入る。
 * claude は道具の口を閉じているので、それを文章で読ませる。
 * 本物の Gemma にも同じ直し方がある: gemma_llm.ts の convertContentPartsForGemma（634〜663 行）。
 */
export function convertFunctionPartsToText(contents: readonly Content[]): Content[] {
  return contents.map((content) => ({
    ...content,
    parts: (content.parts ?? []).map((part): Part => {
      if (part.functionCall) {
        return { text: `[関数呼び出し] ${part.functionCall.name ?? ''} ${JSON.stringify(part.functionCall.args ?? {})}` };
      }
      if (part.functionResponse) {
        return { text: `[関数の結果] ${part.functionResponse.name ?? ''} ${JSON.stringify(part.functionResponse.response ?? {})}` };
      }
      return { ...part };
    }),
  }));
}
