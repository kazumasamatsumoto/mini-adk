// 第 7 回: エージェントのループが流す「出来事」と、ループを止めるかを決める isFinalResponse。
// 第 8 回: 出来事に id・invocationId・actions（EventActions）・timestamp などを足し、作る関数 createEvent を作った。
// 第 17 回: isFinalResponse が partial（ストリーミングの途中の細切れ）を見る（本物の 204 行の !event.partial）。
// 本物では adk-js/core/src/events/event.ts の interface Event（76〜159 行）・createEvent（174〜186 行）・
// isFinalResponse（191〜207 行）・getFunctionCalls（212〜223 行）・populateClientFunctionCallId（237〜243 行）・
// getFunctionResponses（248〜259 行）・createNewEventId（372〜387 行）。
// 第 28 回: 中身の無い user の出来事を見分ける isContentlessUserEvent（267〜269 行）を足した。
// 第 30 回: ワークフローのノードが使う項目 output・route・nodeInfo と、目印（isEvent。23・177・356〜364 行）を足した。
import { randomUUID } from 'node:crypto';
import type { FunctionCall, FunctionResponse } from '../genai_types.ts';
import type { LlmResponse } from '../models/llm_response.ts';
import { createEventActions } from './event_actions.ts';
import type { EventActions } from './event_actions.ts';

/** 第 30 回: createEvent が付ける目印。ノードが出したものが、出来事か、ただの値かを見分ける */
const EVENT_SIGNATURE_SYMBOL = Symbol.for('google.adk.event');

/** 第 30 回: 札。ノードが「どちらへ行くか」を言うときの値（グラフの RouteValue と同じ） */
export type RouteKey = string | number | boolean;
export type Route = RouteKey | RouteKey[];

/** 第 30 回: どのノードが出した出来事か。path は「親.子」の形の道 */
export interface NodeInfo {
  path?: string;
  /** 第 34 回: 何回目の実行かまで入れた道（親@1.子@2 の形）。続きから動かすとき、どの回の結果かを、これで見分ける */
  runPath?: string;
  /** 第 31 回: 出力は、出来事の文章と同じもの（エージェントの答え）。見せる側が、同じことを 2 回書かないための印 */
  messageAsOutput?: boolean;
}

/**
 * 出来事 1 つ。モデルの返事（LlmResponse）に、誰の・いつの・どの実行の出来事かと、「したこと」（actions）を足したもの。
 * 本物の Event も LlmResponse を継いでいる（interface Event extends LlmResponse）。
 *
 * 本物にあって、まだ作っていない項目: ワークフロー用の isolationScope・nodeInfo の outputFor。
 */
export interface Event extends LlmResponse {
  readonly [EVENT_SIGNATURE_SYMBOL]?: true;

  /** 出来事の id。createEvent が英数字 8 文字で付ける */
  id: string;

  /** どの実行（1 回の runAsync）の出来事か。1 回の実行の出来事は、みな同じ値 */
  invocationId: string;

  /** 誰の出来事か。'user' か、エージェントの名前（道具の結果も、エージェントの名前） */
  author?: string;

  /** この出来事で「したこと」（状態の変更・止めてよい・渡す先など） */
  actions: EventActions;

  /** 長く走る道具の関数呼び出しの id（第 26 回）。関数呼び出しの出来事にだけ入る。会話を見せる側は、これで、どの呼び出しの答えが後から来るかを知る */
  longRunningToolIds?: string[];

  /** 枝（agent_1.agent_2 のような形）。サブエージェントの回で使う */
  branch?: string;

  /** 出来事の時刻（1970 年からのミリ秒。Date.now()） */
  timestamp: number;

  /** 第 30 回: ノードの出力。文字とは限らない */
  output?: unknown;

  /** 第 30 回: ノードが出した札 */
  route?: Route;

  /** 第 30 回: どのノードの出来事か。ノードを動かす係が書く */
  nodeInfo?: NodeInfo;
}

/** createEvent に渡すもの。どの項目も省ける。actions も一部だけでよい */
export interface CreateEventParams extends Omit<Partial<Event>, 'actions'> {
  actions?: Partial<EventActions>;
}

/**
 * 出来事を作る。渡したものを広げ、無い項目を埋める:
 * id が無ければ新しく作り、invocationId は空文字、actions は createEventActions で入れ物をそろえ、timestamp は今の時刻。
 */
export function createEvent(params: CreateEventParams = {}): Event {
  const event: Event = {
    ...params,
    id: params.id || createNewEventId(),
    invocationId: params.invocationId || '',
    author: params.author,
    actions: createEventActions(params.actions),
    longRunningToolIds: params.longRunningToolIds || [],
    branch: params.branch,
    timestamp: params.timestamp || Date.now(),
  };
  // 第 30 回: 目印。本物はふつうの項目として付ける（177 行）。mini-adk は、数え上げに出ない形で付け、前の回までの出来事の比べ方を変えない
  return Object.defineProperty(event, EVENT_SIGNATURE_SYMBOL, { value: true });
}

/** 第 30 回: createEvent で作った出来事か。しまって取り出したもの（写し）には、目印が無い */
export function isEvent(obj: unknown): obj is Event {
  return (
    typeof obj === 'object' &&
    obj !== null &&
    EVENT_SIGNATURE_SYMBOL in obj &&
    obj[EVENT_SIGNATURE_SYMBOL] === true
  );
}

/**
 * これが最後の答えか。
 * 道具が「この出来事で止めてよい」（actions.skipSummarization）と書いたか、長く動く道具を待っているなら、最後の答え。
 * そうでなければ、関数呼び出しも関数の結果も無く、partial（ストリーミングの途中の細切れ）でもないとき、最後の答え（ループを止める）。
 * 本物は、ほかに認証の頼み（requestedAuthConfigs）・コードの実行結果も見る（191〜207 行）。
 */
export function isFinalResponse(event: Event): boolean {
  if (
    event.actions.skipSummarization ||
    (event.longRunningToolIds && event.longRunningToolIds.length > 0)
  ) {
    return true;
  }

  return (
    getFunctionCalls(event).length === 0 &&
    getFunctionResponses(event).length === 0 &&
    !event.partial
  );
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

/** 第 28 回: 中身の無い、user の出来事か（状態の変更だけを足したもの）。続きから動かすとき、「最後の発言」に数えない */
export function isContentlessUserEvent(event: Event): boolean {
  return event.author === 'user' && !event.content?.parts?.length;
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

const ASCII_LETTERS_AND_NUMBERS =
  'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

/**
 * 出来事の新しい id（英数字 8 文字）。
 * 本物は、setIdProvider で id の作り方を差し替えられる（utils/id_provider.ts の newIdOr）。mini-adk は差し替えない。
 */
export function createNewEventId(): string {
  let id = '';

  for (let i = 0; i < 8; i++) {
    id +=
      ASCII_LETTERS_AND_NUMBERS[
        Math.floor(Math.random() * ASCII_LETTERS_AND_NUMBERS.length)
      ];
  }

  return id;
}
