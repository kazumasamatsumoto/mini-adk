// 第 7 回: エージェントのループが流す「出来事」と、ループを止めるかを決める isFinalResponse。
// 本物では adk-js/core/src/events/event.ts の interface Event・isFinalResponse（191〜207 行）・
// getFunctionCalls（212〜223 行）・populateClientFunctionCallId（237〜243 行）・getFunctionResponses（248〜259 行）。
import { randomUUID } from 'node:crypto';
import type { FunctionCall, FunctionResponse } from '../genai_types.ts';
import type { LlmResponse } from '../models/llm_response.ts';

/**
 * 出来事 1 つ。モデルの返事（LlmResponse）に、誰の出来事か（author）を足したもの。
 * 本物の Event も LlmResponse を継いでいる（interface Event extends LlmResponse）。
 *
 * 本物にあって、まだ作っていない項目（第 8 回で作る）:
 * id・invocationId・timestamp・actions（EventActions）・branch・longRunningToolIds など。作る関数 createEvent も第 8 回。
 */
export interface Event extends LlmResponse {
  /** 誰の出来事か。モデルの返事も、道具の結果も、エージェントの名前（本物の toolEventAuthor と同じ） */
  author: string;
}

/** 出来事の中の関数呼び出しを、parts の順に全部取り出す */
export function getFunctionCalls(event: Event): FunctionCall[] {
  const funcCalls: FunctionCall[] = [];
  if (event.content && event.content.parts) {
    for (const part of event.content.parts) {
      if (part.functionCall) {
        funcCalls.push(part.functionCall);
      }
    }
  }
  return funcCalls;
}

/** 出来事の中の関数の結果を、parts の順に全部取り出す */
export function getFunctionResponses(event: Event): FunctionResponse[] {
  const funcResponses: FunctionResponse[] = [];
  if (event.content && event.content.parts) {
    for (const part of event.content.parts) {
      if (part.functionResponse) {
        funcResponses.push(part.functionResponse);
      }
    }
  }
  return funcResponses;
}

/**
 * これが最後の答えか。関数呼び出しも関数の結果も無ければ、最後の答え（ループを止める）。
 * 本物は、ほかに partial（ストリーミングの途中）・skipSummarization・長く動く道具・認証の頼み・
 * コードの実行結果も見る（191〜207 行）。mini-adk には、まだそれらが無い。
 */
export function isFinalResponse(event: Event): boolean {
  return getFunctionCalls(event).length === 0 && getFunctionResponses(event).length === 0;
}

/** 本物と同じ、手元で付ける id の頭 */
export const AF_FUNCTION_CALL_ID_PREFIX = 'adk-';

/** 手元で付ける関数呼び出しの id。本物は newId()、mini-adk は randomUUID() */
export function generateClientFunctionCallId(): string {
  return `${AF_FUNCTION_CALL_ID_PREFIX}${randomUUID()}`;
}

/**
 * id の無い関数呼び出しに、adk- で始まる id を付ける（出来事の中身を書き換える）。
 * 関数の結果に同じ id を入れて、どの呼び出しの結果かを対にするため。
 */
export function populateClientFunctionCallId(modelResponseEvent: Event): void {
  for (const functionCall of getFunctionCalls(modelResponseEvent)) {
    if (!functionCall.id) {
      functionCall.id = generateClientFunctionCallId();
    }
  }
}
