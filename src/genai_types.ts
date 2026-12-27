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

/** 第 37 回: ファイルの中身そのもの（base64 の文字） */
export interface Blob {
  data?: string;
  mimeType?: string;
}

/** 第 37 回: ファイルの置き場所 */
export interface FileData {
  fileUri?: string;
  mimeType?: string;
}

/** 第 37 回: モデルが書いた、動かしてほしいプログラム */
export interface ExecutableCode {
  code?: string;
  language?: string;
}

/** 第 37 回: そのプログラムを動かした結果 */
export interface CodeExecutionResult {
  outcome?: string;
  output?: string;
}

/** 発言の中身のかけら。文章（text）・関数呼び出し・関数の結果など、どれか 1 つが入る（ファイルとプログラムは第 37 回から） */
export interface Part {
  text?: string;
  functionCall?: FunctionCall;
  functionResponse?: FunctionResponse;
  inlineData?: Blob;
  fileData?: FileData;
  executableCode?: ExecutableCode;
  codeExecutionResult?: CodeExecutionResult;
  /** 第 16 回: モデルの考えの途中（答えではない）なら true。AgentTool は、子の答えをまとめるときに外す */
  thought?: boolean;
}

/** 発言 1 つ。role は誰の発言か（'user' か 'model'）、parts はその中身 */
export interface Content {
  role?: string;
  parts?: Part[];
}

/** モデルへの追加の設定。本物には温度など多くの項目があるが、今は指示文と、道具の宣言（第 4 回）だけ */
export interface GenerateContentConfig {
  systemInstruction?: string;
  /** モデルに知らせる道具。関数の宣言は、この中の functionDeclarations に並ぶ */
  tools?: Tool[];
}

// 第 4 回: 道具（ツール）をモデルに知らせるための型。これも、本物は @google/genai のものを使う
// （adk-js/core/src/tools/base_tool.ts の先頭の import {FunctionDeclaration} from '@google/genai'）。

/**
 * 値の形を書いたもの（JSON Schema に近い）。関数の宣言の、引数の形に使う。
 * type は、本物（Gemini）の書き方に合わせて大文字（'OBJECT'・'STRING'・'NUMBER'・'INTEGER'・'BOOLEAN'・'ARRAY'）。
 * 本物の Schema には、ほかにも多くの項目がある。
 */
export interface Schema {
  type?: string;
  description?: string;
  /** type が 'OBJECT' のとき: 項目の名前 → その形 */
  properties?: Record<string, Schema>;
  /** type が 'OBJECT' のとき: 省けない項目の名前 */
  required?: string[];
  /** type が 'ARRAY' のとき: 要素の形 */
  items?: Schema;
  /** 取れる値が決まっているとき: その値の列 */
  enum?: string[];
}

/**
 * 関数の宣言。モデルに「こういう名前の道具があり、こういう引数で呼べる」と知らせるもの。
 * モデルは、これを読んで、関数呼び出し（FunctionCall）の name と args を作る。
 */
export interface FunctionDeclaration {
  name?: string;
  description?: string;
  parameters?: Schema;
}

/** モデルに渡す道具のまとまり。関数の宣言は functionDeclarations の列に入る */
export interface Tool {
  functionDeclarations?: FunctionDeclaration[];
}

// 第 6 回: 使用量の型。これも、本物は @google/genai のものを使う
// （adk-js/core/src/models/llm_response.ts の usageMetadata?: GenerateContentResponseUsageMetadata）。

/** 1 回の呼び出しで使ったトークンの数。本物には、ほかにも多くの項目がある */
export interface GenerateContentResponseUsageMetadata {
  /** 読み込んだ（入力の）トークン */
  promptTokenCount?: number;
  /** そのうち、キャッシュから読んだトークン */
  cachedContentTokenCount?: number;
  /** 書いた（返事の）トークン */
  candidatesTokenCount?: number;
  /** 合わせたトークン */
  totalTokenCount?: number;
}
