// 第 2 回: モデルの口。
// 本物では adk-js/core/src/models/base_llm.ts の abstract class BaseLlm（36〜118 行）。
import type { LlmRequest } from './llm_request.ts';
import type { LlmResponse } from './llm_response.ts';

/**
 * どのモデルも、このクラスを継いで generateContentAsync を書く。
 * 呼ぶ側（エージェント）は BaseLlm しか知らないので、Gemini でも、偽物でも、claude コマンドでも差し替えられる。
 *
 * 本物にあって、まだ作っていないもの:
 * connect（ライブ接続）・supportedModels（名前からモデルを探す登録簿用）・maybeAppendUserContent・isBaseLlm。
 */
export abstract class BaseLlm {
  /** モデルの名前 */
  readonly model: string;

  constructor({ model }: { model: string }) {
    this.model = model;
  }

  /**
   * LlmRequest を受け取り、LlmResponse を順に返す。
   * 戻り値が AsyncGenerator なので、呼ぶ側は for await で 1 つずつ受け取る。
   * stream が false（ふつうの呼び出し）なら、返すのは 1 つだけ。
   */
  abstract generateContentAsync(
    llmRequest: LlmRequest,
    stream?: boolean,
    abortSignal?: AbortSignal,
  ): AsyncGenerator<LlmResponse, void>;
}
