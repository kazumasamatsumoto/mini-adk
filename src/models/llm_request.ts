// 第 2 回: モデルに渡すもの。
// 本物では adk-js/core/src/models/llm_request.ts の interface LlmRequest（29〜78 行）。
import type { Content, GenerateContentConfig } from '../genai_types.ts';

/**
 * モデルへの 1 回の依頼。エージェントがこれを組み立てて、BaseLlm.generateContentAsync に渡す。
 *
 * 本物にあって、まだ作っていない項目:
 * toolsDict（道具の一覧。第 4 回で作る）・liveConnectConfig（音声などのライブ用）・キャッシュの設定など。
 */
export interface LlmRequest {
  /** モデルの名前。省いたら、呼ばれた BaseLlm の model を使う */
  model?: string;

  /** モデルに見せる発言の列（ユーザーの質問や、これまでのやり取り） */
  contents: Content[];

  /** 追加の設定（指示文など） */
  config?: GenerateContentConfig;
}
