// 第 33 回: Session の出来事から、「どの頼みに、どんな返事が来たか」を読み直す。
// 本物では adk-js/core/src/workflow/utils/rehydration_utils.ts の resolvedInterruptResponses（184〜234 行）・unwrapResponse（508〜526 行）。
//
// 第 34 回: 終わったノードの出力や札も読み直して、ノードごとの控えに組み立て直す（reconstructNodeRuns。286〜410 行）。
// 控えに結果が残っていれば、動かさずに済ませる（isFastForwardable・makeFastForwardResult。431〜459 行）。
//
// 本物との違い:
//   - 何回目の実行の控えかを、番号で見分ける。ノードを動かす係が、出来事に runPath（親@1.子@2 の形）を書いておく。
//     本物は、結果か頼みが出たら 1 回分が終わりと見なして、前から順に分ける（isRunClosed）
//   - 今の実行の出来事だけを渡してもらう。範囲を決める eventsForCurrentRun（68〜120 行）は無い（mini-adk は、実行の id で決める）
import { getFunctionResponses } from '../../events/event.ts';
import type { Event } from '../../events/event.ts';
import type { RouteValue } from '../graph.ts';
import type { NodeContext, NodeResult } from '../node_context.ts';
import { REQUEST_INPUT_FUNCTION_CALL_NAME, interruptResponseMismatch, responseSchemasByInterruptId } from './hitl_utils.ts';

/**
 * 頼みの id → 返事。まだ返事の無い頼みは、入らない。
 * 今届いた返事が、どの待っている頼みにも合わない・頼んだ形と違うなら、投げる。前の番の間違いは、読み飛ばす。
 */
export function resolvedInterruptResponses(events: readonly Event[]): Map<string, unknown> {
  const responseSchemas = responseSchemasByInterruptId(events);
  const newestUserTurn = events.findLast((event) => event.author === 'user');
  const raised = new Set<string>();
  const open = new Set<string>();
  const resolved = new Map<string, unknown>();

  for (const event of events) {
    if (event.author !== 'user') {
      for (const id of event.longRunningToolIds ?? []) {
        raised.add(id);
        open.add(id);
      }
      continue;
    }
    for (const { functionResponse } of event.content?.parts ?? []) {
      const id = functionResponse?.id;
      if (!id) {
        continue;
      }
      const isNewest = event === newestUserTurn;
      if (!open.has(id)) {
        if (isNewest && functionResponse.name === REQUEST_INPUT_FUNCTION_CALL_NAME) {
          throw new Error(raised.has(id) ? `Interrupt '${id}' has already been answered.` : `The reply carries interrupt id '${id}', which this run did not raise.`);
        }
        continue;
      }
      const schema = responseSchemas.get(id);
      const response = unwrapResponse(functionResponse.response, schema);
      const mismatch = interruptResponseMismatch(id, response, schema);
      if (mismatch) {
        if (isNewest) {
          throw new Error(mismatch);
        }
        continue;
      }
      open.delete(id);
      resolved.set(id, response);
    }
  }
  return resolved;
}

/** 第 34 回: 出来事から組み立て直した、ノード 1 回分の控え（本物の 29〜42 行） */
export interface RehydratedNode {
  /** 前に出した出力 */
  output?: unknown;
  /** 前に出した札 */
  route?: RouteValue | RouteValue[];
  /** 動いていた枝 */
  branch?: string;
  /** 待ちに入ったときの、入力 */
  input?: unknown;
  /** 出した頼みの id */
  interruptIds: Set<string>;
  /** 届いた返事。頼みの id → 返事 */
  resolvedResponses: Map<string, unknown>;
}

/** 第 34 回: 出来事を頭から読み、parentRunPath のすぐ下のノードの控えを、「名前@何回目」ごとに 1 つずつ組み立てる */
export function reconstructNodeRuns(events: readonly Event[], parentRunPath: string): Map<string, RehydratedNode> {
  const nodes = new Map<string, RehydratedNode>();
  const interruptOwner = new Map<string, { key: string; node: RehydratedNode }>();
  const resolved = resolvedInterruptResponses(events);
  /** 最後の返事より後に、出来事を出したノード。ここに無いノードの出来事は、動かし直した分の、はじめの 1 つ */
  const current = new Set<string>();

  for (const event of events) {
    if (event.author === 'user') {
      for (const { id } of getFunctionResponses(event)) {
        const owner = id ? interruptOwner.get(id) : undefined;
        if (id && owner && resolved.has(id)) {
          owner.node.resolvedResponses.set(id, resolved.get(id));
          nodes.set(owner.key, owner.node);
        }
        current.clear();
      }
      continue;
    }

    const key = directChildKey(event.nodeInfo?.runPath, parentRunPath);
    if (!key) {
      continue;
    }
    let node = nodes.get(key);
    if (!node || !current.has(key)) {
      node = { interruptIds: new Set(), resolvedResponses: new Map() };
      nodes.set(key, node);
      current.add(key);
    }
    node.branch = event.branch;
    if (event.output !== undefined) {
      node.output = event.output;
    }
    if (event.route !== undefined) {
      node.route = event.route;
    }
    for (const id of event.longRunningToolIds ?? []) {
      node.interruptIds.add(id);
      interruptOwner.set(id, { key, node });
    }
    const agentState = event.actions.agentState;
    if (agentState && 'input' in agentState) {
      node.input = agentState['input'];
    }
  }
  return nodes;
}

/** 第 34 回: もう動かさなくてよいか。待っていなくて、出力か札が残っていること */
export function isFastForwardable(node: RehydratedNode): boolean {
  return node.interruptIds.size === 0 && (node.output !== undefined || node.route !== undefined);
}

/** 第 34 回: 控えから、「終わった」ときと同じ形の結果を作る */
export function makeFastForwardResult(parent: NodeContext, prior: RehydratedNode): NodeResult {
  return {
    output: prior.output,
    route: prior.route,
    branch: prior.branch ?? parent.branch,
    interruptIds: [],
  };
}

/** 親@1.子@2 の形の道から、すぐ下の「子@2」を取り出す。もっと下なら undefined（本物の 473〜483 行の directChildName） */
function directChildKey(runPath: string | undefined, parentRunPath: string): string | undefined {
  const prefix = `${parentRunPath}.`;
  const rest = runPath?.startsWith(prefix) ? runPath.slice(prefix.length) : '';
  return rest && !rest.includes('.') ? rest : undefined;
}

/**
 * { result: 値 } の包みを外す。中が文字で、JSON として読めれば、読んだものにする。
 * ただし、文字を頼んでいたなら、文字のまま渡す（「42」を、数にしない）
 */
export function unwrapResponse(response: unknown, responseSchema?: unknown): unknown {
  if (!isRecord(response) || Object.keys(response).length !== 1 || !('result' in response)) {
    return response;
  }
  const value = response['result'];
  if (typeof value !== 'string' || acceptsString(responseSchema)) {
    return value;
  }
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/** その形は、文字を受け取るか（本物の 537〜555 行） */
function acceptsString(jsonSchema: unknown): boolean {
  if (!isRecord(jsonSchema)) {
    return false;
  }
  return (
    [jsonSchema['type']].flat().includes('string') ||
    [jsonSchema['anyOf'], jsonSchema['oneOf']].some((branches) => Array.isArray(branches) && branches.some(acceptsString))
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
