// 第 17 回: ストリーミングの細切れを束ねる係。
// 本物では adk-js/core/src/utils/streaming_utils.ts の class GeminiStreamingResponseAggregator（374〜522 行）。
// 本物の Gemini.generateContentAsync の stream の枝（core/src/models/google_llm.ts 306〜329 行）が、
// API から細切れが届くたびに processResponse を呼んで yield し、最後に close() が返す束ねた返事を yield する。
//
// 本物には 2 つのやり方があり、既定は NonProgressiveStrategy（252〜335 行。PROGRESSIVE_SSE_STREAMING は既定で off。
// core/src/features/feature_registry.ts 49〜52 行）。mini-adk は、この既定のほうだけを作った:
//   - 文章の細切れは、ためながら partial: true にして、すぐ返す
//   - 文章でない Part（関数呼び出しなど）が来たら、ためた文章を partial: false で先に返し、続けてその Part を partial: false で返す
//   - close() が、ためた文章を 1 つにつないだ返事（partial: false）を返す
// 名前は Gemini に限らないので StreamingResponseAggregator にした。processResponse は、本物の GenerateContentResponse の代わりに
// LlmResponse を受け取る（本物は、はじめに createLlmResponse で LlmResponse に直している。420 行）。
//
// 作らなかったもの: ProgressiveStrategy（関数呼び出しの引数まで細切れで届けるやり方）・検索の根拠や引用・logprobs・finishReason・
// thoughtSignature・音声（inlineData）を先頭に持つ細切れの扱い。
import { generateClientFunctionCallId } from '../events/event.ts';
import type { GenerateContentResponseUsageMetadata, Part } from '../genai_types.ts';
import type { LlmResponse } from '../models/llm_response.ts';

/** 中身の無い Part か（空の文章で、関数呼び出しも関数の結果も無い）。本物の isEmptyContentPart（527〜537 行）のうち、mini-adk にある項目だけ */
export function isEmptyContentPart(part: Part): boolean {
  return !part.functionCall && !part.functionResponse && (!part.text || part.text === '');
}

export class StreamingResponseAggregator {
  /** ためている文章 */
  private text = '';
  /** ためている考えの文章（Part.thought） */
  private thoughtText = '';
  /** 最後に覚えた使用量 */
  private usageMetadata?: GenerateContentResponseUsageMetadata;

  /** 細切れ 1 つを受け取り、すぐ返すものを yield する */
  async *processResponse(llmResponse: LlmResponse): AsyncGenerator<LlmResponse, void, void> {
    const parts = llmResponse.content?.parts ?? [];

    // 中身の無い細切れは返さない。使用量だけ覚える（本物の 427〜448 行）
    if (parts.every(isEmptyContentPart)) {
      if (llmResponse.usageMetadata) {
        this.usageMetadata = llmResponse.usageMetadata;
      }
      return;
    }
    this.usageMetadata = llmResponse.usageMetadata;

    // ここから下は、本物の NonProgressiveStrategy.processResponse（256〜320 行）
    const nonTextParts: Part[] = [];
    let sawTextPart = false;
    for (const part of parts) {
      if (typeof part.text === 'string') {
        sawTextPart = true;
        if (part.thought) {
          this.thoughtText += part.text;
        } else {
          this.text += part.text;
        }
        continue;
      }
      if (part.functionCall && !part.functionCall.id) {
        part.functionCall.id = generateClientFunctionCallId();
      }
      nonTextParts.push(part);
    }

    if (nonTextParts.length > 0) {
      // 文章でない Part が来た。ためた文章を、先に 1 つの返事にして出す
      if (this.thoughtText || this.text) {
        yield {
          content: { role: 'model', parts: this.takeTextParts() },
          usageMetadata: llmResponse.usageMetadata,
          partial: false,
        };
      }
      yield {
        ...llmResponse,
        content: { role: llmResponse.content?.role, parts: nonTextParts },
        partial: false,
      };
      return;
    }

    // 文章の細切れは、partial にして、そのまま返す
    if (sawTextPart) {
      llmResponse.partial = true;
    }
    yield llmResponse;
  }

  /** 流れが終わったら呼ぶ。ためた文章を束ねた返事（partial: false）。何も無ければ undefined（本物の 474〜521 行） */
  close(): LlmResponse | undefined {
    const finalParts = this.text || this.thoughtText ? this.takeTextParts() : undefined;
    if (!finalParts && this.usageMetadata === undefined) {
      return undefined;
    }
    return {
      // 束ねる文章が無ければ content は付けない（空の parts の発言は、次の依頼を壊すため。本物の 498〜507 行の注）
      content: finalParts ? { role: 'model', parts: finalParts } : undefined,
      usageMetadata: this.usageMetadata,
      partial: false,
    };
  }

  /** ためた考えと文章を Part にして、ためた分を空にする */
  private takeTextParts(): Part[] {
    const parts: Part[] = [];
    if (this.thoughtText) {
      parts.push({ text: this.thoughtText, thought: true });
    }
    if (this.text) {
      parts.push({ text: this.text });
    }
    this.thoughtText = '';
    this.text = '';
    return parts;
  }
}
