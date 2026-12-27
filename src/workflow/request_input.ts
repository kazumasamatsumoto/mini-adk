// 第 33 回: 人への頼み RequestInput。ノードがこれを出すと、ワークフローはそこで止まる。
// 本物では adk-js/core/src/workflow/request_input.ts の class RequestInput（64〜79 行）・isRequestInput（87〜94 行）。
//
// ただの入れ物。止める力は無い。出来事に直すのは BaseNode の run、止めるのは、動かす係と Workflow。
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';

/** 目印。どのファイルから読み込んだものでも、同じ記号で見分けられる */
const REQUEST_INPUT_SIGNATURE_SYMBOL = Symbol.for('google.adk.workflow.requestInput');

export interface RequestInputParams {
  /** 頼みの id。返事は、この id で届く。省けば作る */
  interruptId?: string;
  /** 人に見せる材料。画面を作る側が使う */
  payload?: unknown;
  /** 人に見せる文 */
  message?: string;
  /** 返事の形。オブジェクトで返ってきたときだけ、確かめる */
  responseSchema?: z.ZodType;
}

export class RequestInput {
  readonly [REQUEST_INPUT_SIGNATURE_SYMBOL] = true;
  readonly interruptId: string;
  readonly payload?: unknown;
  readonly message?: string;
  readonly responseSchema?: z.ZodType;

  constructor(params: RequestInputParams = {}) {
    this.interruptId = params.interruptId ?? randomUUID();
    this.payload = params.payload;
    this.message = params.message;
    this.responseSchema = params.responseSchema;
  }
}

export function isRequestInput(value: unknown): value is RequestInput {
  return (
    typeof value === 'object' &&
    value !== null &&
    REQUEST_INPUT_SIGNATURE_SYMBOL in value &&
    value[REQUEST_INPUT_SIGNATURE_SYMBOL] === true
  );
}
