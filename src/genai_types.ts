// 第 2 回: モデルとやり取りする「発言」の型。
//
// 本物の ADK は、これらの型を自分では持たず、Google の SDK（@google/genai）のものをそのまま使う
// （adk-js/core/src/models/llm_request.ts の先頭の import type { Content, GenerateContentConfig, … } from '@google/genai'）。
// mini-adk は @google/genai を入れないので、同じ名前・同じ項目の名前で、使う分だけをここに置く。

/** 関数呼び出し。モデルが「この道具を、この引数で動かしてほしい」と頼むときの中身 */
export interface FunctionCall {
  id?: string;
  name?: string;
  args?: Record<string, unknown>;
}

/** 関数の結果。道具を動かした結果を、モデルに返すときの中身 */
export interface FunctionResponse {
  id?: string;
  name?: string;
  response?: Record<string, unknown>;
}

/** 発言の中身のかけら。文章（text）・関数呼び出し・関数の結果のどれか 1 つが入る */
export interface Part {
  text?: string;
  functionCall?: FunctionCall;
  functionResponse?: FunctionResponse;
}

/** 発言 1 つ。role は誰の発言か（'user' か 'model'）、parts はその中身 */
export interface Content {
  role?: string;
  parts?: Part[];
}

/** モデルへの追加の設定。本物には温度や道具の宣言など多くの項目があるが、今は指示文だけ */
export interface GenerateContentConfig {
  systemInstruction?: string;
}
