// 第 8 回: 出来事に付く「したこと」（EventActions）。
// 本物では adk-js/core/src/events/event_actions.ts の interface EventActions（36〜106 行）・
// createEventActions（119〜129 行）・isDefaultEventActions（144〜158 行）・mergeEventActions（248〜315 行）。

/**
 * 出来事に付く「したこと」。返事の中身（content）とは別に、エージェントや道具が
 * 「状態をこう変えた」「この出来事で止めてよい」「別のエージェントに渡す」などを書く所。
 *
 * 本物にあって、まだ作っていない項目: requestedAuthConfigs（認証の頼み）・requestedToolConfirmations（人の確認の頼み）・
 * setModelResponse・compaction（要約）。
 */
export interface EventActions {
  /** true なら、道具の結果をモデルに読ませて言い直させない（この出来事で止めてよい）。関数の結果の出来事で使う */
  skipSummarization?: boolean;

  /** 状態（state）をこう変えた、という差分。キーと値（第 11 回から、道具の state.set と outputKey が書き、appendEvent が state に移す） */
  stateDelta: { [key: string]: unknown };

  /** ファイル（artifact）をこう変えた、という差分。キーはファイルの名前、値は版 */
  artifactDelta: { [key: string]: number };

  /** 入っていれば、この名前のエージェントに渡す（第 14 回で使う） */
  transferToAgent?: string;

  /** 上のエージェントに知らせて、繰り返しを抜ける（第 15 回で使う） */
  escalate?: boolean;

  /** 第 27 回: 係の「今どこまで進んだか」の控え（例: SequentialAgent なら、今は誰の番か）。本物の 88 行 */
  agentState?: Record<string, unknown>;

  /** 第 27 回: true なら、この係は、この実行での仕事を終えた。止まっただけの係には付かない。本物の 94 行 */
  endOfAgent?: boolean;
}

/** 入れ物の項目（stateDelta・artifactDelta）を空のオブジェクトにした EventActions を作る。渡した項目は、その上に重ねる */
export function createEventActions(state: Partial<EventActions> = {}): EventActions {
  return {
    stateDelta: {},
    artifactDelta: {},
    ...state,
  };
}

/** 何も入っていない（作ったままの）EventActions か。項目を 1 つでも入れたら（false を入れても）false */
export function isDefaultEventActions(actions: EventActions): boolean {
  return (
    Object.keys(actions.stateDelta).length === 0 &&
    Object.keys(actions.artifactDelta).length === 0 &&
    Object.keys(actions.agentState ?? {}).length === 0 &&
    actions.skipSummarization === undefined &&
    actions.transferToAgent === undefined &&
    actions.escalate === undefined &&
    actions.endOfAgent === undefined
  );
}

/** 重ねるときに飛ばす名前（オブジェクトの原型を書き換えられないように。本物と同じ 3 つ） */
const UNSAFE_MERGE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function clonePlainRecord(record: Record<string, unknown>): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  for (const key of Object.keys(record)) {
    if (UNSAFE_MERGE_KEYS.has(key)) {
      continue;
    }
    const value = record[key];
    copy[key] = isPlainRecord(value) ? clonePlainRecord(value) : value;
  }
  return copy;
}

/** 中のオブジェクトまで重ねる（配列やクラスのものは、置き換える）。base も incoming も書き換えない */
function deepMergeRecords(base: Record<string, unknown>, incoming: Record<string, unknown>): Record<string, unknown> {
  const merged = clonePlainRecord(base);
  for (const key of Object.keys(incoming)) {
    if (UNSAFE_MERGE_KEYS.has(key)) {
      continue;
    }
    const incomingValue = incoming[key];
    const existingValue = Object.hasOwn(merged, key) ? merged[key] : undefined;
    if (isPlainRecord(existingValue) && isPlainRecord(incomingValue)) {
      merged[key] = deepMergeRecords(existingValue, incomingValue);
    } else if (isPlainRecord(incomingValue)) {
      merged[key] = clonePlainRecord(incomingValue);
    } else {
      merged[key] = incomingValue;
    }
  }
  return merged;
}

/**
 * いくつかの EventActions を、前から順に重ねて 1 つにする（どれも書き換えない）。
 * stateDelta と agentState は中のオブジェクトまで重ね、artifactDelta は項目ごとに重ね、ほかの項目は後のものが勝つ。
 * 道具を同時にいくつか動かしたとき、結果の出来事を 1 つにまとめるのに使う（agents/functions.ts の mergeParallelFunctionResponseEvents）。
 *
 * 本物との違い: 本物は stateDelta の書き込みの順の印（state_write_order.ts の carryDeltaStamp）も運ぶ。mini-adk には、書き込みの順の印が無い。
 */
export function mergeEventActions(sources: Array<Partial<EventActions>>, target?: EventActions): EventActions {
  const result = createEventActions();
  const allSources = target ? [target, ...sources] : sources;

  for (const source of allSources) {
    if (!source) continue;

    if (source.stateDelta) {
      result.stateDelta = deepMergeRecords(result.stateDelta, source.stateDelta);
    }
    if (source.artifactDelta) {
      result.artifactDelta = {
        ...result.artifactDelta,
        ...source.artifactDelta,
      };
    }
    if (source.agentState) {
      result.agentState = deepMergeRecords(result.agentState ?? {}, source.agentState);
    }

    if (source.skipSummarization !== undefined) {
      result.skipSummarization = source.skipSummarization;
    }
    if (source.transferToAgent !== undefined) {
      result.transferToAgent = source.transferToAgent;
    }
    if (source.escalate !== undefined) {
      result.escalate = source.escalate;
    }
    if (source.endOfAgent !== undefined) {
      result.endOfAgent = source.endOfAgent;
    }
  }
  return result;
}
