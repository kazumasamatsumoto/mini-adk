// 第 2 回: モデルから返るもの。
// 本物では adk-js/core/src/models/llm_response.ts の interface LlmResponse（28〜137 行）。
import type { Content, GenerateContentResponseUsageMetadata } from '../genai_types.ts';

/**
 * モデルの返事 1 つ。うまくいけば content が、失敗なら errorCode と errorMessage が入る。
 *
 * 本物にあって、まだ作っていない項目:
 * turnComplete（声の会話用）・finishReason など（usageMetadata は第 6 回、partial は第 17 回で足した）。
 */
export interface LlmResponse {
  /** 返事の中身（role は 'model'） */
  content?: Content;

  /** エラーのときの番号や名前。モデルによって違う */
  errorCode?: string;

  /** エラーのときの説明 */
  errorMessage?: string;

  /** 使用量（第 6 回）。本物では 82 行の usageMetadata */
  usageMetadata?: GenerateContentResponseUsageMetadata;

  /**
   * 第 17 回: ストリーミングの途中の細切れなら true。本物では 48 行の partial。
   * partial の出来事は、画面に早く出すためだけのもの。セッションには足さず、最後の答えにも数えない。
   */
  partial?: boolean;

  /** 第 38 回: 自由な控え。本物では 77 行の customMetadata。RemoteA2AAgent が、遠くの会話と仕事の番号を書いておく */
  customMetadata?: Record<string, unknown>;
}
