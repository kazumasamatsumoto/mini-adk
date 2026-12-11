// 第 2 回: モデルから返るもの。
// 本物では adk-js/core/src/models/llm_response.ts の interface LlmResponse（28〜137 行）。
import type { Content } from '../genai_types.ts';

/**
 * モデルの返事 1 つ。うまくいけば content が、失敗なら errorCode と errorMessage が入る。
 *
 * 本物にあって、まだ作っていない項目:
 * partial・turnComplete（ストリーミング用）・usageMetadata（使用量）・finishReason など。要る回で足す。
 */
export interface LlmResponse {
  /** 返事の中身（role は 'model'） */
  content?: Content;

  /** エラーのときの番号や名前。モデルによって違う */
  errorCode?: string;

  /** エラーのときの説明 */
  errorMessage?: string;
}
